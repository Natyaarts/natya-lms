from django.conf import settings
from django.db import models

class HeroSection(models.Model):
    title = models.CharField(max_length=255, default="Mastering Indian Classical Arts.")
    subtitle = models.CharField(max_length=255, default="Welcome to Natya LMS")
    description = models.TextField(default="Premium pre-recorded masterclasses, multi-lingual AI dubbing, and structured learning for all.")
    button_text = models.CharField(max_length=100, default="Browse Masterclasses")
    button_link = models.CharField(max_length=255, default="/courses")
    bg_image_url = models.URLField(max_length=500, default="https://natyaarts.com/img/hero.png")

    # Homepage class preview: a short clip so people enquiring can see a real class.
    preview_video = models.FileField(upload_to='homepage/preview/', blank=True, null=True)
    preview_title = models.CharField(max_length=120, blank=True, default="Adavu Fundamentals")
    preview_subtitle = models.CharField(max_length=120, blank=True, default="By Kalamandalam Sivaprasad")
    preview_button_text = models.CharField(max_length=60, blank=True, default="Enquire now")
    preview_button_link = models.CharField(
        max_length=500, blank=True, default="",
        help_text="Where the enquiry button goes, e.g. https://wa.me/91XXXXXXXXXX. Empty hides the button.",
    )

    def __str__(self):
        return "Hero Section Settings"

    class Meta:
        verbose_name_plural = "Hero Section"

class Feature(models.Model):
    title = models.CharField(max_length=255)
    description = models.TextField()
    order = models.IntegerField(default=0)

    class Meta:
        ordering = ['order']

    def __str__(self):
        return self.title


# ---------------------------------------------------------------------------
# Natya Moments: short vertical videos that everyone can watch on the website
# and in the app. Only admins upload them (browser -> S3); signed-in people
# can like and comment; admins can delete comments and turn comments off.
# Videos are never deleted from S3: deleting a moment only hides it.
# ---------------------------------------------------------------------------

class Moment(models.Model):
    title = models.CharField(max_length=120, blank=True, default='')
    caption = models.TextField(max_length=1000, blank=True, default='')
    # The S3 key of the video (uploaded straight from the admin's browser).
    video = models.FileField(upload_to='moments/', max_length=300)
    video_size = models.BigIntegerField(default=0)
    is_published = models.BooleanField(default=True, help_text="Shown to everyone when on.")
    comments_enabled = models.BooleanField(default=True, help_text="Off hides the comments and stops new ones.")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='moments_created',
    )
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)
    deleted_at = models.DateTimeField(null=True, blank=True, db_index=True)
    deleted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )

    class Meta:
        ordering = ['-created_at', '-id']

    def __str__(self):
        return self.title or f"Moment #{self.pk}"


class MomentLike(models.Model):
    moment = models.ForeignKey(Moment, on_delete=models.CASCADE, related_name='likes')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='moment_likes')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=['moment', 'user'], name='unique_moment_like')]


class MomentComment(models.Model):
    moment = models.ForeignKey(Moment, on_delete=models.CASCADE, related_name='comments')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='moment_comments')
    text = models.TextField(max_length=500)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    # Admins delete comments; the row is kept (hidden) for the record.
    deleted_at = models.DateTimeField(null=True, blank=True)
    deleted_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )

    class Meta:
        ordering = ['-created_at', '-id']
        indexes = [models.Index(fields=['moment', 'deleted_at', '-created_at'], name='moment_comment_list_idx')]


class MomentView(models.Model):
    """Someone signed in watched a Natya TV video (a few seconds at least).

    The feed puts videos a person has not watched yet first (cms/moments.py).
    """
    moment = models.ForeignKey(Moment, on_delete=models.CASCADE, related_name='views')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='moment_views')
    created_at = models.DateTimeField(auto_now_add=True)
    last_watched_at = models.DateTimeField(auto_now=True)
    watch_count = models.PositiveIntegerField(default=1)

    class Meta:
        constraints = [models.UniqueConstraint(fields=['moment', 'user'], name='unique_moment_view')]
        indexes = [models.Index(fields=['user', 'created_at'], name='moment_view_user_idx')]


class MomentCommentReport(models.Model):
    """Someone flagged a comment for the admins to look at."""
    comment = models.ForeignKey(MomentComment, on_delete=models.CASCADE, related_name='reports')
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='+')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=['comment', 'user'], name='unique_moment_comment_report')]


class AppBanner(models.Model):
    """An offer, wish or notice on the mobile app's Home screen (cms/app_banners.py)."""
    class LinkType(models.TextChoices):
        NONE = 'NONE', 'No button'
        COURSE = 'COURSE', 'Open a course'
        LINK = 'LINK', 'Open a link'

    title = models.CharField(max_length=120, blank=True, default='')
    message = models.TextField(max_length=500, blank=True, default='')
    image = models.FileField(upload_to='app-banners/', max_length=300, blank=True, null=True)
    image_ratio = models.FloatField(null=True, blank=True, help_text="Width divided by height.")
    button_text = models.CharField(max_length=30, blank=True, default='')
    link_type = models.CharField(max_length=10, choices=LinkType.choices, default=LinkType.NONE)
    course = models.ForeignKey('courses.Course', null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    link_url = models.CharField(max_length=500, blank=True, default='')
    starts_at = models.DateTimeField(null=True, blank=True, help_text="Empty: shows right away.")
    ends_at = models.DateTimeField(null=True, blank=True, help_text="Empty: shows until switched off.")
    is_active = models.BooleanField(default=True)
    # Off by default: Apple refuses apps that show offers for buying outside the App Store.
    show_on_iphone = models.BooleanField(default=False)
    order = models.PositiveIntegerField(default=0)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['order', '-id']

    def __str__(self):
        return self.title or f"App banner #{self.pk}"


# ---------------------------------------------------------------------------
# Programs: an event (annual day, a performance) with a cover, a write-up and
# its photos and videos. Everyone can see shown programs, visitors too; they
# appear as cards on the website and app Home (cms/programs.py).
# Nothing is deleted from S3: deleting only hides.
# ---------------------------------------------------------------------------

class Program(models.Model):
    title = models.CharField(max_length=150)
    # Used in the link (/programs/<slug>); set once, so shared links keep working.
    slug = models.SlugField(max_length=170, unique=True)
    event_date = models.DateField(null=True, blank=True)
    place = models.CharField(max_length=120, blank=True, default='')
    summary = models.TextField(max_length=300, blank=True, default='', help_text="The short text on the Home card.")
    description = models.TextField(max_length=5000, blank=True, default='', help_text="The full write-up on the program page.")
    cover = models.FileField(upload_to='programs/covers/', max_length=300, blank=True, null=True)
    cover_ratio = models.FloatField(null=True, blank=True, help_text="Width divided by height.")
    is_published = models.BooleanField(default=False, help_text="Shown to everyone when on.")
    show_on_home = models.BooleanField(default=True, help_text="A card on the website and app Home.")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-event_date', '-id']

    def __str__(self):
        return self.title


class ProgramSection(models.Model):
    """A group of a program's photos (e.g. "Chilanka Pooja", "On stage"). Videos have no section."""
    program = models.ForeignKey(Program, on_delete=models.CASCADE, related_name='sections')
    name = models.CharField(max_length=80)
    order = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['order', 'id']

    def __str__(self):
        return self.name


class ProgramMedia(models.Model):
    class Kind(models.TextChoices):
        PHOTO = 'PHOTO', 'Photo'
        VIDEO = 'VIDEO', 'Video'

    program = models.ForeignKey(Program, on_delete=models.CASCADE, related_name='media')
    kind = models.CharField(max_length=5, choices=Kind.choices)
    # Photo: the large JPEG we made. Video: the S3 key of the uploaded video.
    file = models.FileField(upload_to='programs/', max_length=300)
    # Photo: a small preview. Video: a still picture (poster), if the admin's browser made one.
    thumb = models.FileField(upload_to='programs/', max_length=300, blank=True, null=True)
    width = models.PositiveIntegerField(null=True, blank=True)
    height = models.PositiveIntegerField(null=True, blank=True)
    size = models.BigIntegerField(default=0)
    caption = models.CharField(max_length=300, blank=True, default='')
    order = models.PositiveIntegerField(default=0)
    # Photos only. Removing a section leaves its photos without one.
    section = models.ForeignKey(ProgramSection, null=True, blank=True, on_delete=models.SET_NULL, related_name='media')
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )
    created_at = models.DateTimeField(auto_now_add=True)
    deleted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['order', 'id']
        indexes = [models.Index(fields=['program', 'deleted_at', 'order'], name='program_media_list_idx')]
