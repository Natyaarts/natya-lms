"""Natya TV API (called Natya Moments before; see cms/moments.py)."""
from django.http import Http404
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import NotAuthenticated
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle
from rest_framework.views import APIView

from chat.blocking import block, display_name
from courses.services.manual_recordings import UploadError
from users.models import AdminAuditLog
from users.permissions import IsSuperAdminOrAdmin

from . import moments as svc
from .models import Moment, MomentComment

FEED_PAGE = 10
FEED_PAGE_MAX = 30
COMMENTS_PAGE = 20
ADMIN_PAGE = 50


class MomentCommentThrottle(UserRateThrottle):
    scope = 'moment_comment'
    rate = '10/min'


class MomentViewThrottle(UserRateThrottle):
    scope = 'moment_view'
    rate = '600/hour'


class MomentReportThrottle(UserRateThrottle):
    scope = 'moment_report'
    rate = '30/hour'


def _page(request, default, maximum):
    try:
        limit = int(request.query_params.get('limit', default))
    except (TypeError, ValueError):
        limit = default
    try:
        offset = int(request.query_params.get('offset', 0))
    except (TypeError, ValueError):
        offset = 0
    return max(0, offset), max(1, min(limit, maximum))


def _paged(rows_qs, offset, limit, render):
    rows = list(rows_qs[offset:offset + limit + 1])
    more = len(rows) > limit
    return {'results': [render(r) for r in rows[:limit]], 'next_offset': offset + limit if more else None}


def _error(exc):
    return Response({'detail': exc.message}, status=exc.status)


def _visible_moment(pk, user):
    """The moment if `user` may see it (admins also see hidden ones), else 404."""
    admin = svc.is_admin(user)
    moment = svc.moments_for(user, include_hidden=admin).filter(pk=pk).first()
    if moment is None:
        raise Http404
    return moment


def _audit(request, action, target_type, target_id, description, metadata=None):
    AdminAuditLog.record(
        actor=request.user, action=action, target_type=target_type, target_id=str(target_id),
        description=description, metadata=metadata or {},
    )


# ---- public -------------------------------------------------------------------

class MomentListView(APIView):
    """GET /api/cms/moments/?offset=&limit=&seed= -- the feed. Everyone, visitors too.

    Each person gets their own shuffle, unwatched videos first (svc.feed_order).
    `seed` is when the feed was opened (seconds since 1970); send the same one
    for every page.
    """
    permission_classes = [AllowAny]

    def get(self, request):
        offset, limit = _page(request, FEED_PAGE, FEED_PAGE_MAX)
        qs = svc.feed_order(svc.moments_for(request.user), request.user, request.query_params.get('seed'))
        return Response(_paged(qs, offset, limit, svc.moment_data))


class MomentDetailView(APIView):
    """GET /api/cms/moments/<id>/ -- one moment (for shared links)."""
    permission_classes = [AllowAny]

    def get(self, request, pk):
        return Response(svc.moment_data(_visible_moment(pk, request.user)))


class MomentWatchedView(APIView):
    """POST /api/cms/moments/<id>/watched/ -- the person watched it for a few seconds.

    Visitors get 204 too (nothing is saved for them), so pages need not check.
    """
    permission_classes = [AllowAny]
    throttle_classes = [MomentViewThrottle]

    def post(self, request, pk):
        moment = _visible_moment(pk, request.user)
        svc.record_view(moment, request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)


class MomentLikeView(APIView):
    """POST likes, DELETE unlikes. Signed-in people only."""
    permission_classes = [IsAuthenticated]

    def post(self, request, pk):
        moment = _visible_moment(pk, request.user)
        return Response({'liked': True, 'like_count': svc.set_like(moment, request.user, True)})

    def delete(self, request, pk):
        moment = _visible_moment(pk, request.user)
        return Response({'liked': False, 'like_count': svc.set_like(moment, request.user, False)})


class MomentCommentsView(APIView):
    """GET lists comments (everyone); POST adds one (signed in, comments on)."""
    permission_classes = [AllowAny]

    def get_throttles(self):
        if self.request.method == 'POST':
            return [MomentCommentThrottle()]
        return super().get_throttles()

    def get(self, request, pk):
        moment = _visible_moment(pk, request.user)
        admin = svc.is_admin(request.user)
        if not moment.comments_enabled and not admin:
            return Response({'results': [], 'next_offset': None, 'comments_enabled': False})
        offset, limit = _page(request, COMMENTS_PAGE, 50)
        data = _paged(svc.comments_for(moment, viewer=request.user), offset, limit, lambda c: svc.comment_data(c, request.user))
        data['comments_enabled'] = moment.comments_enabled
        return Response(data)

    def post(self, request, pk):
        if not request.user.is_authenticated:
            raise NotAuthenticated("Please sign in to comment.")
        moment = _visible_moment(pk, request.user)
        try:
            comment = svc.add_comment(moment, request.user, request.data.get('text'))
        except UploadError as exc:
            return _error(exc)
        return Response(svc.comment_data(comment, request.user), status=status.HTTP_201_CREATED)


class MomentCommentDeleteView(APIView):
    """DELETE /api/cms/moments/<id>/comments/<cid>/ -- admins only; the comment is hidden, not erased."""
    permission_classes = [IsSuperAdminOrAdmin]

    def delete(self, request, pk, cid):
        comment = MomentComment.objects.filter(pk=cid, moment_id=pk, deleted_at__isnull=True).first()
        if comment is None:
            raise Http404
        comment.deleted_at = timezone.now()
        comment.deleted_by = request.user
        comment.save(update_fields=['deleted_at', 'deleted_by'])
        _audit(
            request, 'MOMENT_COMMENT_DELETED', 'MomentComment', comment.id,
            f"Admin {request.user.username} deleted a comment on Natya TV video #{pk}",
            {'moment_id': pk, 'author_id': comment.user_id},
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


class MomentCommentBlockView(APIView):
    """POST -- block the person who wrote this comment (their comments and messages are hidden for you)."""
    permission_classes = [IsAuthenticated]

    def post(self, request, pk, cid):
        moment = _visible_moment(pk, request.user)
        comment = MomentComment.objects.filter(pk=cid, moment=moment).select_related('user').first()
        if comment is None:
            raise Http404
        try:
            block(request.user, comment.user)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response({'blocked': True, 'name': display_name(comment.user)}, status=status.HTTP_201_CREATED)


class MomentCommentReportView(APIView):
    """POST -- flag a comment for the admins."""
    permission_classes = [IsAuthenticated]
    throttle_classes = [MomentReportThrottle]

    def post(self, request, pk, cid):
        moment = _visible_moment(pk, request.user)
        comment = MomentComment.objects.filter(pk=cid, moment=moment, deleted_at__isnull=True).first()
        if comment is None:
            raise Http404
        svc.report_comment(comment, request.user)
        return Response({'reported': True}, status=status.HTTP_201_CREATED)


# ---- admin --------------------------------------------------------------------

class AdminMomentListView(APIView):
    """GET /api/cms/moments-admin/ -- every moment, hidden ones too, with counts."""
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request):
        offset, limit = _page(request, ADMIN_PAGE, 100)
        qs = svc.moments_for(request.user, include_hidden=True, admin=True)
        data = _paged(qs, offset, limit, lambda m: svc.moment_data(m, admin=True))
        data['count'] = qs.count()
        return Response(data)


class AdminMomentUploadStartView(APIView):
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request):
        try:
            data = svc.start_upload(
                request.user, file_name=request.data.get('file_name', ''), file_size=request.data.get('file_size', 0),
            )
        except UploadError as exc:
            return _error(exc)
        return Response(data)


def _flag(value, default=True):
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ('1', 'true', 'yes', 'on')


class AdminMomentUploadFinishView(APIView):
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request):
        try:
            moment = svc.finish_upload(
                request.user, request.data.get('upload_token'),
                title=request.data.get('title', ''),
                caption=request.data.get('caption', ''),
                is_published=_flag(request.data.get('is_published')),
                comments_enabled=_flag(request.data.get('comments_enabled')),
            )
        except UploadError as exc:
            return _error(exc)
        _audit(
            request, 'MOMENT_UPLOADED', 'Moment', moment.id,
            f"Admin {request.user.username} uploaded Natya TV video #{moment.id}",
            {'video': moment.video.name, 'bytes': moment.video_size, 'published': moment.is_published},
        )
        moment = svc.moments_for(request.user, include_hidden=True, admin=True).get(pk=moment.pk)
        return Response(svc.moment_data(moment, admin=True), status=status.HTTP_201_CREATED)


class AdminMomentDetailView(APIView):
    """PATCH title/caption/is_published/comments_enabled; DELETE hides it for good (the video stays in S3)."""
    permission_classes = [IsSuperAdminOrAdmin]

    def _get(self, pk):
        moment = Moment.objects.filter(pk=pk, deleted_at__isnull=True).first()
        if moment is None:
            raise Http404
        return moment

    def patch(self, request, pk):
        moment = self._get(pk)
        changed = {}
        if 'title' in request.data:
            moment.title = str(request.data.get('title') or '').strip()[:120]
            changed['title'] = moment.title
        if 'caption' in request.data:
            moment.caption = str(request.data.get('caption') or '').strip()[:1000]
            changed['caption'] = True
        for field in ('is_published', 'comments_enabled'):
            if field in request.data:
                setattr(moment, field, _flag(request.data.get(field)))
                changed[field] = getattr(moment, field)
        if changed:
            moment.save()
            _audit(
                request, 'MOMENT_UPDATED', 'Moment', moment.id,
                f"Admin {request.user.username} updated Natya TV video #{moment.id}", changed,
            )
        moment = svc.moments_for(request.user, include_hidden=True, admin=True).get(pk=moment.pk)
        return Response(svc.moment_data(moment, admin=True))

    def delete(self, request, pk):
        moment = self._get(pk)
        moment.deleted_at = timezone.now()
        moment.deleted_by = request.user
        moment.save(update_fields=['deleted_at', 'deleted_by', 'updated_at'])
        _audit(
            request, 'MOMENT_DELETED', 'Moment', moment.id,
            f"Admin {request.user.username} deleted Natya TV video #{moment.id}",
            {'video': moment.video.name, 'note': 'video kept in storage'},
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


class AdminMomentCommentsView(APIView):
    """GET every visible comment of a moment, with report counts. ?reported=true for reported only."""
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request, pk):
        moment = Moment.objects.filter(pk=pk, deleted_at__isnull=True).first()
        if moment is None:
            raise Http404
        qs = svc.comments_for(moment, admin_view=True)
        if _flag(request.query_params.get('reported'), default=False):
            qs = qs.filter(report_count__gt=0)
        offset, limit = _page(request, ADMIN_PAGE, 100)
        return Response(_paged(qs, offset, limit, lambda c: svc.comment_data(c, request.user, admin_view=True)))
