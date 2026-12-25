"""
Natya TV (called "Natya Moments" before; the code and URLs keep that name):
short vertical videos everyone can watch (website and app).

- Admins upload: `start_upload` returns a presigned S3 PUT link so the video
  goes from the browser straight to S3 (our server takes at most 100 MB per
  request), plus a signed token naming the key. `finish_upload` checks the
  token and that the file reached S3, then adds the Moment.
- Everyone (visitors too) watches through short-lived signed links.
- Signed-in people like and comment; admins delete comments and turn
  comments off per video. Nothing is ever deleted from S3.
- Feed order (`feed_order`): each person gets their own shuffle. Videos they
  have not watched come first (new uploads of the last few days at the very
  top), videos they have watched go to the end.
"""
import logging
import uuid
from datetime import datetime, timedelta, timezone as dt_timezone

from django.core import signing
from django.db.models import (
    BooleanField, Case, CharField, Count, Exists, F, IntegerField, OuterRef, Subquery, Value, When,
)
from django.db.models.functions import MD5, Cast, Coalesce, Concat
from django.utils import timezone

from courses.services.manual_recordings import (
    UploadError, _bucket, _client, uploaded_size, video_content_type,
)

from .models import Moment, MomentComment, MomentCommentReport, MomentLike, MomentView

logger = logging.getLogger(__name__)

MAX_VIDEO_BYTES = 500 * 1024 * 1024
UPLOAD_LINK_SECONDS = 3 * 3600
TOKEN_SALT = 'cms.moment-upload'
TOKEN_MAX_AGE = 24 * 3600
# Long enough to watch a feed for a while; the page asks again after that.
VIDEO_URL_SECONDS = 6 * 3600
COMMENT_MAX_LENGTH = 500
# Unwatched videos uploaded this recently go to the very top of the feed.
NEW_VIDEO_DAYS = 3
# How far back a feed's start time (`seed`) may be; older ones count as now.
MAX_SEED_AGE = timedelta(days=2)


def is_admin(user):
    return bool(user and user.is_authenticated and (user.is_superuser or user.is_staff))


# ---- upload -----------------------------------------------------------------

def start_upload(user, *, file_name='', file_size=0):
    if not is_admin(user):
        raise UploadError("Only admins can upload Natya TV videos.", status=403)
    ext, content_type = video_content_type(file_name)
    if not content_type:
        raise UploadError("Upload an MP4, MOV, M4V or WebM video.")
    try:
        size = int(file_size or 0)
    except (TypeError, ValueError):
        size = 0
    if size <= 0:
        raise UploadError("This video file is empty.")
    if size > MAX_VIDEO_BYTES:
        raise UploadError("This video is larger than 500 MB. Please use a shorter or smaller video.")

    key = f"moments/{uuid.uuid4().hex}.{ext}"
    upload_url = _client().generate_presigned_url(
        'put_object',
        Params={'Bucket': _bucket(), 'Key': key, 'ContentType': content_type},
        ExpiresIn=UPLOAD_LINK_SECONDS,
    )
    token = signing.dumps({'k': key, 'u': user.id}, salt=TOKEN_SALT)
    return {
        'upload_url': upload_url,
        'upload_token': token,
        'content_type': content_type,
        'expires_in': UPLOAD_LINK_SECONDS,
    }


def finish_upload(user, token, *, title='', caption='', is_published=True, comments_enabled=True):
    if not is_admin(user):
        raise UploadError("Only admins can upload Natya TV videos.", status=403)
    try:
        data = signing.loads(token or '', salt=TOKEN_SALT, max_age=TOKEN_MAX_AGE)
    except signing.SignatureExpired:
        raise UploadError("This upload has expired. Please upload the video again.")
    except signing.BadSignature:
        raise UploadError("This upload could not be verified. Please upload the video again.")
    if data.get('u') != user.id:
        raise UploadError("This upload belongs to another account.", status=403)
    key = data['k']
    existing = Moment.objects.filter(video=key).first()
    if existing is not None:
        return existing  # finish was sent twice (e.g. a retry)
    size = uploaded_size(key)
    if not size:
        raise UploadError("The video did not reach storage. Please upload it again.")
    moment = Moment(
        title=(title or '').strip()[:120],
        caption=(caption or '').strip()[:1000],
        video_size=size,
        is_published=bool(is_published),
        comments_enabled=bool(comments_enabled),
        created_by=user,
    )
    moment.video.name = key
    moment.save()
    logger.info("moment uploaded id=%s key=%s bytes=%s by user=%s", moment.id, key, size, user.id)
    return moment


# ---- reading ------------------------------------------------------------------

def video_url(moment):
    if not moment.video:
        return None
    try:
        return moment.video.storage.url(moment.video.name, expire=VIDEO_URL_SECONDS)
    except TypeError:
        return moment.video.url  # local file storage (development) has no expiry


def _count(qs):
    """A per-moment COUNT as a subquery (separate JOINs would multiply rows)."""
    counted = qs.order_by().values('moment').annotate(c=Count('id', distinct=True)).values('c')
    return Coalesce(Subquery(counted, output_field=IntegerField()), 0)


def moments_for(user, *, include_hidden=False, admin=False):
    """Moments with like/comment counts and whether `user` liked each one."""
    qs = Moment.objects.filter(deleted_at__isnull=True).select_related('created_by')
    if not include_hidden:
        qs = qs.filter(is_published=True)
    qs = qs.annotate(
        like_count=_count(MomentLike.objects.filter(moment=OuterRef('pk'))),
        comment_count=_count(MomentComment.objects.filter(moment=OuterRef('pk'), deleted_at__isnull=True)),
    )
    if admin:
        qs = qs.annotate(
            reported_comment_count=_count(MomentComment.objects.filter(
                moment=OuterRef('pk'), deleted_at__isnull=True, reports__isnull=False,
            )),
            view_count=_count(MomentView.objects.filter(moment=OuterRef('pk'))),
        )
    if user and user.is_authenticated:
        qs = qs.annotate(liked=Exists(MomentLike.objects.filter(moment=OuterRef('pk'), user=user)))
    else:
        qs = qs.annotate(liked=Value(False, output_field=BooleanField()))
    return qs.order_by('-created_at', '-id')


def _feed_start(seed):
    """When the person's feed started, from `seed` (seconds since 1970), else now."""
    now = timezone.now()
    try:
        started = datetime.fromtimestamp(int(str(seed)), tz=dt_timezone.utc)
    except (TypeError, ValueError, OverflowError, OSError):
        return now
    if started > now or now - started > MAX_SEED_AGE:
        return now
    return started


def feed_order(qs, user, seed=None):
    """Order the feed for one person: unwatched first, each group shuffled.

    The shuffle is md5(id + seed), so every page of one feed uses the same
    order. The app and website send `seed` = when the feed was opened; a
    video watched after that keeps its place until the feed is opened again,
    so paging never skips or repeats a video. Old app versions send no seed:
    they get one shuffle per person per day.
    """
    seed = str(seed or '').strip()[:20]
    started = _feed_start(seed)
    if not seed:
        who = user.id if (user and user.is_authenticated) else 'visitor'
        seed = f"{who}:{timezone.localdate()}"
    qs = qs.annotate(shuffle=MD5(Concat(Cast('id', CharField()), Value(':' + seed), output_field=CharField())))
    new_since = started - timedelta(days=NEW_VIDEO_DAYS)
    if user and user.is_authenticated:
        watched = Exists(MomentView.objects.filter(moment=OuterRef('pk'), user=user, created_at__lt=started))
        qs = qs.annotate(watched=watched).annotate(feed_group=Case(
            When(watched=True, then=Value(2)),
            When(created_at__gte=new_since, then=Value(0)),
            default=Value(1), output_field=IntegerField(),
        ))
    else:
        qs = qs.annotate(feed_group=Case(
            When(created_at__gte=new_since, then=Value(0)),
            default=Value(1), output_field=IntegerField(),
        ))
    return qs.order_by('feed_group', 'shuffle', 'id')


def record_view(moment, user):
    """Remember that `user` watched `moment` (signed-in people only)."""
    if not (user and user.is_authenticated):
        return False
    view, created = MomentView.objects.get_or_create(moment=moment, user=user)
    if not created:
        MomentView.objects.filter(pk=view.pk).update(
            watch_count=F('watch_count') + 1, last_watched_at=timezone.now(),
        )
    return True


def moment_data(moment, *, admin=False):
    data = {
        'id': moment.id,
        'title': moment.title,
        'caption': moment.caption,
        'video_url': video_url(moment),
        'like_count': getattr(moment, 'like_count', 0),
        # Comments off: the count is hidden like the comments themselves.
        'comment_count': getattr(moment, 'comment_count', 0) if (moment.comments_enabled or admin) else 0,
        'liked': bool(getattr(moment, 'liked', False)),
        'comments_enabled': moment.comments_enabled,
        'created_at': moment.created_at.isoformat() if moment.created_at else None,
    }
    if admin:
        data.update({
            'is_published': moment.is_published,
            'video_size': moment.video_size,
            'reported_comment_count': getattr(moment, 'reported_comment_count', 0),
            'view_count': getattr(moment, 'view_count', 0),
            'created_by': (moment.created_by.get_full_name() or moment.created_by.username) if moment.created_by_id else None,
        })
    return data


def public_name(user):
    """First name and last initial only: comments are public, so no phone numbers or usernames."""
    first = (user.first_name or '').strip()
    last = (user.last_name or '').strip()
    if not first:
        return "Natya member"
    return f"{first} {last[0].upper()}." if last else first


def comment_data(comment, viewer, *, admin_view=False):
    author = comment.user
    data = {
        'id': comment.id,
        'text': comment.text,
        'created_at': comment.created_at.isoformat(),
        'author_name': public_name(author),
        'author_is_team': bool(author.is_staff or author.is_superuser),
        'is_mine': bool(viewer and viewer.is_authenticated and viewer.id == author.id),
        'can_delete': is_admin(viewer),
    }
    if admin_view:
        data['author_full_name'] = author.get_full_name() or author.username
        data['report_count'] = getattr(comment, 'report_count', 0)
    return data


def comments_for(moment, *, admin_view=False, viewer=None):
    qs = MomentComment.objects.filter(moment=moment, deleted_at__isnull=True).select_related('user')
    if viewer is not None and viewer.is_authenticated and not admin_view:
        # People the viewer blocked (chat/blocking.py): their comments are hidden for the viewer.
        qs = qs.exclude(user__blocked_by__blocker=viewer)
    if admin_view:
        qs = qs.annotate(report_count=Count('reports', distinct=True))
    return qs.order_by('-created_at', '-id')


# ---- likes and comments -------------------------------------------------------

def set_like(moment, user, liked):
    if liked:
        MomentLike.objects.get_or_create(moment=moment, user=user)
    else:
        MomentLike.objects.filter(moment=moment, user=user).delete()
    return MomentLike.objects.filter(moment=moment).count()


def add_comment(moment, user, text):
    text = (text or '').strip()
    if not moment.comments_enabled:
        raise UploadError("Comments are turned off for this video.", status=403)
    if not text:
        raise UploadError("Write a comment first.")
    if len(text) > COMMENT_MAX_LENGTH:
        raise UploadError(f"Comments can be up to {COMMENT_MAX_LENGTH} characters.")
    return MomentComment.objects.create(moment=moment, user=user, text=text)


def report_comment(comment, user):
    MomentCommentReport.objects.get_or_create(comment=comment, user=user)
