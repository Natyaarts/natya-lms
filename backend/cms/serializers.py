import os
import re

from rest_framework import serializers
from .models import HeroSection, Feature

# The homepage clip: a short video, so keep uploads small.
PREVIEW_VIDEO_MAX_BYTES = 60 * 1024 * 1024
PREVIEW_VIDEO_EXTENSIONS = {'.mp4', '.webm', '.mov', '.m4v'}
# The clip's link is signed; it must outlive a visit to the homepage (the video loops).
PREVIEW_VIDEO_URL_SECONDS = 24 * 60 * 60

# The enquiry button may only open a web page, WhatsApp, a phone call, an email or a page on this site.
_SAFE_LINK = re.compile(r'^(https?://|tel:|mailto:|/(?!/))', re.IGNORECASE)


def preview_video_url(hero):
    if not hero.preview_video:
        return None
    try:
        return hero.preview_video.storage.url(hero.preview_video.name, expire=PREVIEW_VIDEO_URL_SECONDS)
    except TypeError:
        # Local file storage (development) has no expiry.
        return hero.preview_video.url


class HeroSectionSerializer(serializers.ModelSerializer):
    """Public homepage content."""
    preview_video_url = serializers.SerializerMethodField()

    class Meta:
        model = HeroSection
        exclude = ['preview_video']

    def get_preview_video_url(self, obj):
        return preview_video_url(obj)


class AdminHeroSectionSerializer(serializers.ModelSerializer):
    """Admin edit: also uploads or removes the class preview clip."""
    preview_video = serializers.FileField(required=False, allow_null=True, write_only=True)
    remove_preview_video = serializers.BooleanField(required=False, default=False, write_only=True)
    preview_video_url = serializers.SerializerMethodField()
    preview_video_name = serializers.SerializerMethodField()

    class Meta:
        model = HeroSection
        fields = '__all__'

    def get_preview_video_url(self, obj):
        return preview_video_url(obj)

    def get_preview_video_name(self, obj):
        return os.path.basename(obj.preview_video.name) if obj.preview_video else None

    def validate_preview_video(self, file):
        if not file:
            return file
        ext = os.path.splitext(file.name or '')[1].lower()
        content_type = (getattr(file, 'content_type', '') or '').lower()
        if ext not in PREVIEW_VIDEO_EXTENSIONS or (content_type and not content_type.startswith('video/')):
            raise serializers.ValidationError('Upload a video file (MP4, WebM or MOV).')
        if file.size > PREVIEW_VIDEO_MAX_BYTES:
            raise serializers.ValidationError('The video is too large. Keep it under 60 MB (a 15-second clip is usually 3-10 MB).')
        return file

    def validate_preview_button_link(self, value):
        value = (value or '').strip()
        if value and not _SAFE_LINK.match(value):
            raise serializers.ValidationError('Use a full link starting with https:// (for example https://wa.me/91XXXXXXXXXX) or a page on this site starting with /.')
        return value

    def update(self, instance, validated_data):
        remove = validated_data.pop('remove_preview_video', False)
        new_video = validated_data.pop('preview_video', None)
        if new_video:
            # The old clip stays in storage (media is never deleted); the homepage just stops using it.
            instance.preview_video = new_video
        elif remove:
            instance.preview_video = None
        return super().update(instance, validated_data)


class FeatureSerializer(serializers.ModelSerializer):
    class Meta:
        model = Feature
        fields = '__all__'
