"""App banners: offers, wishes and notices on the mobile app's Home screen.

Admins add them (picture and/or text, an optional button, optional start and
end times). The app asks for the ones that are on right now; with none, it
shows nothing.
"""
import re
from io import BytesIO

from django.core.files.base import ContentFile
from django.db.models import F, Q
from django.utils import timezone
from PIL import Image, ImageOps
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from courses.models import Course
from users.models import AdminAuditLog
from users.permissions import IsSuperAdminOrAdmin

from .models import AppBanner

IMAGE_MAX_BYTES = 10 * 1024 * 1024
IMAGE_MAX_PIXELS = 50_000_000
IMAGE_MAX_SIDE = 1600  # sharp on every phone, small on mobile data
IMAGE_URL_SECONDS = 24 * 3600
APP_CARD_COLOUR = (20, 20, 20)  # behind transparent pictures, as in the app
MAX_SHOWN = 10


# ---- what the app sees ----------------------------------------------------------

def linkable_courses():
    """Courses every student can open: published recorded courses with videos."""
    return Course.objects.filter(
        course_type=Course.CourseType.RECORDED, is_published=True, modules__lessons__isnull=False,
    ).distinct()


def live_banners(*, iphone=False, now=None):
    now = now or timezone.now()
    qs = AppBanner.objects.filter(
        Q(starts_at__isnull=True) | Q(starts_at__lte=now),
        Q(ends_at__isnull=True) | Q(ends_at__gt=now),
        is_active=True, deleted_at__isnull=True,
    )
    if iphone:
        qs = qs.filter(show_on_iphone=True)
    return qs.order_by('order', '-id')


def image_url(banner, request):
    if not banner.image:
        return None
    try:
        return banner.image.storage.url(banner.image.name, expire=IMAGE_URL_SECONDS)
    except TypeError:
        # Local file storage (development) has no expiry and gives only a path.
        return request.build_absolute_uri(banner.image.url)


def app_data(banner, course_ids, request):
    link = None
    if banner.link_type == AppBanner.LinkType.COURSE and banner.course_id in course_ids:
        link = {'type': 'course', 'course_id': banner.course_id}
    elif banner.link_type == AppBanner.LinkType.LINK and banner.link_url:
        link = {'type': 'link', 'url': banner.link_url}
    return {
        'id': banner.id,
        'title': banner.title,
        'message': banner.message,
        # The name changes with the picture; the link changes on every request.
        'image_key': banner.image.name if banner.image else '',
        'image_url': image_url(banner, request),
        'image_ratio': banner.image_ratio,
        'button_text': banner.button_text or ('View course' if link and link['type'] == 'course' else 'Open'),
        'link': link,
    }


class AppBannersView(APIView):
    """GET /api/cms/app-banners/?platform=ios|android -- the banners that are on right now."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        iphone = request.query_params.get('platform') == 'ios'
        banners = list(live_banners(iphone=iphone)[:MAX_SHOWN])
        wanted = {b.course_id for b in banners if b.course_id}
        course_ids = set(linkable_courses().filter(id__in=wanted).values_list('id', flat=True)) if wanted else set()
        return Response({'results': [app_data(b, course_ids, request) for b in banners]})


# ---- admin ----------------------------------------------------------------------

def prepare_image(upload):
    """Check the picture and make it phone-sized. Returns (jpeg file, width / height)."""
    if upload.size > IMAGE_MAX_BYTES:
        raise serializers.ValidationError('This picture is larger than 10 MB. Please use a smaller one.')
    try:
        picture = Image.open(upload)
        if picture.format not in ('JPEG', 'PNG', 'WEBP'):
            raise ValueError(picture.format)
        if picture.width * picture.height > IMAGE_MAX_PIXELS:
            raise serializers.ValidationError('This picture is too large. Please use one under 5000 x 5000.')
        picture = ImageOps.exif_transpose(picture)
        picture.thumbnail((IMAGE_MAX_SIDE, IMAGE_MAX_SIDE))
        picture = picture.convert('RGBA')
        flat = Image.new('RGB', picture.size, APP_CARD_COLOUR)
        flat.paste(picture, mask=picture.getchannel('A'))
    except serializers.ValidationError:
        raise
    except Exception:  # Pillow raises many kinds of errors for broken files
        raise serializers.ValidationError('Choose a JPG, PNG or WebP picture.')
    out = BytesIO()
    flat.save(out, 'JPEG', quality=85, optimize=True)
    return ContentFile(out.getvalue(), name='banner.jpg'), round(flat.width / flat.height, 4)


class AdminAppBannerSerializer(serializers.ModelSerializer):
    image = serializers.FileField(required=False, allow_null=True, write_only=True)
    remove_image = serializers.BooleanField(required=False, default=False, write_only=True)
    image_url = serializers.SerializerMethodField()
    course_title = serializers.CharField(source='course.title', read_only=True, default=None)
    status = serializers.SerializerMethodField()

    class Meta:
        model = AppBanner
        fields = [
            'id', 'title', 'message', 'image', 'remove_image', 'image_url', 'image_ratio', 'button_text',
            'link_type', 'course', 'course_title', 'link_url', 'starts_at', 'ends_at', 'is_active',
            'show_on_iphone', 'order', 'status',
        ]
        read_only_fields = ['image_ratio', 'order']

    def get_image_url(self, obj):
        return image_url(obj, self.context['request'])

    def get_status(self, obj):
        now = timezone.now()
        if not obj.is_active:
            return 'OFF'
        if obj.ends_at and obj.ends_at <= now:
            return 'ENDED'
        if obj.starts_at and obj.starts_at > now:
            return 'SCHEDULED'
        return 'LIVE'

    def validate(self, attrs):
        new = attrs.get('image')
        remove = attrs.pop('remove_image', False)
        if new:
            attrs['image'], attrs['image_ratio'] = prepare_image(new)
        elif remove:
            attrs['image'], attrs['image_ratio'] = None, None
        else:
            attrs.pop('image', None)

        def value(name):
            return attrs[name] if name in attrs else getattr(self.instance, name, None)

        if not value('image') and not (value('title') or '').strip():
            raise serializers.ValidationError('Add a picture or a title.')
        starts, ends = value('starts_at'), value('ends_at')
        if starts and ends and ends <= starts:
            raise serializers.ValidationError('The end must be after the start.')

        kind = value('link_type')
        if kind == AppBanner.LinkType.COURSE:
            if not value('course'):
                raise serializers.ValidationError('Choose the course to open.')
            if attrs.get('course') and not linkable_courses().filter(pk=attrs['course'].pk).exists():
                raise serializers.ValidationError('Choose a published recorded course that has videos.')
        elif 'link_type' in attrs:
            attrs['course'] = None
        if kind == AppBanner.LinkType.LINK:
            link = (value('link_url') or '').strip()
            if not re.match(r'^https://[^\s/]+\.[^\s]+$', link, re.IGNORECASE):
                raise serializers.ValidationError(
                    'Use a full link starting with https:// (for example https://wa.me/91XXXXXXXXXX).')
            attrs['link_url'] = link
        elif 'link_type' in attrs:
            attrs['link_url'] = ''
        return attrs


def _message(errors):
    """The first message in plain words, naming the field unless the message already stands alone."""
    field, problems = next(iter(errors.items()))
    text = str(problems[0] if isinstance(problems, list) else problems)
    if field in ('non_field_errors', 'image'):
        return text
    return f"{field.replace('_', ' ').capitalize()}: {text}"


class AdminAppBannerViewSet(viewsets.ModelViewSet):
    """/api/cms/app-banners-admin/ -- list, add, change, remove and order the banners."""
    permission_classes = [IsSuperAdminOrAdmin]
    serializer_class = AdminAppBannerSerializer
    http_method_names = ['get', 'post', 'patch', 'delete']
    queryset = AppBanner.objects.filter(deleted_at__isnull=True).select_related('course').order_by('order', '-id')

    def _audit(self, what, banner, changes=()):
        AdminAuditLog.record(
            actor=self.request.user, action=f'APP_BANNER_{what}', target_type='AppBanner', target_id=str(banner.id),
            description=f"Admin {self.request.user.username} {what.lower()} app banner #{banner.id}",
            metadata={'title': banner.title, 'fields': sorted(changes)},
        )

    def _save(self, serializer, **extra):
        if not serializer.is_valid():
            return None, Response({'detail': _message(serializer.errors)}, status=status.HTTP_400_BAD_REQUEST)
        return serializer.save(**extra), None

    def list(self, request, *args, **kwargs):
        courses = linkable_courses().order_by('title').values('id', 'title')
        return Response({
            'results': self.get_serializer(self.get_queryset(), many=True).data,
            'courses': list(courses),
        })

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        banner, problem = self._save(serializer, created_by=request.user)
        if problem:
            return problem
        # New banners come first.
        AppBanner.objects.exclude(pk=banner.pk).update(order=F('order') + 1)
        self._audit('ADDED', banner)
        return Response(self.get_serializer(banner).data, status=status.HTTP_201_CREATED)

    def partial_update(self, request, *args, **kwargs):
        serializer = self.get_serializer(self.get_object(), data=request.data, partial=True)
        banner, problem = self._save(serializer)
        if problem:
            return problem
        self._audit('CHANGED', banner, request.data.keys())
        return Response(self.get_serializer(banner).data)

    def destroy(self, request, *args, **kwargs):
        # Kept in the database and the picture in storage; it only stops showing.
        banner = self.get_object()
        banner.deleted_at = timezone.now()
        banner.save(update_fields=['deleted_at'])
        self._audit('DELETED', banner)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['post'])
    def reorder(self, request):
        ids = request.data.get('ids')
        current = {b.id: b for b in self.get_queryset()}
        if not isinstance(ids, list) or len(ids) != len(current) or set(map(str, ids)) != set(map(str, current)):
            return Response({'detail': 'The list has changed. Please reload the page.'}, status=status.HTTP_400_BAD_REQUEST)
        for place, pk in enumerate(ids):
            banner = current[int(pk)]
            banner.order = place
        AppBanner.objects.bulk_update(current.values(), ['order'])
        return Response({'ok': True})
