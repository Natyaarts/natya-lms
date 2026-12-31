"""
Programs: an event (annual day, a stage performance) with a cover photo, a
short card text, a full write-up and its photos and videos.

- Everyone can see shown programs, visitors too. They appear as cards on the
  website and app Home; each opens a page with the photos and videos.
- Admins add photos one request each: the server makes a large JPEG (2048 px)
  and a small preview (600 px), so phones never download camera originals.
- Videos go from the admin's browser straight to S3 through a signed link
  (as Natya TV does); the browser also sends a still picture for the grid.
- Photos can be grouped in sections ("Chilanka Pooja", "On stage"); videos are
  one list. Photos come out grouped: sections in their order, then the rest.
- A video's still picture can also be one of the program's photos, or any image.
- Deleting only hides. Nothing is removed from S3.
"""
import logging
import uuid
from io import BytesIO

from django.core import signing
from django.core.files.base import ContentFile
from django.db.models import Count, F, IntegerField, OuterRef, Subquery
from django.db.models.functions import Coalesce
from django.http import Http404
from django.utils import timezone
from django.utils.dateparse import parse_date
from django.utils.text import slugify
from PIL import Image, ImageOps
from rest_framework import status
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from courses.services.manual_recordings import UploadError, _bucket, _client, uploaded_size, video_content_type
from users.models import AdminAuditLog
from users.permissions import IsSuperAdminOrAdmin

from .models import Program, ProgramMedia, ProgramSection

logger = logging.getLogger(__name__)

PHOTO_MAX_BYTES = 40 * 1024 * 1024
# JPEGs are decoded at reduced size (Image.draft), so big camera photos are fine.
JPEG_MAX_PIXELS = 120_000_000
OTHER_MAX_PIXELS = 40_000_000
LARGE_SIDE = 2048
THUMB_SIDE = 600
COVER_SIDE = 1600
POSTER_SIDE = 720
VIDEO_MAX_BYTES = 1024 * 1024 * 1024
UPLOAD_LINK_SECONDS = 3 * 3600
TOKEN_SALT = 'cms.program-video-upload'
TOKEN_MAX_AGE = 24 * 3600
PHOTO_URL_SECONDS = 24 * 3600
VIDEO_URL_SECONDS = 6 * 3600
HOME_MAX = 10
TITLE_MAX = 150
SECTION_NAME_MAX = 80
SECTIONS_MAX = 30


# ---- files ------------------------------------------------------------------------

def file_url(field, seconds, request=None):
    if not field:
        return None
    try:
        return field.storage.url(field.name, expire=seconds)
    except TypeError:
        # Local file storage (development) has no expiry and gives only a path.
        url = field.url
        return request.build_absolute_uri(url) if request is not None else url


def _open_picture(upload, *, target_side):
    """Open a JPG/PNG/WebP upload, upright, as RGB. Raises UploadError in plain words."""
    if upload.size > PHOTO_MAX_BYTES:
        raise UploadError("This photo is larger than 40 MB. Please use a smaller one.")
    name = (getattr(upload, 'name', '') or '').lower()
    if name.endswith(('.heic', '.heif')):
        raise UploadError("iPhone HEIC photos are not supported yet. Please save them as JPG first.")
    try:
        picture = Image.open(upload)
        fmt = picture.format
        if fmt not in ('JPEG', 'PNG', 'WEBP'):
            raise UploadError("Choose a JPG, PNG or WebP photo.")
        limit = JPEG_MAX_PIXELS if fmt == 'JPEG' else OTHER_MAX_PIXELS
        if picture.width * picture.height > limit:
            raise UploadError("This photo has too many pixels. Please use a smaller one.")
        if fmt == 'JPEG':
            picture.draft('RGB', (target_side, target_side))  # decode at reduced size: fast, little memory
        picture = ImageOps.exif_transpose(picture)
        if picture.mode in ('RGBA', 'LA', 'P'):
            picture = picture.convert('RGBA')
            flat = Image.new('RGB', picture.size, (0, 0, 0))
            flat.paste(picture, mask=picture.getchannel('A'))
            picture = flat
        else:
            picture = picture.convert('RGB')
    except UploadError:
        raise
    except Exception:  # Pillow raises many kinds of errors for broken files
        raise UploadError("This photo could not be read. Choose a JPG, PNG or WebP photo.")
    return picture


def _jpeg(picture, side, quality):
    copy = picture.copy()
    copy.thumbnail((side, side), Image.LANCZOS)
    out = BytesIO()
    copy.save(out, 'JPEG', quality=quality, optimize=True, progressive=True)
    return out.getvalue(), copy.width, copy.height


def make_photo(upload):
    """(large jpeg bytes, preview jpeg bytes, width, height) of the large one."""
    picture = _open_picture(upload, target_side=LARGE_SIDE)
    large, w, h = _jpeg(picture, LARGE_SIDE, 82)
    thumb, _, _ = _jpeg(picture, THUMB_SIDE, 75)
    return large, thumb, w, h


def make_single(upload, side, quality=82):
    picture = _open_picture(upload, target_side=side)
    return _jpeg(picture, side, quality)


def _new_name(program, suffix=''):
    return f"{program.id}/{uuid.uuid4().hex}{suffix}.jpg"


# ---- reading ----------------------------------------------------------------------

def _count(kind):
    rows = (ProgramMedia.objects.filter(program=OuterRef('pk'), kind=kind, deleted_at__isnull=True)
            .order_by().values('program').annotate(c=Count('id')).values('c'))
    return Coalesce(Subquery(rows, output_field=IntegerField()), 0)


def programs_qs(*, include_hidden=False):
    qs = Program.objects.filter(deleted_at__isnull=True)
    if not include_hidden:
        qs = qs.filter(is_published=True)
    return qs.annotate(
        photo_count=_count(ProgramMedia.Kind.PHOTO), video_count=_count(ProgramMedia.Kind.VIDEO),
    ).order_by(F('event_date').desc(nulls_last=True), '-id')


def program_card(p, request=None, *, admin=False):
    data = {
        'id': p.id,
        'slug': p.slug,
        'title': p.title,
        'event_date': p.event_date.isoformat() if p.event_date else None,
        'place': p.place,
        'summary': p.summary,
        'cover_url': file_url(p.cover, PHOTO_URL_SECONDS, request),
        # Changes with the picture (the link itself changes on every request).
        'cover_key': p.cover.name if p.cover else '',
        'cover_ratio': p.cover_ratio,
        'photo_count': getattr(p, 'photo_count', 0),
        'video_count': getattr(p, 'video_count', 0),
    }
    if admin:
        data.update({'is_published': p.is_published, 'show_on_home': p.show_on_home, 'description': p.description})
    return data


def media_data(m, request=None, *, admin=False):
    photo = m.kind == ProgramMedia.Kind.PHOTO
    data = {
        'id': m.id,
        'kind': m.kind,
        'url': file_url(m.file, PHOTO_URL_SECONDS if photo else VIDEO_URL_SECONDS, request),
        'thumb_url': file_url(m.thumb, PHOTO_URL_SECONDS, request),
        'width': m.width,
        'height': m.height,
        'caption': m.caption,
        'section': m.section_id,
    }
    if admin:
        data['size'] = m.size
        data['file_key'] = m.file.name
    return data


def program_detail(p, request=None, *, admin=False):
    data = program_card(p, request, admin=admin)
    data['description'] = p.description
    sections = list(p.sections.all())
    place = {s.id: i for i, s in enumerate(sections)}
    media = list(p.media.filter(deleted_at__isnull=True).order_by('order', 'id'))
    photos = [m for m in media if m.kind == ProgramMedia.Kind.PHOTO]
    # Grouped: each section's photos in turn (in their own order), then photos without one.
    photos.sort(key=lambda m: place.get(m.section_id, len(sections)))
    data['photos'] = [media_data(m, request, admin=admin) for m in photos]
    data['videos'] = [media_data(m, request, admin=admin) for m in media if m.kind == ProgramMedia.Kind.VIDEO]
    used = {m.section_id for m in photos}
    # Visitors only see sections that have photos; admins see every one.
    data['sections'] = [{'id': s.id, 'name': s.name} for s in sections if admin or s.id in used]
    return data


# ---- changing -----------------------------------------------------------------------

def unique_slug(title):
    base = (slugify(title) or 'program')[:150].strip('-') or 'program'
    slug, n = base, 2
    while Program.objects.filter(slug=slug).exists():
        slug = f"{base}-{n}"
        n += 1
    return slug


def _flag(value, default=False):
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ('1', 'true', 'yes', 'on')


def apply_fields(program, data, files):
    """Copy the editable fields from a request onto `program`. Returns the names changed."""
    changed = []
    if 'title' in data:
        title = str(data.get('title') or '').strip()[:TITLE_MAX]
        if not title:
            raise UploadError("Give the program a name.")
        program.title = title
        changed.append('title')
    for field, limit in (('place', 120), ('summary', 300), ('description', 5000)):
        if field in data:
            setattr(program, field, str(data.get(field) or '').strip()[:limit])
            changed.append(field)
    if 'event_date' in data:
        raw = str(data.get('event_date') or '').strip()
        when = parse_date(raw) if raw else None
        if raw and when is None:
            raise UploadError("Write the date as YYYY-MM-DD.")
        program.event_date = when
        changed.append('event_date')
    for field in ('is_published', 'show_on_home'):
        if field in data:
            setattr(program, field, _flag(data.get(field)))
            changed.append(field)
    cover = files.get('cover') if files else None
    if cover:
        body, w, h = make_single(cover, COVER_SIDE)
        program.cover.save(f"{uuid.uuid4().hex}.jpg", ContentFile(body), save=False)
        program.cover_ratio = round(w / h, 4)
        changed.append('cover')
    elif data.get('cover_media'):
        media = ProgramMedia.objects.filter(
            pk=data.get('cover_media'), program_id=program.pk, kind=ProgramMedia.Kind.PHOTO, deleted_at__isnull=True,
        ).first() if program.pk else None
        if media is None:
            raise UploadError("Choose one of this program's photos as the cover.")
        program.cover.name = media.file.name  # the same picture; nothing is copied
        program.cover_ratio = round(media.width / media.height, 4) if media.width and media.height else None
        changed.append('cover')
    elif _flag(data.get('remove_cover')):
        program.cover = None
        program.cover_ratio = None
        changed.append('cover')
    return changed


def _next_order(program):
    last = program.media.order_by('-order').values_list('order', flat=True).first()
    return 0 if last is None else last + 1


def _section(program, value):
    """The program's section with id `value`, None for no section. Raises UploadError if it isn't one."""
    if value in (None, '', 'null', 'none', 0, '0'):
        return None
    try:
        sid = int(value)
    except (TypeError, ValueError):
        sid = None
    section = program.sections.filter(pk=sid).first() if sid else None
    if section is None:
        raise UploadError("That section is not part of this program. Please reload the page.")
    return section


def add_photo(program, upload, user, caption='', section=None):
    large, thumb, w, h = make_photo(upload)
    media = ProgramMedia(
        program=program, kind=ProgramMedia.Kind.PHOTO, width=w, height=h, size=len(large),
        caption=(caption or '').strip()[:300], order=_next_order(program), created_by=user, section=section,
    )
    media.file.save(_new_name(program), ContentFile(large), save=False)
    media.thumb.save(_new_name(program, '_t'), ContentFile(thumb), save=False)
    media.save()
    if not program.cover:
        program.cover.name = media.file.name
        program.cover_ratio = round(w / h, 4)
        program.save(update_fields=['cover', 'cover_ratio', 'updated_at'])
    return media


def start_video(program, user, *, file_name='', file_size=0):
    ext, content_type = video_content_type(file_name)
    if not content_type:
        raise UploadError("Upload an MP4, MOV, M4V or WebM video.")
    try:
        size = int(file_size or 0)
    except (TypeError, ValueError):
        size = 0
    if size <= 0:
        raise UploadError("This video file is empty.")
    if size > VIDEO_MAX_BYTES:
        raise UploadError("This video is larger than 1 GB. Please use a shorter or smaller video.")
    key = f"programs/{program.id}/{uuid.uuid4().hex}.{ext}"
    upload_url = _client().generate_presigned_url(
        'put_object', Params={'Bucket': _bucket(), 'Key': key, 'ContentType': content_type}, ExpiresIn=UPLOAD_LINK_SECONDS,
    )
    token = signing.dumps({'k': key, 'u': user.id, 'p': program.id}, salt=TOKEN_SALT)
    return {'upload_url': upload_url, 'upload_token': token, 'content_type': content_type, 'expires_in': UPLOAD_LINK_SECONDS}


def finish_video(program, user, token, caption=''):
    try:
        data = signing.loads(token or '', salt=TOKEN_SALT, max_age=TOKEN_MAX_AGE)
    except signing.SignatureExpired:
        raise UploadError("This upload has expired. Please upload the video again.")
    except signing.BadSignature:
        raise UploadError("This upload could not be verified. Please upload the video again.")
    if data.get('u') != user.id or data.get('p') != program.id:
        raise UploadError("This upload belongs to another account or program.", status=403)
    key = data['k']
    existing = ProgramMedia.objects.filter(file=key).first()
    if existing is not None:
        return existing  # finish was sent twice (a retry)
    size = uploaded_size(key)
    if not size:
        raise UploadError("The video did not reach storage. Please upload it again.")
    media = ProgramMedia(
        program=program, kind=ProgramMedia.Kind.VIDEO, size=size, caption=(caption or '').strip()[:300],
        order=_next_order(program), created_by=user,
    )
    media.file.name = key
    media.save()
    logger.info("program video uploaded program=%s media=%s bytes=%s by user=%s", program.id, media.id, size, user.id)
    return media


def set_poster(media, upload):
    body, w, h = make_single(upload, POSTER_SIDE, quality=78)
    media.thumb.save(_new_name(media.program, '_p'), ContentFile(body), save=False)
    media.width, media.height = w, h
    media.save(update_fields=['thumb', 'width', 'height'])
    return media


def poster_from_photo(media, photo_id):
    """Use one of the program's photos as the video's picture (its preview; nothing is copied)."""
    photo = ProgramMedia.objects.filter(
        pk=photo_id, program_id=media.program_id, kind=ProgramMedia.Kind.PHOTO, deleted_at__isnull=True,
    ).first() if str(photo_id or '').isdigit() else None
    if photo is None or not photo.thumb:
        raise UploadError("Choose one of this program's photos.")
    media.thumb.name = photo.thumb.name
    media.width, media.height = photo.width, photo.height
    media.save(update_fields=['thumb', 'width', 'height'])
    return media


def section_name(value, program, *, exclude=None):
    name = ' '.join(str(value or '').split())[:SECTION_NAME_MAX]
    if not name:
        raise UploadError("Give the section a name.")
    same = program.sections.filter(name__iexact=name)
    if exclude is not None:
        same = same.exclude(pk=exclude.pk)
    if same.exists():
        raise UploadError(f"There is already a section called \"{name}\".")
    return name


# ---- API --------------------------------------------------------------------------

def _error(exc):
    return Response({'detail': exc.message}, status=exc.status)


def _audit(request, action, target_id, description, metadata=None):
    AdminAuditLog.record(
        actor=request.user, action=action, target_type='Program', target_id=str(target_id),
        description=description, metadata=metadata or {},
    )


def _is_admin(user):
    return bool(user and user.is_authenticated and (user.is_superuser or user.is_staff))


class ProgramListView(APIView):
    """GET /api/cms/programs/?home=1 -- shown programs, newest first. Everyone, visitors too."""
    permission_classes = [AllowAny]

    def get(self, request):
        qs = programs_qs()
        if _flag(request.query_params.get('home')):
            qs = qs.filter(show_on_home=True)[:HOME_MAX]
        return Response({'results': [program_card(p, request) for p in qs]})


class ProgramDetailView(APIView):
    """GET /api/cms/programs/<slug>/ -- one program with its photos and videos (admins see hidden ones too)."""
    permission_classes = [AllowAny]

    def get(self, request, slug):
        program = programs_qs(include_hidden=_is_admin(request.user)).filter(slug=slug).first()
        if program is None:
            raise Http404
        return Response(program_detail(program, request))


def _admin_program(pk):
    program = programs_qs(include_hidden=True).filter(pk=pk).first()
    if program is None:
        raise Http404
    return program


class AdminProgramListView(APIView):
    """GET every program (hidden ones too); POST adds one (title, place, dates, texts, cover)."""
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request):
        return Response({'results': [program_card(p, request, admin=True) for p in programs_qs(include_hidden=True)]})

    def post(self, request):
        program = Program(created_by=request.user, show_on_home=True, is_published=False)
        # Plain values only (copying request.data would copy the uploaded files too).
        fields = ('title', 'place', 'summary', 'description', 'event_date', 'is_published', 'show_on_home')
        data = {k: request.data.get(k) for k in fields if k in request.data}
        data.setdefault('title', '')
        try:
            apply_fields(program, data, request.FILES)
        except UploadError as exc:
            return _error(exc)
        program.slug = unique_slug(program.title)
        program.save()
        _audit(request, 'PROGRAM_CREATED', program.id, f"Admin {request.user.username} added program #{program.id}",
               {'title': program.title})
        return Response(program_detail(_admin_program(program.pk), request, admin=True), status=status.HTTP_201_CREATED)


class AdminProgramDetailView(APIView):
    """GET with all photos and videos; PATCH changes fields or the cover; DELETE hides it for good."""
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request, pk):
        return Response(program_detail(_admin_program(pk), request, admin=True))

    def patch(self, request, pk):
        program = _admin_program(pk)
        try:
            changed = apply_fields(program, request.data, request.FILES)
        except UploadError as exc:
            return _error(exc)
        if changed:
            program.save()
            _audit(request, 'PROGRAM_UPDATED', program.id,
                   f"Admin {request.user.username} changed program #{program.id}", {'fields': changed})
        return Response(program_detail(_admin_program(pk), request, admin=True))

    def delete(self, request, pk):
        program = _admin_program(pk)
        program.deleted_at = timezone.now()
        program.save(update_fields=['deleted_at', 'updated_at'])
        _audit(request, 'PROGRAM_DELETED', program.id, f"Admin {request.user.username} deleted program #{program.id}",
               {'title': program.title, 'note': 'photos and videos kept in storage'})
        return Response(status=status.HTTP_204_NO_CONTENT)


class AdminProgramPhotoView(APIView):
    """POST multipart `photo` (one per request) and optional `caption`."""
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request, pk):
        program = _admin_program(pk)
        upload = request.FILES.get('photo')
        if not upload:
            return Response({'detail': "Choose a photo."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            section = _section(program, request.data.get('section'))
            media = add_photo(program, upload, request.user, request.data.get('caption', ''), section)
        except UploadError as exc:
            return _error(exc)
        return Response(media_data(media, request, admin=True), status=status.HTTP_201_CREATED)


class AdminProgramVideoStartView(APIView):
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request, pk):
        program = _admin_program(pk)
        try:
            data = start_video(program, request.user, file_name=request.data.get('file_name', ''),
                               file_size=request.data.get('file_size', 0))
        except UploadError as exc:
            return _error(exc)
        return Response(data)


class AdminProgramVideoFinishView(APIView):
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request, pk):
        program = _admin_program(pk)
        try:
            media = finish_video(program, request.user, request.data.get('upload_token'), request.data.get('caption', ''))
        except UploadError as exc:
            return _error(exc)
        return Response(media_data(media, request, admin=True), status=status.HTTP_201_CREATED)


def _admin_media(pk, mid):
    media = ProgramMedia.objects.filter(
        pk=mid, program_id=pk, program__deleted_at__isnull=True, deleted_at__isnull=True,
    ).select_related('program').first()
    if media is None:
        raise Http404
    return media


class AdminProgramMediaView(APIView):
    """PATCH the caption; DELETE hides the photo or video (the file stays in storage)."""
    permission_classes = [IsSuperAdminOrAdmin]

    def patch(self, request, pk, mid):
        media = _admin_media(pk, mid)
        if 'caption' in request.data:
            media.caption = str(request.data.get('caption') or '').strip()[:300]
            media.save(update_fields=['caption'])
        return Response(media_data(media, request, admin=True))

    def delete(self, request, pk, mid):
        media = _admin_media(pk, mid)
        media.deleted_at = timezone.now()
        media.save(update_fields=['deleted_at'])
        program = media.program
        if program.cover and program.cover.name == media.file.name:
            # The cover was this photo: use the next photo, or none.
            nxt = program.media.filter(kind=ProgramMedia.Kind.PHOTO, deleted_at__isnull=True).order_by('order', 'id').first()
            if nxt:
                program.cover.name = nxt.file.name
                program.cover_ratio = round(nxt.width / nxt.height, 4) if nxt.width and nxt.height else None
            else:
                program.cover = None
                program.cover_ratio = None
            program.save(update_fields=['cover', 'cover_ratio', 'updated_at'])
        _audit(request, 'PROGRAM_MEDIA_DELETED', pk,
               f"Admin {request.user.username} removed a {media.kind.lower()} from program #{pk}",
               {'media_id': media.id, 'file': media.file.name, 'note': 'kept in storage'})
        return Response(status=status.HTTP_204_NO_CONTENT)


class AdminProgramPosterView(APIView):
    """POST multipart `poster` (an image), or `photo` (the id of one of the program's photos):
    the still picture shown for a video."""
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request, pk, mid):
        media = _admin_media(pk, mid)
        upload = request.FILES.get('poster')
        photo = request.data.get('photo')
        if media.kind != ProgramMedia.Kind.VIDEO or not (upload or photo):
            return Response({'detail': "Send a picture for a video."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            if upload:
                set_poster(media, upload)
            else:
                poster_from_photo(media, photo)
        except UploadError as exc:
            return _error(exc)
        return Response(media_data(media, request, admin=True))


class AdminProgramSectionsView(APIView):
    """POST {name}: a new photo section at the end. Answers with the whole program."""
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request, pk):
        program = _admin_program(pk)
        if program.sections.count() >= SECTIONS_MAX:
            return Response({'detail': f"A program can have up to {SECTIONS_MAX} sections."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            name = section_name(request.data.get('name'), program)
        except UploadError as exc:
            return _error(exc)
        last = program.sections.order_by('-order').values_list('order', flat=True).first()
        section = ProgramSection.objects.create(program=program, name=name, order=0 if last is None else last + 1)
        _audit(request, 'PROGRAM_UPDATED', pk, f"Admin {request.user.username} added section \"{name}\" to program #{pk}",
               {'section_id': section.id})
        return Response(program_detail(_admin_program(pk), request, admin=True), status=status.HTTP_201_CREATED)


class AdminProgramSectionView(APIView):
    """PATCH {name} renames; DELETE removes the section (its photos stay, without a section)."""
    permission_classes = [IsSuperAdminOrAdmin]

    def _get(self, pk, sid):
        program = _admin_program(pk)
        section = program.sections.filter(pk=sid).first()
        if section is None:
            raise Http404
        return program, section

    def patch(self, request, pk, sid):
        program, section = self._get(pk, sid)
        try:
            section.name = section_name(request.data.get('name'), program, exclude=section)
        except UploadError as exc:
            return _error(exc)
        section.save(update_fields=['name'])
        return Response(program_detail(_admin_program(pk), request, admin=True))

    def delete(self, request, pk, sid):
        _, section = self._get(pk, sid)
        name = section.name
        section.delete()  # photos keep existing; their section becomes empty
        _audit(request, 'PROGRAM_UPDATED', pk, f"Admin {request.user.username} removed section \"{name}\" from program #{pk}",
               {'section_id': sid, 'note': 'photos kept, now without a section'})
        return Response(program_detail(_admin_program(pk), request, admin=True))


class AdminProgramSectionOrderView(APIView):
    """POST {ids: [...]} -- every section of the program, in the new order."""
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request, pk):
        program = _admin_program(pk)
        current = {s.id: s for s in program.sections.all()}
        try:
            wanted = [int(i) for i in request.data.get('ids')]
        except (TypeError, ValueError):
            wanted = None
        if not wanted or len(wanted) != len(current) or set(wanted) != set(current):
            return Response({'detail': 'The list has changed. Please reload the page.'}, status=status.HTTP_400_BAD_REQUEST)
        for place, sid in enumerate(wanted):
            current[sid].order = place
        ProgramSection.objects.bulk_update(current.values(), ['order'])
        return Response(program_detail(_admin_program(pk), request, admin=True))


class AdminProgramMoveToSectionView(APIView):
    """POST {ids: [photo ids], section: id or null} -- put these photos in a section (or none)."""
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request, pk):
        program = _admin_program(pk)
        try:
            ids = [int(i) for i in request.data.get('ids')]
        except (TypeError, ValueError):
            ids = []
        if not ids:
            return Response({'detail': "Choose at least one photo."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            section = _section(program, request.data.get('section'))
        except UploadError as exc:
            return _error(exc)
        photos = program.media.filter(pk__in=ids, kind=ProgramMedia.Kind.PHOTO, deleted_at__isnull=True)
        if photos.count() != len(set(ids)):
            return Response({'detail': 'The list has changed. Please reload the page.'}, status=status.HTTP_400_BAD_REQUEST)
        photos.update(section=section)
        return Response(program_detail(_admin_program(pk), request, admin=True))


class AdminProgramReorderView(APIView):
    """POST {ids: [...]} -- every photo and video of the program, in the new order."""
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request, pk):
        program = _admin_program(pk)
        ids = request.data.get('ids')
        current = {m.id: m for m in program.media.filter(deleted_at__isnull=True)}
        try:
            wanted = [int(i) for i in ids]
        except (TypeError, ValueError):
            wanted = None
        if not wanted or len(wanted) != len(current) or set(wanted) != set(current):
            return Response({'detail': 'The list has changed. Please reload the page.'}, status=status.HTTP_400_BAD_REQUEST)
        for place, mid in enumerate(wanted):
            current[mid].order = place
        ProgramMedia.objects.bulk_update(current.values(), ['order'])
        return Response({'ok': True})
