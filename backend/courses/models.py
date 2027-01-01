import uuid
from decimal import Decimal

from django.db import models
from django.conf import settings
from django.core.exceptions import ValidationError
from django.core.validators import FileExtensionValidator, MinValueValidator, MaxValueValidator
from django.utils import timezone
from users.models import User

from .validators import ALLOWED_SUBMISSION_FILE_EXTENSIONS, validate_submission_file_size
from .validators import MATERIAL_FILE_EXTENSIONS, validate_material_file_size

class Course(models.Model):
    class CourseType(models.TextChoices):
        LIVE = "LIVE", "Live"
        RECORDED = "RECORDED", "Recorded"

    title = models.CharField(max_length=255)
    description = models.TextField()
    price = models.DecimalField(max_digits=10, decimal_places=2, default=0.00)
    thumbnail = models.ImageField(upload_to='course_thumbnails/', blank=True, null=True)
    is_published = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    course_type = models.CharField(
        max_length=20,
        choices=CourseType.choices,
        default=CourseType.RECORDED,
        db_index=True
    )
    apple_product_id = models.CharField(
        max_length=255,
        blank=True,
        null=True,
        unique=True,
        db_index=True,
        help_text="Optional custom Apple In-App Purchase Product ID (e.g., com.natyaarts.academy.course.5). If blank, defaults to com.natyaarts.academy.course.<id>."
    )

    def __str__(self):
        return self.title

class Module(models.Model):
    course = models.ForeignKey(Course, related_name='modules', on_delete=models.CASCADE)
    title = models.CharField(max_length=255)
    order = models.PositiveIntegerField(default=0)
    
    class Meta:
        ordering = ['order']

    def __str__(self):
        return f"{self.course.title} - {self.title}"

class VideoLesson(models.Model):
    module = models.ForeignKey(Module, related_name='lessons', on_delete=models.CASCADE)
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True)
    transcript = models.TextField(blank=True, help_text="Paste the English transcript here. AI will use this to generate dubbed audio tracks.")
    timed_transcript = models.TextField(
        blank=True,
        help_text="Manually timed transcript for perfect dubbing sync. Each line: HH:MM:SS --> Text spoken at that time. Example: 00:00:05 --> Hello and welcome to this class"
    )
    video_file = models.FileField(upload_to='videos/lessons/', blank=True, null=True, help_text="Upload the original MP4 video file")
    
    # Audio tracks will be stored in TranslatedAudio model

    order = models.PositiveIntegerField(default=0)
    
    class Meta:
        ordering = ['order']

    def __str__(self):
        return self.title


def module_material_upload_to(instance, filename):
    """Random object key under the course: the original name is kept in file_name, never in the key."""
    import os
    ext = os.path.splitext(filename or '')[1].lower()[:10]
    return f"course_materials/{instance.module.course_id}/{uuid.uuid4().hex}{ext}"


class ModuleMaterial(models.Model):
    """
    A study material (PDF, image, document, slides, audio) attached to a module.

    Stored privately (no public URL); students open it only through
    GET /api/courses/materials/<id>/open/, which checks their access to the
    course on every request and returns a short-lived link. Admins and the
    course's teachers/mentors add and remove materials
    (courses/services/materials.py).
    """
    module = models.ForeignKey(Module, related_name='materials', on_delete=models.CASCADE)
    title = models.CharField(max_length=255)
    file = models.FileField(
        upload_to=module_material_upload_to, max_length=500,
        validators=[FileExtensionValidator(allowed_extensions=MATERIAL_FILE_EXTENSIONS), validate_material_file_size],
    )
    file_name = models.CharField(max_length=255, help_text="Original file name, used when a student downloads it.")
    file_size = models.PositiveBigIntegerField(default=0)
    content_type = models.CharField(max_length=100, blank=True, default='')
    order = models.PositiveIntegerField(default=0)
    uploaded_by = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['order', 'id']

    def __str__(self):
        return self.title


def _remove_material_file(sender, instance, **kwargs):
    """Delete the stored file once a material row is gone (also when its module or course is deleted)."""
    name = instance.file.name if instance.file else ''
    if not name:
        return
    storage = instance.file.storage

    def _remove():
        try:
            storage.delete(name)
        except Exception:
            import logging
            logging.getLogger(__name__).warning("study material file cleanup failed for material_id=%s", instance.pk)

    from django.db import transaction
    transaction.on_commit(_remove)


models.signals.post_delete.connect(_remove_material_file, sender=ModuleMaterial, dispatch_uid='courses.module_material.remove_file')

class CourseInstructor(models.Model):
    """
    Real, explicit ownership/assignment relationship between a Course and a
    User who teaches/mentors it -- distinct from a student Enrollment.

    Phase 0 note: this model is introduced additively and is NOT yet wired
    into permissions, CourseViewSet.get_queryset, or teacher_students -- those
    still use the legacy "teacher enrolled in their own course" inference for
    now. This model exists so a data migration can capture today's real
    course/teacher relationships ahead of that rewiring (Phase 1), without
    touching any existing behavior yet. Supports multiple instructors per
    course (e.g. a Mentor alongside a Teacher) and an is_primary flag as a
    forward-looking hook for revenue/payout attribution.
    """
    class InstructorRole(models.TextChoices):
        TEACHER = "TEACHER", "Teacher"
        MENTOR = "MENTOR", "Mentor"
        ASSISTANT = "ASSISTANT", "Assistant"

    course = models.ForeignKey(Course, related_name='instructors', on_delete=models.CASCADE)
    user = models.ForeignKey(User, related_name='course_instructor_roles', on_delete=models.CASCADE)
    role = models.CharField(max_length=20, choices=InstructorRole.choices, default=InstructorRole.TEACHER)
    is_primary = models.BooleanField(default=False, help_text="Primary instructor for revenue/payout attribution (future use).")
    # Phase 3.5.2: percentage commission override for this specific
    # instructor/course, e.g. 30.00 = 30%. null = no rate configured yet --
    # the finance ledger (finance/services.py) treats a null rate as a
    # safe no-op (no LedgerEntry created), never a guessed/hardcoded
    # default, since no platform-wide default commission rate has been
    # decided (see the Phase 3.5.1 audit's Risks section). Admin-editable
    # via CourseInstructorAdmin -- this is a configuration input, not a
    # financial transaction record, so it does not get the read-only
    # treatment LedgerEntry/Payout get.
    commission_rate = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = ('course', 'user', 'role')
        ordering = ['-is_primary', 'created_at']

    def __str__(self):
        return f"{self.user.username} - {self.course.title} ({self.get_role_display()})"


class Bundle(models.Model):
    """
    Phase 3.3: a sellable catalog item made of multiple existing Courses,
    sold as one line item through the new Order/OrderItem system (see
    orders/models.py). Deliberately catalog data, not transactional data --
    lives alongside Course, not in the orders app -- mirroring the existing
    split where Purchase (a transaction) references Course (a catalog item)
    across the same app boundary.

    Uses a plain ManyToManyField for `courses`: Django's auto-generated
    through table already enforces a unique (bundle, course) pair at the DB
    level, so "prevent duplicate courses inside a bundle" needs no extra
    code -- `bundle.courses.add(x)` twice is naturally a no-op, not a
    duplicate row.
    """
    name = models.CharField(max_length=255)
    slug = models.SlugField(max_length=255, unique=True, blank=True)
    description = models.TextField(blank=True)
    courses = models.ManyToManyField(Course, related_name='bundles', blank=True)
    price = models.DecimalField(max_digits=10, decimal_places=2)
    currency = models.CharField(max_length=3, default='INR')
    thumbnail = models.ImageField(upload_to='bundle_thumbnails/', blank=True, null=True)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return self.name

    def save(self, *args, **kwargs):
        if not self.slug:
            from django.utils.text import slugify
            base_slug = slugify(self.name) or 'bundle'
            slug = base_slug
            suffix = 1
            while Bundle.objects.filter(slug=slug).exclude(pk=self.pk).exists():
                suffix += 1
                slug = f"{base_slug}-{suffix}"
            self.slug = slug
        super().save(*args, **kwargs)

    @property
    def is_purchasable(self):
        """
        A Bundle can be visible to admins/browsable while still being
        assembled, but must never be BUYABLE unless it's active AND every
        course inside it is actually published -- otherwise a student could
        pay for access to a course that isn't publicly available yet. This
        is the single enforcement point OrderViewSet.create() checks;
        listing/detail views deliberately do NOT hide a non-purchasable
        bundle, they just mark it as such (so admins can still see/edit it
        and a storefront can show "coming soon").
        """
        if not self.is_active:
            return False
        course_list = list(self.courses.all())
        if not course_list:
            return False
        return all(c.is_published for c in course_list)


class Enrollment(models.Model):
    user = models.ForeignKey(User, related_name='enrollments', on_delete=models.CASCADE)
    course = models.ForeignKey(Course, related_name='enrollments', on_delete=models.CASCADE)
    enrolled_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = ('user', 'course')

    def __str__(self):
        return f"{self.user.username} enrolled in {self.course.title}"


class CourseAccessPause(models.Model):
    """
    A temporary, admin-set pause of ONE student's access to ONE course.

    While active (resumed_at is null) the student cannot open the course's
    lessons, videos, assessments or assignments, does not see or join its live
    classes or old recordings, and gets no live-class notifications for it
    (see courses/services/course_pause.py). Nothing else is changed:
    enrolments, batch places, purchases, attendance and Zoom records are never
    touched, so resuming restores access exactly as it was. Rows are kept as
    history (who paused / resumed, and when).
    """
    student = models.ForeignKey(User, related_name='course_access_pauses', on_delete=models.CASCADE)
    course = models.ForeignKey(Course, related_name='access_pauses', on_delete=models.CASCADE)
    reason = models.CharField(max_length=500, blank=True, default='')
    paused_by = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    paused_at = models.DateTimeField(default=timezone.now)
    resumed_by = models.ForeignKey(User, null=True, blank=True, on_delete=models.SET_NULL, related_name='+')
    resumed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-paused_at', '-id']
        constraints = [
            models.UniqueConstraint(
                fields=['student', 'course'],
                condition=models.Q(resumed_at__isnull=True),
                name='one_active_course_access_pause',
            ),
        ]
        indexes = [models.Index(fields=['student', 'resumed_at'], name='course_pause_student_idx')]

    @property
    def is_active(self):
        return self.resumed_at is None

    def __str__(self):
        state = "paused" if self.is_active else "resumed"
        return f"{self.student_id} / course {self.course_id}: {state}"


class TranslatedAudio(models.Model):
    """
    An alternate audio track for a lesson, in a language other than the
    original (English) video audio. The track can come from anywhere --
    the AI dubbing pipeline (courses/services/ai_translator.py), a human
    voice artist, a studio, or any external service. The LMS only stores
    and serves the resulting file; it does not care how it was produced.
    """
    lesson = models.ForeignKey(VideoLesson, related_name='translated_audios', on_delete=models.CASCADE)
    language_code = models.CharField(max_length=10, help_text="e.g. ml-IN, ta-IN, hi-IN, es-ES")
    language_name = models.CharField(max_length=100, blank=True, default='', help_text="Display name, e.g. 'Malayalam'")
    audio_file = models.FileField(upload_to='videos/audios/')
    status = models.CharField(max_length=20, default='processing') # 'processing', 'completed', 'failed'
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = ('lesson', 'language_code')

    def __str__(self):
        return f"{self.lesson.title} - {self.language_code}"


class LessonProgress(models.Model):
    user = models.ForeignKey(User, related_name='lesson_progress', on_delete=models.CASCADE)
    lesson = models.ForeignKey(VideoLesson, related_name='progress_records', on_delete=models.CASCADE)

    last_watched_position = models.FloatField(default=0.0, help_text="Latest playback position in seconds")
    video_duration = models.FloatField(default=0.0, help_text="Total lesson video duration in seconds")
    completed = models.BooleanField(default=False)
    watched = models.BooleanField(
        default=False, db_default=False,
        help_text="The student has reached the end of the video at least once (going back later does not undo it).",
    )

    updated_at = models.DateTimeField(auto_now=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['user', 'lesson'], name='unique_user_lesson_progress')
        ]
        verbose_name_plural = "Lesson Progress Records"
        ordering = ['-updated_at']

    @property
    def progress_percentage(self):
        if self.video_duration > 0:
            return min(100.0, (self.last_watched_position / self.video_duration) * 100.0)
        return 0.0

    def __str__(self):
        return f"{self.user.username} - {self.lesson.title} ({self.progress_percentage:.1f}%)"


class LessonQuestion(models.Model):
    """
    A question about one recorded-course video. The student must answer all of a
    video's questions correctly to complete it (courses/services/lesson_questions.py).
    """
    lesson = models.ForeignKey(VideoLesson, related_name='questions', on_delete=models.CASCADE)
    text = models.TextField()
    hint = models.TextField(blank=True, help_text="Shown to the student after a wrong answer.")
    watch_from = models.PositiveIntegerField(null=True, blank=True, help_text="Part of the video to watch again after a wrong answer: start, in seconds.")
    watch_to = models.PositiveIntegerField(null=True, blank=True, help_text="End of that part, in seconds.")
    order = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['order', 'id']

    def __str__(self):
        return self.text[:80]


class LessonQuestionOption(models.Model):
    """One answer to choose from. is_correct is never sent to students."""
    question = models.ForeignKey(LessonQuestion, related_name='options', on_delete=models.CASCADE)
    text = models.CharField(max_length=500)
    is_correct = models.BooleanField(default=False)
    order = models.PositiveIntegerField(default=0)

    class Meta:
        ordering = ['order', 'id']

    def __str__(self):
        return self.text[:80]


class LessonQuestionAnswer(models.Model):
    """A student's latest answer to a question, and how often they got it wrong."""
    question = models.ForeignKey(LessonQuestion, related_name='student_answers', on_delete=models.CASCADE)
    student = models.ForeignKey(User, related_name='lesson_question_answers', on_delete=models.CASCADE)
    selected = models.JSONField(default=list, help_text="Ids of the chosen options.")
    is_correct = models.BooleanField(default=False)
    wrong_tries = models.PositiveIntegerField(default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['question', 'student'], name='unique_lesson_question_answer'),
        ]


class RecurrenceRule(models.Model):
    """
    Phase 2: describes a recurring LiveClass series. One RecurrenceRule is
    shared by every LiveClass occurrence it generates (LiveClass.recurrence_rule
    FK) -- this is the "proper recurring-series relationship" rather than a
    set of unrelated duplicated rows: editing/cancelling "the whole series"
    means bulk-operating over every still-SCHEDULED LiveClass sharing this
    rule; editing/cancelling "one occurrence" means touching that single
    LiveClass row directly, exactly like the existing reschedule/cancel
    actions already do -- unchanged.

    Occurrences are generated eagerly (not via a rolling Celery-beat window)
    at creation time, capped at MAX_OCCURRENCES, to keep this additive and
    operationally simple rather than introducing new scheduled-job infra.
    """
    class Frequency(models.TextChoices):
        ONE_TIME = "ONE_TIME", "One-time"
        DAILY = "DAILY", "Daily"
        WEEKLY = "WEEKLY", "Weekly"

    MAX_OCCURRENCES = 52

    frequency = models.CharField(max_length=20, choices=Frequency.choices, default=Frequency.ONE_TIME)
    weekdays = models.JSONField(
        default=list, blank=True,
        help_text="For WEEKLY frequency: list of weekday ints, Monday=0..Sunday=6 (Python weekday()). Ignored otherwise."
    )
    end_date = models.DateField(null=True, blank=True, help_text="Last date an occurrence may fall on. Mutually exclusive with occurrence_count in practice, but either/both may be set as a safety bound.")
    occurrence_count = models.PositiveIntegerField(null=True, blank=True, help_text="Max number of occurrences to generate.")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='created_recurrence_rules')
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"{self.get_frequency_display()} recurrence ({self.id})"


class LiveClass(models.Model):
    class MeetingProvider(models.TextChoices):
        ZOOM = "ZOOM", "Zoom"
        GOOGLE_MEET = "GOOGLE_MEET", "Google Meet"
        TEAMS = "TEAMS", "Teams"
        OTHER = "OTHER", "Other"

    class ClassStatus(models.TextChoices):
        # "ongoing" from the Phase 2 spec maps to the existing LIVE value --
        # kept as-is rather than renamed, to avoid breaking every existing
        # consumer (tests, admin display, API clients) of this choice.
        # "Rescheduled" is deliberately NOT a persisted status here: it's
        # represented as an event (the existing `reschedule` action fires a
        # notification and updates scheduled_start) rather than a terminal
        # state, so a class can be rescheduled more than once -- making it a
        # status would trip the "only SCHEDULED classes can be rescheduled"
        # guard after the very first reschedule.
        SCHEDULED = "SCHEDULED", "Scheduled"
        LIVE = "LIVE", "Live"
        COMPLETED = "COMPLETED", "Completed"
        CANCELLED = "CANCELLED", "Cancelled"

    class RecordingStatus(models.TextChoices):
        NONE = "NONE", "No Recording"
        PENDING = "PENDING", "Pending / Processing in Zoom"
        TRANSFERRING = "TRANSFERRING", "Transferring to S3"
        COMPLETED = "COMPLETED", "Completed & Verified"
        FAILED = "FAILED", "Failed"

    course = models.ForeignKey(
        Course,
        on_delete=models.CASCADE,
        related_name="live_classes",
        db_index=True
    )
    instructor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="conducted_live_classes",
        db_index=True
    )
    batch = models.ForeignKey(
        'LiveBatch',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="live_classes",
        db_index=True
    )
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True)
    scheduled_start = models.DateTimeField(db_index=True)
    duration_minutes = models.PositiveIntegerField()
    meeting_provider = models.CharField(
        max_length=20,
        choices=MeetingProvider.choices,
        default=MeetingProvider.OTHER
    )
    meeting_url = models.URLField(max_length=1000)
    host_url = models.TextField(blank=True, default='', help_text="Host start_url with ZAK token for instructor/admin to launch meeting as host.")
    status = models.CharField(
        max_length=20,
        choices=ClassStatus.choices,
        default=ClassStatus.SCHEDULED,
        db_index=True
    )
    cancellation_reason = models.TextField(blank=True)
    recording_url = models.URLField(max_length=1000, blank=True)
    recording_uploaded_at = models.DateTimeField(null=True, blank=True)
    is_recording_only = models.BooleanField(
        default=False,
        help_text="Added only to hold a manually uploaded recording for its batch and date "
                  "(no live session was scheduled in the system), so it has no meeting link.",
    )
    zoom_meeting_id = models.CharField(
        max_length=64,
        blank=True,
        default='',
        db_index=True,
        help_text="Zoom numeric meeting ID for direct indexed lookup."
    )
    zoom_uuid = models.CharField(
        max_length=128,
        blank=True,
        default='',
        db_index=True,
        help_text="Latest Zoom meeting instance UUID."
    )
    attendance_finalized_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="When Zoom attendance was last finalized from a complete post-meeting report.",
    )
    recording_status = models.CharField(
        max_length=20,
        choices=RecordingStatus.choices,
        default=RecordingStatus.NONE,
        db_index=True,
        help_text="Current state of Zoom-to-S3 recording transfer."
    )
    recurrence_rule = models.ForeignKey(
        RecurrenceRule, on_delete=models.SET_NULL, null=True, blank=True,
        related_name='occurrences',
        help_text="Set when this class was generated as part of a recurring series."
    )
    min_attendance_percentage = models.PositiveSmallIntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(1), MaxValueValidator(100)],
        help_text="Optional attendance percentage threshold override (1-100) for this class. If null, inherits global default."
    )
    substitute_instructor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="substituted_live_classes",
        db_index=True,
        help_text="Optional substitute instructor conducting this specific class instance."
    )
    is_substitute_instructor = models.BooleanField(
        default=False,
        help_text="Flag indicating whether a substitute instructor is assigned."
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["scheduled_start"]
        verbose_name_plural = "Live Classes"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(duration_minutes__gt=0),
                name="check_liveclass_positive_duration"
            ),
            models.CheckConstraint(
                condition=models.Q(
                    models.Q(is_substitute_instructor=True, substitute_instructor__isnull=False) |
                    models.Q(is_substitute_instructor=False, substitute_instructor__isnull=True)
                ),
                name="check_liveclass_substitute_flag_parity"
            ),
        ]

    @property
    def effective_instructor(self):
        """
        Precedence: substitute_instructor takes priority if assigned,
        falling back to the primary assigned instructor, then batch instructor.
        """
        if self.substitute_instructor:
            return self.substitute_instructor
        if self.instructor:
            return self.instructor
        if self.batch_id and getattr(self, 'batch', None):
            return self.batch.instructor
        return None

    @property
    def effective_instructor_id(self):
        if self.substitute_instructor_id:
            return self.substitute_instructor_id
        if self.instructor_id:
            return self.instructor_id
        if self.batch_id and getattr(self, 'batch', None):
            return self.batch.instructor_id
        return None

    def clean(self):
        super().clean()
        if self.duration_minutes is not None and self.duration_minutes <= 0:
            raise ValidationError({"duration_minutes": "Duration must be greater than 0."})
        if self.min_attendance_percentage is not None:
            if self.min_attendance_percentage < 1 or self.min_attendance_percentage > 100:
                raise ValidationError({"min_attendance_percentage": "Percentage must be between 1 and 100."})
        if self.batch:
            if not self.instructor_id:
                self.instructor = self.batch.instructor
            if self.course and self.course != self.batch.course:
                raise ValidationError({"course": "LiveClass course must match batch course."})
            if self.instructor and self.instructor != self.batch.instructor:
                raise ValidationError({"instructor": "LiveClass instructor must match batch instructor."})

        # Validate substitute instructor eligibility and non-identity with primary
        effective_primary_id = self.instructor_id or (self.batch.instructor_id if self.batch else None)
        if self.substitute_instructor:
            if not getattr(self.substitute_instructor, 'is_active', True):
                raise ValidationError({"substitute_instructor": "The substitute instructor must be an active user."})
            if not (
                self.substitute_instructor.is_superuser or self.substitute_instructor.is_staff
                or getattr(self.substitute_instructor, 'is_teacher', False)
                or getattr(self.substitute_instructor, 'is_mentor', False)
            ):
                raise ValidationError({"substitute_instructor": "The substitute instructor must be a teacher, mentor, or administrator."})
            if effective_primary_id and self.substitute_instructor_id == effective_primary_id:
                raise ValidationError({"substitute_instructor": "Substitute instructor cannot be the same as the assigned primary instructor."})

    def full_clean(self, exclude=None, validate_unique=True, validate_constraints=True):
        exclude = list(exclude) if exclude is not None else []
        if (self.meeting_provider == self.MeetingProvider.ZOOM or self.is_recording_only) and not self.meeting_url:
            if 'meeting_url' not in exclude:
                exclude.append('meeting_url')
        return super().full_clean(exclude=exclude, validate_unique=validate_unique, validate_constraints=validate_constraints)

    def save(self, *args, **kwargs):
        if self.batch:
            self.course = self.batch.course
            if not self.instructor_id:
                self.instructor = self.batch.instructor
        self.is_substitute_instructor = bool(self.substitute_instructor_id)
        self.full_clean()
        super().save(*args, **kwargs)

    def get_effective_min_attendance_percentage(self):
        """
        Returns the global attendance threshold. Per-class overrides were
        retired: any value still stored in `min_attendance_percentage` is
        ignored (kept only so the change is reversible without a migration).
        """
        return AttendanceConfiguration.get_default_percentage()

    def calculate_attendance_metrics(self, zoom_duration_seconds):
        """
        Calculates attendance percentage and suggested status based on:
        - zoom_duration_seconds (aggregated across sessions)
        - scheduled duration (self.duration_minutes * 60)
        - effective threshold (self.get_effective_min_attendance_percentage())

        Formula:
          attendance_percentage = (aggregated Zoom attendance duration / configured class duration) * 100
        Denominator is strictly scheduled class duration, NOT wall-clock elapsed time.
        """
        scheduled_seconds = max(1, (self.duration_minutes or 60) * 60)
        zoom_sec = max(0, int(zoom_duration_seconds or 0))
        raw_pct = (zoom_sec / scheduled_seconds) * 100.0
        # Displayed percentage must not exceed 100% even if attended time exceeds scheduled class duration
        percentage = min(100.0, round(raw_pct, 1))
        effective_threshold = self.get_effective_min_attendance_percentage()

        # PRESENT at/above the global threshold, otherwise ABSENT. Compared on
        # the unrounded percentage, so 74.96% is below a 75% threshold. LATE is
        # decided separately (apply_automatic_attendance, optional late rule).
        if zoom_sec > 0 and raw_pct >= effective_threshold:
            suggested_status = "PRESENT"
        else:
            suggested_status = "ABSENT"

        return {
            "attendance_percentage": percentage,
            "suggested_status": suggested_status,
            "effective_threshold": effective_threshold,
            "is_override": False,
            "scheduled_duration_minutes": self.duration_minutes or 60,
            "attended_duration_seconds": zoom_sec,
            "attended_duration_minutes": int(zoom_sec // 60),
        }

    @property
    def zoom_meeting_record(self):
        """Backwards-compatibility property returning the current ZoomMeetingRecord for this LiveClass."""
        return self.zoom_meeting_records.filter(is_current=True).first()

    def __str__(self):
        return f"{self.title} - {self.course.title} ({self.scheduled_start})"


class LiveBatch(models.Model):
    class BatchType(models.TextChoices):
        ONE_TO_ONE = "ONE_TO_ONE", "One-to-One"
        GROUP = "GROUP", "Group"

    course = models.ForeignKey(Course, related_name='live_batches', on_delete=models.CASCADE, db_index=True)
    instructor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="conducted_live_batches",
        db_index=True
    )
    mentor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="mentored_live_batches",
        db_index=True,
        help_text="Assigned mentor for this batch who reviews class reports and provides guidance."
    )
    substitute_teachers = models.ManyToManyField(
        settings.AUTH_USER_MODEL,
        blank=True,
        related_name="substitute_live_batches",
        help_text="Extra teachers who can view this batch, schedule and conduct its classes "
                  "(courses.services.batch_teachers).",
    )
    batch_type = models.CharField(
        max_length=20,
        choices=BatchType.choices,
        db_index=True
    )
    max_participants = models.PositiveIntegerField(
        null=True, blank=True,
        help_text="Only meaningful for GROUP batches. Leave blank for no cap. ONE_TO_ONE is always capped at 1 regardless of this field."
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name_plural = "Live Batches"

    def clean(self):
        super().clean()
        if self.course and self.course.course_type != Course.CourseType.LIVE:
            self.course.course_type = Course.CourseType.LIVE
            self.course.save(update_fields=['course_type'])
        if self.instructor and not (
            self.instructor.is_superuser or self.instructor.is_staff
            or getattr(self.instructor, 'is_teacher', False)
            or getattr(self.instructor, 'is_mentor', False)
        ):
            raise ValidationError("The instructor must be a teacher, mentor, or administrator.")
        if self.mentor and not (
            self.mentor.is_superuser or self.mentor.is_staff
            or getattr(self.mentor, 'is_mentor', False)
            or getattr(self.mentor, 'is_teacher', False)
        ):
            raise ValidationError("The mentor must be a mentor, teacher, or administrator.")
        if self.batch_type == self.BatchType.ONE_TO_ONE and self.max_participants not in (None, 1):
            raise ValidationError({"max_participants": "A ONE_TO_ONE batch is always capped at 1 -- leave this blank."})

    def save(self, *args, **kwargs):
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.get_batch_type_display()} Batch for {self.course.title} (Instructor: {self.instructor.username if self.instructor else 'None'})"


class LiveBatchStudent(models.Model):
    batch = models.ForeignKey(LiveBatch, related_name='students', on_delete=models.CASCADE, db_index=True)
    student = models.ForeignKey(settings.AUTH_USER_MODEL, related_name='live_batch_assignments', on_delete=models.CASCADE, db_index=True)
    purchase = models.ForeignKey(
        'orders.Purchase',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='live_batch_assignments',
        db_index=True
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        unique_together = ('batch', 'student')
        ordering = ["-created_at"]
        verbose_name_plural = "Live Batch Students"

    def clean(self):
        super().clean()
        if self.batch and self.batch.batch_type == LiveBatch.BatchType.ONE_TO_ONE:
            existing_assignments = LiveBatchStudent.objects.filter(batch=self.batch)
            if self.pk:
                existing_assignments = existing_assignments.exclude(pk=self.pk)
            if existing_assignments.exists():
                raise ValidationError("A ONE_TO_ONE batch can have at most one student.")

    def save(self, *args, **kwargs):
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.student.username} assigned to batch {self.batch.id}"


class TeacherAvailability(models.Model):
    """
    Phase 2: a teacher/mentor's weekly availability windows, used to extend
    LiveClassSerializer's existing conflict-detection. Multiple rows for the
    same day naturally express a break (e.g. 09:00-12:00 and 13:00-17:00).
    Deliberately opt-in: if a user has zero rows, no availability
    restriction is enforced for them (backward compatible -- existing
    scheduling behavior for every instructor who predates this feature is
    unchanged).
    """
    class Weekday(models.IntegerChoices):
        MONDAY = 0, "Monday"
        TUESDAY = 1, "Tuesday"
        WEDNESDAY = 2, "Wednesday"
        THURSDAY = 3, "Thursday"
        FRIDAY = 4, "Friday"
        SATURDAY = 5, "Saturday"
        SUNDAY = 6, "Sunday"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, related_name='availability_windows', on_delete=models.CASCADE, db_index=True)
    day_of_week = models.IntegerField(choices=Weekday.choices)
    start_time = models.TimeField()
    end_time = models.TimeField()
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['day_of_week', 'start_time']
        verbose_name_plural = "Teacher Availability Windows"

    def clean(self):
        super().clean()
        if self.user and not (
            getattr(self.user, 'is_teacher', False) or getattr(self.user, 'is_mentor', False)
            or self.user.is_staff or self.user.is_superuser
        ):
            raise ValidationError("Only teacher, mentor, or admin accounts can set availability.")
        if self.start_time and self.end_time and self.start_time >= self.end_time:
            raise ValidationError({"end_time": "End time must be after start time."})

    def save(self, *args, **kwargs):
        self.full_clean()
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.user.username} - {self.get_day_of_week_display()} {self.start_time}-{self.end_time}"


class AttendanceConfiguration(models.Model):
    """
    Global attendance configuration singleton.
    Stores the system-wide default minimum attendance percentage required for a student
    to be suggested as PRESENT across all live classes.
    """
    default_min_attendance_percentage = models.PositiveSmallIntegerField(
        default=75,
        validators=[MinValueValidator(1), MaxValueValidator(100)],
        help_text="Global default minimum attendance percentage (1-100) required to suggest PRESENT."
    )
    late_after_minutes = models.PositiveSmallIntegerField(
        default=0,
        db_default=0,
        validators=[MaxValueValidator(240)],
        help_text=(
            "0 = off. Otherwise a student who meets the threshold but first joined Zoom more than "
            "this many minutes after the class started is marked LATE instead of PRESENT."
        ),
    )
    finalize_after_minutes = models.PositiveSmallIntegerField(
        default=15,
        db_default=15,
        validators=[MaxValueValidator(1440)],
        help_text=(
            "Minutes to wait after the Zoom meeting ended before attendance is finalized. "
            "Students with no Zoom attendance are marked ABSENT only when every Zoom joiner "
            "has been identified; otherwise they stay NOT VERIFIED."
        ),
    )
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="updated_attendance_configurations"
    )

    class Meta:
        verbose_name = "Attendance Configuration"
        verbose_name_plural = "Attendance Configurations"

    def __str__(self):
        return f"Global Attendance Config (Default: {self.default_min_attendance_percentage}%)"

    def clean(self):
        super().clean()
        if self.default_min_attendance_percentage is not None:
            if self.default_min_attendance_percentage < 1 or self.default_min_attendance_percentage > 100:
                raise ValidationError({"default_min_attendance_percentage": "Percentage must be between 1 and 100."})

    def save(self, *args, **kwargs):
        self.full_clean()
        if not self.pk and AttendanceConfiguration.objects.exists():
            self.pk = AttendanceConfiguration.objects.first().pk
        elif not self.pk:
            self.pk = 1
        super().save(*args, **kwargs)

    @classmethod
    def get_default_percentage(cls):
        config = cls.objects.filter(pk=1).first()
        return config.default_min_attendance_percentage if config else 75

    @classmethod
    def get_finalize_after_minutes(cls):
        config = cls.objects.filter(pk=1).first()
        return config.finalize_after_minutes if config else 15

    @classmethod
    def get_late_after_minutes(cls):
        config = cls.objects.filter(pk=1).first()
        return config.late_after_minutes if config else 0

    @classmethod
    def get_solo(cls):
        config, _ = cls.objects.get_or_create(
            pk=1,
            defaults={'default_min_attendance_percentage': 75}
        )
        return config


class Attendance(models.Model):
    """
    Phase 2: per-student attendance for a LiveClass. Deliberately separate
    from LessonProgress (recorded-course watch progress) and Enrollment
    (course access) -- attendance is specific to a single live session.
    """
    class Status(models.TextChoices):
        PRESENT = "PRESENT", "Present"
        ABSENT = "ABSENT", "Absent"
        LATE = "LATE", "Late"
        EXCUSED = "EXCUSED", "Excused"
        # Not enough evidence to decide yet (e.g. a Zoom joiner not yet
        # identified). Never counted as attended and never treated as absent.
        NOT_VERIFIED = "NOT_VERIFIED", "Not verified"

    # Statuses a teacher or admin can set by hand.
    MANUAL_STATUSES = ("PRESENT", "LATE", "ABSENT", "EXCUSED")

    live_class = models.ForeignKey(LiveClass, related_name='attendance_records', on_delete=models.CASCADE, db_index=True)
    student = models.ForeignKey(settings.AUTH_USER_MODEL, related_name='live_class_attendance', on_delete=models.CASCADE, db_index=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.NOT_VERIFIED)
    duration_minutes = models.PositiveIntegerField(default=0, help_text="Total minutes the student was present in this session")
    joined_at = models.DateTimeField(null=True, blank=True, help_text="Timestamp when student joined the session")
    left_at = models.DateTimeField(null=True, blank=True, help_text="Timestamp when student left the session")
    marked_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='attendance_marked')
    marked_at = models.DateTimeField(auto_now=True)
    notes = models.TextField(blank=True)

    # Zoom participation evidence & reconciliation audit fields
    first_joined_at = models.DateTimeField(null=True, blank=True, help_text="Timestamp when student first joined any session")
    last_left_at = models.DateTimeField(null=True, blank=True, help_text="Timestamp when student last left a session")
    is_currently_in_class = models.BooleanField(default=False, db_index=True, help_text="True if student has an active connection")
    zoom_reported_duration_seconds = models.PositiveIntegerField(default=0, help_text="Total seconds reported by Zoom participant report")
    is_manual_override = models.BooleanField(default=False, help_text="True if admin manually decided status")
    is_duration_manual_override = models.BooleanField(default=False, help_text="True if admin explicitly edited duration")
    reconciliation_status = models.CharField(
        max_length=20,
        default='PENDING',
        choices=[
            ('PENDING', 'Pending'),
            ('RECONCILED', 'Reconciled'),
            ('FAILED', 'Failed'),
            ('MANUAL', 'Manual'),
        ]
    )
    last_webhook_at = models.DateTimeField(null=True, blank=True)
    reconciled_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        unique_together = ('live_class', 'student')
        ordering = ['-marked_at']
        verbose_name_plural = "Attendance Records"

    def __str__(self):
        return f"{self.student.username} - {self.live_class.title} ({self.status} - {self.duration_minutes}m)"

    def calculate_total_duration_seconds(self, current_time=None):
        """
        Calculates total duration across all AttendanceSession records without double counting.
        Computes the union of attended time intervals, preventing overlapping sessions
        (e.g. multi-device logins or concurrent connections) from inflating the duration.
        """
        from django.utils import timezone
        now = current_time or timezone.now()
        intervals = []
        for s in self.sessions.all():
            start = s.join_time
            if not start:
                continue
            if s.leave_time:
                end = s.leave_time
            elif s.is_active:
                end = now
            elif s.duration_seconds > 0:
                end = start + timezone.timedelta(seconds=s.duration_seconds)
            else:
                end = start

            if end > start:
                intervals.append((start, end))

        if not intervals:
            return 0

        # Sort intervals by start time ascending
        intervals.sort(key=lambda x: x[0])

        # Merge overlapping or contiguous intervals
        merged = [intervals[0]]
        for current_start, current_end in intervals[1:]:
            prev_start, prev_end = merged[-1]
            if current_start <= prev_end:
                merged[-1] = (prev_start, max(prev_end, current_end))
            else:
                merged.append((current_start, current_end))

        total_seconds = sum(int((end - start).total_seconds()) for start, end in merged)
        return max(0, total_seconds)


class AttendanceSession(models.Model):
    """
    Tracks an individual connection session for a student in a LiveClass.
    Supports students joining, leaving, and reconnecting multiple times.
    """
    class Source(models.TextChoices):
        WEBHOOK = "WEBHOOK", "Webhook"
        REPORT = "REPORT", "Report"
        MANUAL = "MANUAL", "Manual"

    attendance = models.ForeignKey(
        Attendance,
        related_name="sessions",
        on_delete=models.CASCADE,
        db_index=True
    )
    session_id = models.CharField(
        max_length=255,
        unique=True,
        db_index=True,
        help_text="Unique session key (e.g. {live_class_id}:{student_id}:{participant_uuid_or_idx}:{join_ts})"
    )
    zoom_participant_uuid = models.CharField(max_length=128, blank=True, db_index=True)
    zoom_user_id = models.CharField(max_length=128, blank=True)
    zoom_registrant_id = models.CharField(max_length=128, blank=True)
    join_time = models.DateTimeField(db_index=True)
    leave_time = models.DateTimeField(null=True, blank=True)
    duration_seconds = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True, db_index=True)
    source = models.CharField(max_length=20, choices=Source.choices, default=Source.WEBHOOK)
    raw_evidence = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["join_time"]
        verbose_name = "Attendance Session"
        verbose_name_plural = "Attendance Sessions"

    def __str__(self):
        return f"{self.attendance.student.username} session ({self.join_time.isoformat()} - {self.duration_seconds}s)"

    def calculate_duration(self, current_time=None):
        """Calculates current duration in seconds without mutating if leave_time is None."""
        from django.utils import timezone
        if self.leave_time and self.join_time:
            return max(0, int((self.leave_time - self.join_time).total_seconds()))
        elif self.join_time and self.is_active:
            now = current_time or timezone.now()
            return max(0, int((now - self.join_time).total_seconds()))
        return self.duration_seconds


class UnmatchedZoomParticipant(models.Model):
    """
    Stores Zoom participants whose identity could not be automatically resolved.
    Held for manual admin review and linking with row locking.
    """
    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending"
        RESOLVED = "RESOLVED", "Resolved"
        IGNORED = "IGNORED", "Ignored"

    live_class = models.ForeignKey(
        LiveClass,
        related_name="unmatched_participants",
        on_delete=models.CASCADE,
        db_index=True
    )
    zoom_participant_uuid = models.CharField(max_length=128, blank=True, db_index=True)
    zoom_user_id = models.CharField(max_length=128, blank=True)
    participant_name = models.CharField(max_length=255, blank=True)
    participant_email = models.CharField(max_length=255, blank=True)
    join_time = models.DateTimeField(null=True, blank=True)
    leave_time = models.DateTimeField(null=True, blank=True)
    duration_seconds = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.PENDING,
        db_index=True
    )
    linked_student = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="linked_zoom_participants"
    )
    resolved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="resolved_zoom_participants"
    )
    resolved_at = models.DateTimeField(null=True, blank=True)
    raw_evidence = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Unmatched Zoom Participant"
        verbose_name_plural = "Unmatched Zoom Participants"

    def __str__(self):
        return f"{self.participant_name or self.zoom_participant_uuid} ({self.status}) for {self.live_class.title}"


class ZoomIdentityLink(models.Model):
    """
    Learned identity: a stable Zoom account ID (present only for participants
    signed in to Zoom) that an admin explicitly linked to a student. Used to
    recognise the same signed-in Zoom account in later classes. Display names
    and device names are never stored or matched here.

    If the same Zoom account is ever linked to a different student (e.g. a
    shared family account), the link is marked ambiguous and is no longer used
    for automatic matching.
    """
    zoom_account_id = models.CharField(max_length=128, unique=True, db_index=True)
    student = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="zoom_identity_links",
    )
    is_ambiguous = models.BooleanField(
        default=False,
        help_text="Linked to more than one student; never used for automatic matching.",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_zoom_identity_links",
    )
    source_live_class = models.ForeignKey(
        LiveClass,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="+",
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Zoom Identity Link"
        verbose_name_plural = "Zoom Identity Links"

    def __str__(self):
        flag = " (ambiguous)" if self.is_ambiguous else ""
        return f"Zoom account {self.zoom_account_id} -> user #{self.student_id}{flag}"


class LiveClassJoinIntent(models.Model):
    """
    Secure, short-lived token generated when a student clicks 'Join Class' in the LMS.
    Used to correlate anonymous or phone-only attendees joining Zoom without email.
    """
    student = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="live_class_join_intents",
        db_index=True
    )
    live_class = models.ForeignKey(
        LiveClass,
        on_delete=models.CASCADE,
        related_name="join_intents",
        db_index=True
    )
    token = models.CharField(max_length=64, unique=True, db_index=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    user_agent = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)
    is_used = models.BooleanField(default=False)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"JoinIntent: {self.student.username} -> {self.live_class.title}"

    @property
    def is_valid(self):
        from django.utils import timezone
        return not self.is_used and timezone.now() < self.expires_at


class LiveClassRegistrant(models.Model):
    """
    Stores Zoom Meeting registrant records for students with valid emails.
    """
    live_class = models.ForeignKey(
        LiveClass,
        on_delete=models.CASCADE,
        related_name="zoom_registrants",
        db_index=True
    )
    student = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="zoom_registrations",
        db_index=True
    )
    registrant_id = models.CharField(max_length=128, db_index=True)
    join_url = models.URLField(max_length=1000, blank=True)
    email = models.EmailField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        unique_together = ('live_class', 'student')
        verbose_name = "Live Class Registrant"
        verbose_name_plural = "Live Class Registrants"

    def __str__(self):
        return f"{self.student.username} (reg_id={self.registrant_id}) for {self.live_class.title}"


# =============================================================================
# Phase 4.1: Assessment Engine Foundation
#
# Models only -- deliberately NOT the full quiz-taking flow. Hierarchy:
#   Course -> Module -> Assessment -> Question -> QuestionOption
#
# Student attempts/answers/scoring belong to a later phase (see each
# model's own docstring for why on_delete was chosen deliberately) --
# nothing here stores a student's answer, and nothing here computes or
# persists a score. is_correct on QuestionOption is intentionally the
# only place "the right answer" lives, and it must never be serialized to
# a learner-facing API (no such API exists yet in this phase).
# =============================================================================

class Assessment(models.Model):
    """
    One quiz/test attached to a single Module -- e.g. "Module 3 Quiz".
    CASCADE from Module: an assessment has no meaning independent of its
    module (same rationale as VideoLesson -> Module above); deleting a
    module should delete the assessments defined under it.
    """
    module = models.ForeignKey(Module, related_name='assessments', on_delete=models.CASCADE)
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True)
    instructions = models.TextField(blank=True, help_text="Shown to the student before they start the attempt.")
    order = models.PositiveIntegerField(default=0, help_text="Display order among this module's assessments.")
    is_published = models.BooleanField(default=False, db_index=True)

    passing_percentage = models.DecimalField(
        max_digits=5, decimal_places=2, default=Decimal("40.00"),
        validators=[MinValueValidator(Decimal("0.00")), MaxValueValidator(Decimal("100.00"))],
        help_text="Minimum percentage of marks required to pass this assessment.",
    )
    max_attempts = models.PositiveIntegerField(
        default=1,
        validators=[MinValueValidator(1)],
        help_text="How many times a student may attempt this assessment.",
    )
    time_limit_minutes = models.PositiveIntegerField(
        null=True, blank=True,
        validators=[MinValueValidator(1)],
        help_text="Leave blank for no time limit.",
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['module', 'order'], name='unique_module_assessment_order'),
        ]
        ordering = ['order']

    def __str__(self):
        return f"{self.module.course.title} - {self.module.title} - {self.title}"


class Question(models.Model):
    """
    A single question belonging to one Assessment. CASCADE from Assessment
    for the same reason Assessment cascades from Module -- a question has
    no meaning independent of the assessment it was written for.

    question_type only supports SINGLE_CHOICE and MULTIPLE_CHOICE for now
    (per Phase 4.1 scope -- essay/free-text grading is explicitly out of
    scope for this phase, so no ESSAY/SHORT_ANSWER choice is added yet:
    adding the enum value without any way to grade it would be a
    half-built, misleading option in every admin dropdown).
    """
    class QuestionType(models.TextChoices):
        SINGLE_CHOICE = "SINGLE_CHOICE", "Single Choice"
        MULTIPLE_CHOICE = "MULTIPLE_CHOICE", "Multiple Choice"

    assessment = models.ForeignKey(Assessment, related_name='questions', on_delete=models.CASCADE)
    question_text = models.TextField()
    question_type = models.CharField(max_length=20, choices=QuestionType.choices, default=QuestionType.SINGLE_CHOICE)
    order = models.PositiveIntegerField(default=0)
    marks = models.DecimalField(
        max_digits=6, decimal_places=2, default=Decimal("1.00"),
        validators=[MinValueValidator(Decimal("0.01"))],
        help_text="Marks awarded for answering this question correctly. Decimal, not float, to keep scoring exact.",
    )
    explanation = models.TextField(blank=True, help_text="Optional explanation shown to the student after the attempt is graded (a later phase).")
    is_required = models.BooleanField(default=True, help_text="Whether the student must answer this question to submit the attempt.")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['assessment', 'order'], name='unique_assessment_question_order'),
        ]
        ordering = ['order']

    def __str__(self):
        return f"{self.assessment.title} - Q{self.order}: {self.question_text[:50]}"


class QuestionOption(models.Model):
    """
    One answer choice for a Question. CASCADE from Question for the same
    reason Question cascades from Assessment.

    is_correct is the ONLY place the right answer is recorded. It must
    stay admin-only (see courses/admin.py) and must never be included in
    a learner-facing serializer -- Phase 4.2's safe serializers
    (SafeQuestionOptionSerializer et al. in courses/serializers.py)
    explicitly whitelist fields rather than excluding this one, so a
    field added to this model in the future can't leak by omission.

    Whether a SINGLE_CHOICE question has exactly one is_correct=True
    option, and a MULTIPLE_CHOICE question has at least one, cannot be
    expressed as a single-row database constraint (it depends on sibling
    rows) -- it is enforced at the admin-form layer instead (see
    QuestionOptionInlineFormSet in courses/admin.py), the only place that
    currently mutates these rows.
    """
    question = models.ForeignKey(Question, related_name='options', on_delete=models.CASCADE)
    option_text = models.TextField()
    order = models.PositiveIntegerField(default=0)
    is_correct = models.BooleanField(default=False)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['question', 'order'], name='unique_question_option_order'),
        ]
        ordering = ['order']

    def __str__(self):
        return f"{self.question} - Option {self.order}"


# =============================================================================
# Phase 4.2: Assessment Attempts & Scoring
#
# AssessmentAttempt / AssessmentAnswer / AssessmentAnswerOption.
#
# Historical-integrity strategy (see the Phase 4.2 report for the full
# reasoning): the attempt's score/percentage/passed are computed ONCE at
# submission time and stored on the row -- never recomputed from live
# Question/QuestionOption data on read. That alone means a later admin
# edit to a question's marks or an option's correctness can never change
# an already-submitted result. What CAN'T be protected that way is
# *deletion*: deleting a Question or QuestionOption that already has
# recorded answers would silently destroy that part of the historical
# record. So both `AssessmentAnswer.question` and
# `AssessmentAnswerOption.option` use on_delete=PROTECT (the same
# precedent this codebase already uses for Purchase/LedgerEntry/Refund
# referencing Course/User/SubscriptionPlan) -- deleting a question or
# option that a student has ever answered is a deliberate, blocked
# action, not a silent one. `AssessmentAttempt.assessment` is PROTECT for
# the same reason (an assessment with any attempts can't be deleted
# out from under its own history; unpublishing it is the correct move
# instead). No separate snapshot of question text/marks/correctness is
# stored -- that would be over-engineering for what this phase actually
# needs (see the report).
# =============================================================================

class AssessmentAttempt(models.Model):
    """
    One student's attempt at one Assessment. `student` cascades with the
    User (matches LessonProgress.user's own precedent in this same app --
    an attempt is per-user learning state, not a financial/audit record
    that must outlive account deletion, unlike finance/orders' PROTECT-on-
    User convention which exists for a different reason).
    """
    class Status(models.TextChoices):
        IN_PROGRESS = "IN_PROGRESS", "In Progress"
        SUBMITTED = "SUBMITTED", "Submitted"
        TIMED_OUT = "TIMED_OUT", "Timed Out"

    assessment = models.ForeignKey(Assessment, related_name='attempts', on_delete=models.PROTECT)
    student = models.ForeignKey(settings.AUTH_USER_MODEL, related_name='assessment_attempts', on_delete=models.CASCADE)

    attempt_number = models.PositiveIntegerField(
        help_text="1-based, deterministic per (student, assessment) -- see AssessmentViewSet.start for how this is assigned race-safely."
    )
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.IN_PROGRESS, db_index=True)

    started_at = models.DateTimeField(auto_now_add=True, help_text="The authoritative clock-start used for time_limit_minutes -- never trust a client-provided start time.")
    submitted_at = models.DateTimeField(null=True, blank=True)

    # Null until the attempt is actually scored (SUBMITTED or TIMED_OUT-
    # with-a-scored-submission never happens under this phase's chosen
    # design -- see the report's "answer saving" section -- so in
    # practice a TIMED_OUT attempt keeps these null). Decimal, never
    # float, for exact scoring arithmetic.
    score = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    percentage = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    passed = models.BooleanField(null=True, blank=True)
    # Phase 4.4: the sum of every question's `marks` AT SUBMISSION TIME --
    # frozen for the exact same historical-integrity reason `score` is
    # frozen. `score`/`percentage` alone are safe forever, but the result
    # screen also needs to display "8 / 10" (score / max marks); computing
    # that denominator fresh from LIVE Question.marks on every read would
    # let a later admin edit to a question's marks silently change what
    # "10" means for an already-submitted attempt, even though `score` and
    # `percentage` themselves stayed correct. Null until scored, same as
    # the three fields above.
    total_marks = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            # Deterministic numbering per (student, assessment) -- the DB-level
            # backstop behind AssessmentViewSet.start's select_for_update() locking.
            models.UniqueConstraint(fields=['student', 'assessment', 'attempt_number'], name='unique_student_assessment_attempt_number'),
            # At most one IN_PROGRESS attempt per (student, assessment) at a
            # time -- a partial unique index (condition=...), enforced by
            # the database itself, not just application code.
            models.UniqueConstraint(
                fields=['student', 'assessment'],
                condition=models.Q(status='IN_PROGRESS'),
                name='unique_active_attempt_per_student_assessment',
            ),
        ]
        ordering = ['-started_at']

    def __str__(self):
        return f"{self.student.username} - {self.assessment.title} - attempt {self.attempt_number} ({self.status})"


class AssessmentAnswer(models.Model):
    """
    One student's answer to one Question within one Attempt. `question` is
    PROTECT (see module docstring above) -- an answer has no meaning
    without its attempt (CASCADE), but the Question it references must
    never be silently deleted out from under recorded answers.

    Selected options are a genuine relational many-to-many (via the
    explicit AssessmentAnswerOption through-model below), never a JSON
    blob -- see that model's own docstring for why an explicit through
    model rather than a plain ManyToManyField.
    """
    attempt = models.ForeignKey(AssessmentAttempt, related_name='answers', on_delete=models.CASCADE)
    question = models.ForeignKey(Question, related_name='assessment_answers', on_delete=models.PROTECT)
    selected_options = models.ManyToManyField(QuestionOption, through='AssessmentAnswerOption', related_name='selected_in_answers')

    # Phase 4.4: frozen at scoring time by assessment_scoring.score_attempt
    # -- NOT re-derived from live QuestionOption.is_correct on read. This
    # is the one thing the Phase 4.2 report flagged as an open question
    # ("no per-question snapshot... worth confirming matches product
    # intent") and Phase 4.4 answers it: reviewing a submitted attempt
    # needs to show "was your answer correct / how many marks did you
    # get" per question, and without freezing it here, a later admin edit
    # to a question's marks or an option's correctness would silently
    # change what the review page shows for an already-graded attempt --
    # even though the attempt's own aggregate score/percentage/passed
    # were already safely frozen. This is the minimum addition that
    # closes that gap: no scoring RULE changes, just persisting a value
    # assessment_scoring.py already computes in its existing loop instead
    # of discarding it. Deliberately NOT snapshotting which OPTIONS were
    # correct at the time (that would mean tracking per-option historical
    # correctness, not just per-answer) -- see the Phase 4.4 CORRECTION
    # report for why that original trade-off turned out to be wrong, and
    # AssessmentAnswerOptionSnapshot below for what replaced it.
    is_correct = models.BooleanField(default=False)
    marks_awarded = models.DecimalField(max_digits=6, decimal_places=2, default=Decimal("0.00"))

    # Phase 4.4 CORRECTION: frozen alongside is_correct/marks_awarded, for
    # the same reason -- the review displays "marks_awarded / marks
    # possible" (e.g. "1/1"), and without also freezing the denominator, a
    # later admin edit to Question.marks would change what that "1" means
    # for an already-graded answer even though marks_awarded itself never
    # moves. This is the per-question twin of AssessmentAttempt.total_marks.
    marks_possible = models.DecimalField(max_digits=6, decimal_places=2, default=Decimal("0.00"))

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['attempt', 'question'], name='unique_attempt_question_answer'),
        ]

    def __str__(self):
        return f"{self.attempt} - {self.question}"


class AssessmentAnswerOption(models.Model):
    """
    Explicit through-model for AssessmentAnswer.selected_options, rather
    than a plain ManyToManyField, for one reason: a plain M2M gives Django
    no way to set on_delete on the QuestionOption side of its implicit
    through table (it's always an unconditional cascade-on-delete). Using
    an explicit through model lets `option` be PROTECT instead, so
    deleting an option a student actually selected is a blocked, deliberate
    action (see the module docstring above) rather than a silent one.

    Records ONLY which options this student picked -- a fact about the
    submission, not about the question. It intentionally has no
    correctness/text snapshot of its own; see AssessmentAnswerOptionSnapshot
    for the (separate, complementary) historical record of what EVERY
    option looked like at submission time.
    """
    answer = models.ForeignKey(AssessmentAnswer, related_name='option_links', on_delete=models.CASCADE)
    option = models.ForeignKey(QuestionOption, related_name='answer_links', on_delete=models.PROTECT)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['answer', 'option'], name='unique_answer_option'),
        ]

    def __str__(self):
        return f"{self.answer} -> {self.option}"


class AssessmentAnswerOptionSnapshot(models.Model):
    """
    Phase 4.4 CORRECTION. The historical-integrity gap this closes: the
    original Phase 4.4 review derived "which option was correct" from
    LIVE QuestionOption.is_correct, so an admin flipping an option's
    correctness (or editing its text) after a student was graded would
    silently change what that student's review page shows -- even though
    the frozen aggregate (score/percentage/passed/total_marks) and the
    frozen per-answer fields (is_correct/marks_awarded/marks_possible)
    never moved. That's a genuine contradiction: "you got this right"
    (frozen, still true) next to "the correct answer was something else"
    (live, now different).

    One row per (answer, option) for EVERY option belonging to that
    question -- not just the ones the student selected (that's what
    AssessmentAnswerOption is for). `option_text`/`was_correct`/`order`
    are copied from the live QuestionOption at the exact moment
    assessment_scoring.score_attempt runs, and never touched again.
    `option` itself stays a real FK (PROTECT, same reasoning as
    AssessmentAnswerOption.option) purely for identity (matching a
    snapshot row back to the option it describes, e.g. so the frontend
    can highlight the one the student picked) -- every DISPLAYED fact
    about the option comes from this row's own frozen columns, never
    from `option.option_text`/`option.is_correct` directly.
    """
    answer = models.ForeignKey(AssessmentAnswer, related_name='option_snapshots', on_delete=models.CASCADE)
    option = models.ForeignKey(QuestionOption, related_name='answer_option_snapshots', on_delete=models.PROTECT)
    option_text = models.TextField()
    was_correct = models.BooleanField()
    order = models.PositiveIntegerField()

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['answer', 'option'], name='unique_answer_option_snapshot'),
        ]
        ordering = ['order']

    def __str__(self):
        return f"{self.answer} snapshot: {self.option_text}"


# =============================================================================
# Phase 4.6: Course Completion Certificates.
#
# Sits ON TOP of Phase 4.5 -- this model has NO completion logic of its
# own. Eligibility is decided once, at generation time, by asking
# CourseSerializer (the exact same authoritative source of truth the
# learning page reads) -- see courses/services/certificates.py. Nothing
# here ever recomputes or re-derives "is this course complete."
# =============================================================================

class Certificate(models.Model):
    """
    One issued certificate for one (student, course) pair. `course` is
    PROTECT for the same historical-record reason `AssessmentAttempt.
    assessment` is PROTECT (and the same reason this codebase already
    uses PROTECT for Purchase/LedgerEntry/Refund -> Course/User/
    SubscriptionPlan elsewhere): a course that has ever had a certificate
    issued against it can't be deleted out from under that certificate's
    history. `student` is CASCADE, matching AssessmentAttempt.student's
    own precedent -- a certificate is this user's own record, not a
    financial document that must outlive account deletion.

    learner_name_snapshot/course_title_snapshot are frozen at issuance,
    copied once and never re-read from the live User/Course rows -- a
    later admin renaming the course, or the student changing their
    display name, must not silently rewrite an already-issued
    certificate's content. No assessment-derived data (scores, marks,
    pass percentage) is stored or displayed here at all -- Phase 4.4's
    historical snapshot machinery is for reviewing an attempt, not for
    certificates, and Section 6 of the Phase 4.6 brief explicitly
    prohibits inventing grades/scores/percentages on a certificate.

    verification_id follows the EXACT existing precedent of Order.
    order_number/Invoice.invoice_number (uuid4-based, generated once in
    save(), backed by a DB unique constraint -- no coordination needed
    between concurrent requests for "the next number").
    """
    student = models.ForeignKey(settings.AUTH_USER_MODEL, related_name='certificates', on_delete=models.CASCADE)
    course = models.ForeignKey(Course, related_name='certificates', on_delete=models.PROTECT)

    verification_id = models.CharField(max_length=32, unique=True, editable=False)
    learner_name_snapshot = models.CharField(max_length=255)
    course_title_snapshot = models.CharField(max_length=255)

    issued_at = models.DateTimeField(auto_now_add=True)

    # Admin on/off switch. An inactive certificate stays on record (same
    # verification_id, same snapshots; re-activating restores it exactly),
    # but is withheld everywhere else: hidden from the student's list,
    # refused by the by-course endpoint, and reported as not valid by
    # public verification. Changed only through AdminCertificateStatusView,
    # which also writes an AdminAuditLog entry.
    is_active = models.BooleanField(default=True, db_index=True)
    status_changed_at = models.DateTimeField(null=True, blank=True)
    status_changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )

    class Meta:
        constraints = [
            # The DB-level backstop behind get_or_create_certificate's
            # try/except IntegrityError idempotency handling (mirrors
            # NotificationService.create_notification's own
            # idempotency_key precedent) -- one certificate per student
            # per course, full stop; no reissue mechanism in this phase.
            models.UniqueConstraint(fields=['student', 'course'], name='unique_certificate_per_student_course'),
        ]
        ordering = ['-issued_at']

    def save(self, *args, **kwargs):
        # Mirrors Order.save()/Invoice.save()'s exact existing precedent.
        # Only ever generated once: a re-save of an existing certificate
        # never touches an already-set verification_id, matching
        # "immutable after issuance."
        if not self.verification_id:
            self.verification_id = f"CERT-{uuid.uuid4().hex[:12].upper()}"
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.verification_id} - {self.learner_name_snapshot} - {self.course_title_snapshot}"


class CertificateTemplate(models.Model):
    """
    Dynamic certificate design/template for Natya LMS.
    course=None means global academy template; can also be course-specific.
    """
    course = models.OneToOneField('Course', related_name='certificate_template', null=True, blank=True, on_delete=models.CASCADE)
    title = models.CharField(max_length=255, default="Certificate of Completion")
    institute_name = models.CharField(max_length=255, default="Natya Arts Academy")
    institute_tagline = models.CharField(max_length=255, default="Center for Excellence in Classical Indian Arts & Bharatanatyam", blank=True)
    presentation_line = models.CharField(max_length=255, default="This is proudly presented to")
    description_text = models.TextField(default="has successfully completed the comprehensive training, modules, and practical demonstration for")
    theme = models.CharField(max_length=50, default="temple_gold")
    border_style = models.CharField(max_length=50, default="ornate_gold")
    signatory1_name = models.CharField(max_length=255, default="Guru Smt. Priyadarshini Govind", blank=True)
    signatory1_title = models.CharField(max_length=255, default="Artistic Director & Chief Mentor", blank=True)
    signatory1_signature = models.TextField(blank=True, default="")
    signatory1_font = models.CharField(max_length=50, default="Great Vibes", blank=True)
    signatory2_name = models.CharField(max_length=255, default="Dr. K. S. Subramanian", blank=True)
    signatory2_title = models.CharField(max_length=255, default="Dean of Academy & External Examiner", blank=True)
    signatory2_signature = models.TextField(blank=True, default="")
    signatory2_font = models.CharField(max_length=50, default="Alex Brush", blank=True)
    logo_url = models.TextField(blank=True, default="")
    logo_size = models.CharField(max_length=10, default="md", blank=True)
    secondary_logo_url = models.TextField(blank=True, default="")
    secondary_logo_size = models.CharField(max_length=10, default="sm", blank=True)
    watermark_url = models.TextField(blank=True, default="")
    watermark_opacity = models.FloatField(default=0.04, blank=True)
    seal_type = models.CharField(max_length=50, default="gold_medallion", blank=True)
    seal_url = models.TextField(blank=True, default="")
    seal_text = models.CharField(max_length=150, default="NATYA ARTS • VERIFIED CREDENTIAL • EXCELLENCE", blank=True)
    name_font_style = models.CharField(max_length=50, default="great_vibes", blank=True)
    title_font_size = models.CharField(max_length=10, default="lg", blank=True)
    custom_gold_color = models.CharField(max_length=30, blank=True, default="")
    show_qr = models.BooleanField(default=True)
    show_verification_id = models.BooleanField(default=True)
    show_issue_date = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"Certificate Template ({self.course.title if self.course else 'Global Default'})"


class CertificateSettings(models.Model):
    """
    One row (pk=1): whether certificates are issued. While issuing is off, no
    student receives a new certificate or a "certificate earned" notification --
    not when finishing a course, passing an exam, or opening the certificate page.
    Certificates issued earlier stay as they are. No row means off.
    """
    issuing_enabled = models.BooleanField(default=False)
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name='+',
    )

    class Meta:
        verbose_name_plural = "Certificate settings"

    @classmethod
    def issuing_on(cls):
        return cls.objects.filter(pk=1, issuing_enabled=True).exists()

    def __str__(self):
        return f"Certificate issuing {'on' if self.issuing_enabled else 'off'}"



# =============================================================================
# Phase 4.7: Assignments & Grading.
#
# Deliberately NOT wired into courses/services/completion.py -- per
# explicit product decision, assignments do not count toward Phase 4.5
# module/course completion in this phase. Lessons + published
# assessments remain the sole authoritative completion inputs; this
# module contains zero calls into or changes to completion.py.
# =============================================================================

class Assignment(models.Model):
    """
    A module-scoped, teacher-graded piece of work -- structurally the
    sibling of Assessment (same module/order/is_published shape), not
    nested inside it. CASCADE from Module for the same reason Assessment
    does: an assignment has no meaning independent of the module it was
    written for.
    """
    module = models.ForeignKey(Module, related_name='assignments', on_delete=models.CASCADE)
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True, help_text="Instructions shown to the student before they submit.")
    max_marks = models.DecimalField(
        max_digits=6, decimal_places=2, default=Decimal("100.00"),
        validators=[MinValueValidator(Decimal("0.01"))],
        help_text="Maximum marks a graded submission can be awarded. Decimal, not float, matching Question.marks.",
    )
    order = models.PositiveIntegerField(default=0)
    is_published = models.BooleanField(default=False, db_index=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['module', 'order'], name='unique_module_assignment_order'),
        ]
        ordering = ['order']

    def __str__(self):
        return f"{self.module.course.title} - {self.module.title} - {self.title}"


class AssignmentSubmission(models.Model):
    """
    One submission ATTEMPT for one (student, assignment) pair -- mirrors
    AssessmentAttempt's own "each attempt is its own immutable row,
    attempt_number is 1-based and deterministic" design exactly, for the
    same reason: grading history must survive a resubmission, not be
    overwritten by it. `assignment` is PROTECT (same historical-record
    reasoning as AssessmentAttempt.assessment); `student` is CASCADE
    (same per-user-learning-state reasoning as AssessmentAttempt.student).
    `graded_by` is SET_NULL -- matches Attendance.marked_by's exact
    precedent: the grading teacher's own account lifecycle must never
    delete the historical grade record itself.

    Resubmission rule (enforced in courses/services/assignments.py, not
    here): a new row may only be created when there is no existing row
    for this (student, assignment) at all, OR the most recent row's
    status is RETURNED_FOR_REVISION. The partial unique constraint below
    is the DB-level backstop -- at most one PENDING (SUBMITTED) row per
    (student, assignment) at a time, so two concurrent submit requests
    can never both create one.
    """
    class Status(models.TextChoices):
        SUBMITTED = "SUBMITTED", "Submitted"
        GRADED = "GRADED", "Graded"
        RETURNED_FOR_REVISION = "RETURNED_FOR_REVISION", "Returned for Revision"

    assignment = models.ForeignKey(Assignment, related_name='submissions', on_delete=models.PROTECT)
    student = models.ForeignKey(settings.AUTH_USER_MODEL, related_name='assignment_submissions', on_delete=models.CASCADE)

    attempt_number = models.PositiveIntegerField(
        help_text="1-based, deterministic per (student, assignment) -- see AssignmentSubmissionViewSet.submit for race-safe assignment."
    )
    status = models.CharField(max_length=25, choices=Status.choices, default=Status.SUBMITTED, db_index=True)

    content = models.TextField(blank=True, help_text="Optional text submission.")
    submitted_file = models.FileField(
        upload_to='assignments/submissions/', blank=True, null=True,
        validators=[FileExtensionValidator(allowed_extensions=ALLOWED_SUBMISSION_FILE_EXTENSIONS), validate_submission_file_size],
        help_text="Optional file submission.",
    )

    marks_awarded = models.DecimalField(
        max_digits=6, decimal_places=2, null=True, blank=True,
        validators=[MinValueValidator(Decimal("0.00"))],
        help_text="Null until graded. Must not exceed the assignment's max_marks -- enforced in the grading service, not here (a plain field validator can't see the related Assignment's own max_marks).",
    )
    feedback = models.TextField(blank=True)
    graded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='graded_assignment_submissions',
    )
    graded_at = models.DateTimeField(null=True, blank=True)

    submitted_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['student', 'assignment', 'attempt_number'], name='unique_student_assignment_attempt_number'),
            models.UniqueConstraint(
                fields=['student', 'assignment'],
                condition=models.Q(status='SUBMITTED'),
                name='unique_pending_submission_per_student_assignment',
            ),
        ]
        ordering = ['-submitted_at']

    def __str__(self):
        return f"{self.student.username} - {self.assignment.title} - attempt {self.attempt_number} ({self.status})"


class VideoProtectionSetting(models.Model):
    """
    Global configuration controlling recorded video playback security and deterrence.
    Implements a singleton pattern: only one active settings record exists (pk=1).
    """
    watermark_enabled = models.BooleanField(
        default=True,
        help_text="Display dynamic student watermark over recorded videos."
    )
    download_enabled = models.BooleanField(
        default=False,
        help_text="If False, disable browser download controls, right-click, and direct download links."
    )
    screen_capture_protection_enabled = models.BooleanField(
        default=True,
        help_text="Enable screen recording deterrence (FLAG_SECURE on Android, blur on iOS/web screen share)."
    )
    moving_watermark_enabled = models.BooleanField(
        default=True,
        help_text="Periodically change watermark coordinates to deter cropping/masking."
    )
    watermark_position_interval = models.PositiveIntegerField(
        default=15,
        validators=[MinValueValidator(5), MaxValueValidator(300)],
        help_text="Interval in seconds between watermark position changes (5-300 seconds)."
    )
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='video_protection_settings_updates',
        help_text="Staff user who last modified the video protection settings."
    )

    class Meta:
        verbose_name = "Video Protection Setting"
        verbose_name_plural = "Video Protection Settings"

    def __str__(self):
        return f"Video Protection Settings (Watermark: {self.watermark_enabled}, Screen Capture Deterrence: {self.screen_capture_protection_enabled})"

    def clean(self):
        if self.watermark_position_interval is not None:
            if self.watermark_position_interval < 5 or self.watermark_position_interval > 300:
                raise ValidationError({
                    'watermark_position_interval': "Interval must be between 5 and 300 seconds."
                })

    def save(self, *args, **kwargs):
        self.full_clean()
        if not self.pk and VideoProtectionSetting.objects.exists():
            self.pk = VideoProtectionSetting.objects.first().pk
        elif not self.pk:
            self.pk = 1
        super().save(*args, **kwargs)

    @classmethod
    def get_settings(cls):
        """
        Retrieve the singleton settings instance, creating it with defaults if absent.
        """
        settings_obj, _ = cls.objects.get_or_create(
            pk=1,
            defaults={
                'watermark_enabled': True,
                'download_enabled': False,
                'screen_capture_protection_enabled': True,
                'moving_watermark_enabled': True,
                'watermark_position_interval': 15,
            }
        )
        return settings_obj


class LiveClassReport(models.Model):
    """
    Teacher's post-class summary, student engagement observations, and practice instructions.
    - Initially submitted by teacher: visible only to batch assigned mentor and admin.
    - Mentors review and can toggle `is_visible_to_students` to publish the summary to batch students.
    """
    class EngagementLevel(models.TextChoices):
        EXCELLENT = "EXCELLENT", "Excellent - Highly Active & Responsive"
        GOOD = "GOOD", "Good - Attentive & Participative"
        AVERAGE = "AVERAGE", "Average - Moderate Participation"
        NEEDS_IMPROVEMENT = "NEEDS_IMPROVEMENT", "Needs Improvement - Low Focus / Practice Required"

    live_class = models.OneToOneField(
        LiveClass,
        on_delete=models.CASCADE,
        related_name="report",
        db_index=True
    )
    teacher = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="submitted_class_reports"
    )
    topics_covered = models.TextField(
        help_text="Summary of topics, techniques, or choreography taught in this live session."
    )
    student_engagement = models.CharField(
        max_length=30,
        choices=EngagementLevel.choices,
        default=EngagementLevel.GOOD,
        help_text="Overall assessment of student engagement during session."
    )
    engagement_notes = models.TextField(
        blank=True,
        help_text="Detailed observations on student attention, questions, participation, and interactions."
    )
    homework_instructions = models.TextField(
        blank=True,
        help_text="Practice exercises, instructions, or assignments for students before the next class."
    )
    areas_of_improvement = models.TextField(
        blank=True,
        help_text="Key areas, postures, rhythm, mudras, or techniques students need to refine."
    )
    mentor_feedback = models.TextField(
        blank=True,
        help_text="Review remarks or feedback added by the batch mentor."
    )
    is_visible_to_students = models.BooleanField(
        default=False,
        db_index=True,
        help_text="Whether this report has been released by the mentor for batch students to view."
    )
    visible_to_students_toggled_at = models.DateTimeField(null=True, blank=True)
    visible_to_students_toggled_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="shared_class_reports"
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Live Class Report"
        verbose_name_plural = "Live Class Reports"

    def __str__(self):
        return f"Report for {self.live_class.title} (Shared: {self.is_visible_to_students})"




class ClassCloseout(models.Model):
    """
    The teacher closing a class after it ends: attendance confirmed and a class
    report written (both required), or "the class did not happen" with a reason.
    Admin can excuse a class instead. Required only for classes that start on
    or after settings.CLASS_CLOSEOUT_REQUIRED_FROM.
    """
    live_class = models.OneToOneField(LiveClass, on_delete=models.CASCADE, related_name='closeout')
    teacher = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='class_closeouts',
        help_text="Who closed the class.",
    )
    closed_at = models.DateTimeField(null=True, blank=True, db_index=True)
    was_late = models.BooleanField(default=False, help_text="Closed after the deadline.")
    attendance_changes = models.PositiveIntegerField(
        default=0, help_text="Students whose attendance the teacher changed from what Zoom recorded.",
    )
    not_held = models.BooleanField(default=False)
    not_held_reason = models.TextField(blank=True)
    makeup_class = models.ForeignKey(
        LiveClass, on_delete=models.SET_NULL, null=True, blank=True, related_name='makeup_for',
        help_text="Class scheduled to make up for one that did not happen.",
    )
    excused_at = models.DateTimeField(null=True, blank=True)
    excused_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name='+',
    )
    excuse_reason = models.TextField(blank=True)
    reminded_at = models.DateTimeField(null=True, blank=True)
    overdue_reminded_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Class close-out"

    @property
    def is_done(self):
        return bool(self.closed_at or self.excused_at)

    def __str__(self):
        return f"Close-out for class {self.live_class_id} ({'done' if self.is_done else 'open'})"


class LiveClassRecording(models.Model):
    """
    Represents a specific Zoom Cloud recording session for a LiveClass.
    Supports multiple recording sessions if a meeting is restarted, split, or re-conducted.
    """
    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending"
        PROCESSING = "PROCESSING", "Processing in Zoom"
        TRANSFERRING = "TRANSFERRING", "Transferring to S3"
        COMPLETED = "COMPLETED", "Completed & Verified"
        PARTIAL = "PARTIAL", "Partially Transferred"
        FAILED = "FAILED", "Failed"

    live_class = models.ForeignKey(
        LiveClass,
        on_delete=models.CASCADE,
        related_name="recording_sessions",
        db_index=True
    )
    zoom_uuid = models.CharField(
        max_length=128,
        db_index=True,
        help_text="Zoom meeting instance UUID for this recording session."
    )
    zoom_meeting_id = models.CharField(
        max_length=64,
        blank=True,
        default='',
        db_index=True,
        help_text="Zoom numeric meeting ID."
    )
    session_index = models.PositiveIntegerField(
        default=1,
        help_text="Sequential index of recording session for this class (1, 2, ...)."
    )
    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.PENDING,
        db_index=True
    )
    start_time = models.DateTimeField(null=True, blank=True, help_text="Session recording start time from Zoom.")
    end_time = models.DateTimeField(null=True, blank=True, help_text="Session recording end time from Zoom.")
    duration_seconds = models.PositiveIntegerField(default=0)
    total_size_bytes = models.BigIntegerField(default=0)
    file_count = models.PositiveIntegerField(default=0)
    error_message = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["live_class", "session_index", "created_at"]
        unique_together = [("live_class", "zoom_uuid")]
        verbose_name = "Live Class Recording Session"
        verbose_name_plural = "Live Class Recording Sessions"

    def __str__(self):
        return f"{self.live_class.title} - Session {self.session_index} ({self.status})"


class LiveClassRecordingFile(models.Model):
    """
    Represents an individual recording file produced by Zoom (MP4 video, M4A audio,
    VTT transcript, chat TXT) and transferred to AWS S3.
    """
    class FileType(models.TextChoices):
        MP4 = "MP4", "MP4 Video"
        M4A = "M4A", "M4A Audio"
        TXT = "TXT", "Chat Log (TXT)"
        VTT = "VTT", "Transcript (VTT)"
        JSON = "JSON", "Metadata (JSON)"
        OTHER = "OTHER", "Other"

    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending"
        TRANSFERRING = "TRANSFERRING", "Transferring"
        VERIFIED = "VERIFIED", "Verified in S3"
        FAILED = "FAILED", "Failed"

    recording = models.ForeignKey(
        LiveClassRecording,
        on_delete=models.CASCADE,
        related_name="files",
        db_index=True
    )
    live_class = models.ForeignKey(
        LiveClass,
        on_delete=models.CASCADE,
        related_name="recording_files",
        db_index=True
    )
    zoom_file_id = models.CharField(
        max_length=128,
        unique=True,
        db_index=True,
        help_text="Zoom's globally unique recording file GUID."
    )
    file_type = models.CharField(
        max_length=10,
        choices=FileType.choices,
        default=FileType.MP4,
        db_index=True
    )
    recording_type = models.CharField(
        max_length=64,
        blank=True,
        default='',
        help_text="Zoom recording type e.g. shared_screen_with_speaker_view, audio_only, timeline."
    )
    file_extension = models.CharField(max_length=10, blank=True, default='')
    file_size_bytes = models.BigIntegerField(default=0, help_text="File size in bytes reported by Zoom.")
    s3_bucket = models.CharField(max_length=255, blank=True, default='')
    s3_key = models.CharField(max_length=1024, blank=True, default='', db_index=True)
    is_verified = models.BooleanField(
        default=False,
        db_index=True,
        help_text="True if S3 head_object confirms presence and matching ContentLength."
    )
    verification_method = models.CharField(max_length=50, default='HEAD_OBJECT_SIZE')
    verified_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.PENDING,
        db_index=True
    )
    error_message = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["live_class", "recording", "file_type", "created_at"]
        verbose_name = "Live Class Recording File"
        verbose_name_plural = "Live Class Recording Files"

    def __str__(self):
        return f"{self.live_class.title} - {self.file_type} ({self.zoom_file_id[:8]}) [{self.status}]"

    def get_presigned_url(self, expires_in=3600):
        if not self.s3_bucket or not self.s3_key or not self.is_verified:
            return None
        import boto3
        s3 = boto3.client('s3')
        return s3.generate_presigned_url(
            'get_object',
            Params={'Bucket': self.s3_bucket, 'Key': self.s3_key},
            ExpiresIn=expires_in
        )


class ZoomWebhookEvent(models.Model):
    """
    Tracks inbound Zoom webhook deliveries for idempotency, replay protection,
    and auditability. Follows the established orders.WebhookEvent architectural pattern.
    """
    class Status(models.TextChoices):
        RECEIVED = "RECEIVED", "Received"
        PROCESSING = "PROCESSING", "Processing"
        PROCESSED = "PROCESSED", "Processed"
        FAILED = "FAILED", "Failed"
        IGNORED = "IGNORED", "Ignored"

    event_id = models.CharField(
        max_length=255,
        unique=True,
        db_index=True,
        help_text="Unique event deduplication key (e.g. zoom:recording.completed:uuid:event_ts)"
    )
    event_type = models.CharField(max_length=100, db_index=True)
    payload = models.JSONField(help_text="Full raw JSON payload from Zoom")
    live_class = models.ForeignKey(
        LiveClass,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="zoom_webhook_events"
    )
    status = models.CharField(
        max_length=20,
        choices=Status.choices,
        default=Status.RECEIVED,
        db_index=True
    )
    error_message = models.TextField(blank=True, default='')
    meeting_uuid = models.CharField(max_length=128, blank=True, db_index=True)
    participant_uuid = models.CharField(max_length=128, blank=True, db_index=True)
    event_ts = models.BigIntegerField(null=True, blank=True)
    retry_count = models.PositiveIntegerField(default=0)
    received_at = models.DateTimeField(auto_now_add=True)
    processed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-received_at"]
        verbose_name = "Zoom Webhook Event"
        verbose_name_plural = "Zoom Webhook Events"

    def __str__(self):
        return f"{self.event_type} ({self.event_id}) - {self.status}"


class LiveClassDurableOperation(models.Model):
    """
    Durable operation ledger for distributed sagas and stateful Zoom lifecycle operations.
    Guarantees at-least-once execution with idempotency, fencing leases, and state tracking.
    """
    class OperationType(models.TextChoices):
        ZOOM_PROVISION = "ZOOM_PROVISION", "Zoom Provisioning"
        ZOOM_CANCEL = "ZOOM_CANCEL", "Zoom Cancellation"
        ZOOM_RESCHEDULE = "ZOOM_RESCHEDULE", "Zoom Reschedule"
        ZOOM_RECOVERY = "ZOOM_RECOVERY", "Zoom Recovery"

    class Status(models.TextChoices):
        IN_PROGRESS = "IN_PROGRESS", "In Progress"
        COMPLETED = "COMPLETED", "Completed"
        FAILED = "FAILED", "Failed"
        OUTCOME_UNKNOWN = "OUTCOME_UNKNOWN", "Outcome Unknown"
        COMPENSATION_REQUIRED = "COMPENSATION_REQUIRED", "Compensation Required"
        COMPENSATING = "COMPENSATING", "Compensating"
        COMPENSATED = "COMPENSATED", "Compensated"
        MANUAL_REVIEW_REQUIRED = "MANUAL_REVIEW_REQUIRED", "Manual Review Required"

    idempotency_key = models.CharField(max_length=128, unique=True, db_index=True)
    operation_type = models.CharField(
        max_length=32,
        choices=OperationType.choices,
        default=OperationType.ZOOM_PROVISION,
        db_index=True
    )
    status = models.CharField(
        max_length=32,
        choices=Status.choices,
        default=Status.IN_PROGRESS,
        db_index=True
    )
    live_class = models.ForeignKey(
        LiveClass,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="durable_operations",
        db_index=True
    )
    payload = models.JSONField(default=dict, blank=True)
    payload_hash = models.CharField(max_length=64, blank=True, default='')
    response_payload = models.JSONField(default=dict, blank=True)
    error_message = models.TextField(blank=True, default='')
    lease_worker = models.UUIDField(null=True, blank=True, db_index=True)
    lease_expires_at = models.DateTimeField(null=True, blank=True, db_index=True)
    version = models.PositiveIntegerField(default=1)
    # Phase B.5 repair (B3): the moment this operation entered quarantine. The
    # mandatory quarantine grace period is measured from here -- never from
    # created_at -- and it is stamped automatically by save() on any transition
    # into a QUARANTINE_STATUSES status, so no caller can forget or backdate it.
    quarantined_at = models.DateTimeField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    # Statuses in which a remote Zoom meeting may exist that the database does
    # not own; the host reservation stays held until verified resolution.
    QUARANTINE_STATUSES = ("OUTCOME_UNKNOWN", "COMPENSATION_REQUIRED")

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Live Class Durable Operation"
        verbose_name_plural = "Live Class Durable Operations"

    def save(self, *args, **kwargs):
        if self.status in self.QUARANTINE_STATUSES and self.quarantined_at is None:
            self.quarantined_at = timezone.now()
            update_fields = kwargs.get('update_fields')
            if update_fields is not None and 'quarantined_at' not in update_fields:
                kwargs['update_fields'] = list(update_fields) + ['quarantined_at']
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.operation_type} ({self.idempotency_key[:16]}) - {self.status}"


class HistoricalZoomConflict(models.Model):
    """
    Immutable audit log for historical meeting ID collisions, length overflows,
    and malformed meeting identifiers discovered during migration or operation.
    Soft-links to LiveClass to guarantee audit evidence survives class deletions.
    """
    live_class = models.ForeignKey(
        LiveClass,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="zoom_conflicts",
        db_index=True,
        help_text="Soft pointer to LiveClass; preserved as null if LiveClass is removed."
    )
    historical_live_class_id = models.BigIntegerField(
        db_index=True,
        help_text="Immutable snapshot of the LiveClass primary key at conflict recording time."
    )
    live_class_snapshot = models.JSONField(
        default=dict,
        blank=True,
        help_text="Immutable snapshot of class title, scheduled_start, status, and instructor at conflict time."
    )
    zoom_meeting_id_raw = models.TextField(
        help_text="Unbounded text preserving the exact raw meeting ID string without truncation."
    )
    conflict_type = models.CharField(
        max_length=64,
        db_index=True,
        help_text="Category of conflict: DUPLICATE_COLLISION, MALFORMED_ID, LENGTH_OVERFLOW, etc."
    )
    details = models.JSONField(default=dict, blank=True)
    resolved = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Historical Zoom Conflict"
        verbose_name_plural = "Historical Zoom Conflicts"

    def __str__(self):
        return f"Conflict {self.conflict_type} on LC {self.historical_live_class_id} (raw: {self.zoom_meeting_id_raw[:20]})"


class ZoomHostAccount(models.Model):
    """
    Managed Zoom host account in the dedicated pool for live class routing.
    Tracks host capacity, concurrency constraints, and operational health.
    """
    class Status(models.TextChoices):
        ACTIVE = "ACTIVE", "Active"
        DRAINING = "DRAINING", "Draining"
        INACTIVE = "INACTIVE", "Inactive"
        SUSPENDED = "SUSPENDED", "Suspended"

    class AccountType(models.TextChoices):
        DEDICATED = "DEDICATED", "Dedicated"
        SHARED_POOL = "SHARED_POOL", "Shared Pool"
        UNCLASSIFIED = "UNCLASSIFIED", "Unclassified"

    zoom_user_id = models.CharField(max_length=64, unique=True, db_index=True)
    email = models.EmailField(unique=True, db_index=True)
    display_name = models.CharField(max_length=255, blank=True, default='')
    status = models.CharField(
        max_length=32,
        choices=Status.choices,
        default=Status.ACTIVE,
        db_index=True
    )
    max_concurrency = models.PositiveIntegerField(default=1)
    account_type = models.CharField(
        max_length=32,
        choices=AccountType.choices,
        default=AccountType.SHARED_POOL,
        db_index=True
    )
    assigned_instructor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_zoom_hosts",
        db_index=True
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["id"]
        verbose_name = "Zoom Host Account"
        verbose_name_plural = "Zoom Host Accounts"

    def __str__(self):
        return f"{self.display_name or self.email} ({self.zoom_user_id}) [{self.status}]"


class HostReservation(models.Model):
    """
    Deterministic host allocation slot binding a LiveClass to a ZoomHostAccount.
    Protects host concurrency and guarantees zero-teardown during provisioning.
    """
    class Status(models.TextChoices):
        PROVISIONAL = "PROVISIONAL", "Provisional"
        ACTIVE = "ACTIVE", "Active"
        DRAINING = "DRAINING", "Draining"
        MANUAL_REVIEW = "MANUAL_REVIEW", "Manual Review"
        RELEASED = "RELEASED", "Released"
        COMPLETED = "COMPLETED", "Completed"
        CANCELLED = "CANCELLED", "Cancelled"

    live_class = models.ForeignKey(
        LiveClass,
        on_delete=models.CASCADE,
        related_name="host_reservations",
        db_index=True
    )
    host_account = models.ForeignKey(
        ZoomHostAccount,
        on_delete=models.PROTECT,
        related_name="reservations",
        db_index=True
    )
    scheduled_start = models.DateTimeField(db_index=True)
    scheduled_end = models.DateTimeField(db_index=True)
    generation = models.PositiveIntegerField(default=1)
    status = models.CharField(
        max_length=32,
        choices=Status.choices,
        default=Status.PROVISIONAL,
        db_index=True
    )
    durable_operation = models.ForeignKey(
        LiveClassDurableOperation,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="host_reservations"
    )
    release_reason = models.TextField(blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Host Reservation"
        verbose_name_plural = "Host Reservations"
        constraints = [
            models.UniqueConstraint(
                fields=["live_class", "host_account", "scheduled_start", "scheduled_end", "generation"],
                name="uq_host_res_composite_key"
            ),
            models.UniqueConstraint(
                fields=["live_class"],
                condition=models.Q(status="ACTIVE"),
                name="uq_host_res_single_active_per_class"
            ),
        ]

    def __str__(self):
        return f"Res {self.id}: LC {self.live_class_id} -> Host {self.host_account_id} [{self.status}] (gen {self.generation})"


class ZoomMeetingRecord(models.Model):
    """
    Central global meeting ownership registry and lifecycle state machine.
    Enforces partial unique LiveClass active meeting assignment, flexible meeting ID formats,
    composite reservation relationship, and compensation fencing across workers.
    """
    class State(models.TextChoices):
        RESERVED = "RESERVED", "Reserved"
        ASSIGNED = "ASSIGNED", "Assigned"
        RELEASED = "RELEASED", "Released"
        REASSIGNED = "REASSIGNED", "Reassigned"
        COMPENSATING = "COMPENSATING", "Compensating"
        COMPENSATED = "COMPENSATED", "Compensated"
        POISONED = "POISONED", "Poisoned"
        ADOPTED_PENDING_COMMIT = "ADOPTED_PENDING_COMMIT", "Adopted Pending Commit"
        COMMITTED_PENDING_TEARDOWN = "COMMITTED_PENDING_TEARDOWN", "Committed Pending Teardown"

    zoom_meeting_id = models.CharField(max_length=128, db_index=True)
    topic = models.CharField(max_length=255, blank=True, default='')
    state = models.CharField(
        max_length=32,
        choices=State.choices,
        default=State.RESERVED,
        db_index=True
    )
    live_class = models.ForeignKey(
        LiveClass,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="zoom_meeting_records"
    )
    host_account = models.ForeignKey(
        ZoomHostAccount,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="zoom_records"
    )
    scheduled_start = models.DateTimeField(null=True, blank=True, db_index=True)
    scheduled_end = models.DateTimeField(null=True, blank=True, db_index=True)
    is_current = models.BooleanField(default=True, db_index=True)
    generation = models.PositiveIntegerField(default=1)
    historical_live_class_id = models.BigIntegerField(null=True, blank=True, db_index=True)
    durable_operation = models.ForeignKey(
        LiveClassDurableOperation,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="zoom_records"
    )
    owner_token = models.UUIDField(default=uuid.uuid4, db_index=True)
    lease_worker = models.UUIDField(null=True, blank=True, db_index=True)
    lease_expires_at = models.DateTimeField(null=True, blank=True, db_index=True)
    retry_count = models.PositiveSmallIntegerField(default=0)
    quarantine_reason = models.TextField(blank=True, default='')
    version = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Zoom Meeting Record"
        verbose_name_plural = "Zoom Meeting Records"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(models.Q(state="ASSIGNED", _negated=True) | models.Q(live_class__isnull=False)),
                name="check_zmr_assigned_has_live_class"
            ),
            models.CheckConstraint(
                condition=models.Q(models.Q(state="COMPENSATING", _negated=True) | models.Q(live_class__isnull=True)),
                name="check_zmr_compensating_no_live_class"
            ),
            models.CheckConstraint(
                condition=models.Q(models.Q(state="COMPENSATED", _negated=True) | models.Q(live_class__isnull=True)),
                name="check_zmr_compensated_no_live_class"
            ),
            models.CheckConstraint(
                condition=models.Q(state="POISONED") |
                          models.Q(zoom_meeting_id__regex=r"^\d{8,15}$") |
                          models.Q(zoom_meeting_id__regex=r"^[a-zA-Z0-9+/=_-]{16,128}$"),
                name="check_zmr_meeting_id_format"
            ),
            models.UniqueConstraint(
                fields=["live_class"],
                condition=models.Q(is_current=True),
                name="idx_zmr_active_live_class"
            ),
            models.UniqueConstraint(
                fields=["zoom_meeting_id"],
                condition=models.Q(is_current=True),
                name="idx_zmr_active_meeting_id"
            ),
        ]

    def __str__(self):
        lc_id = self.live_class_id or self.historical_live_class_id or "None"
        curr = "CURRENT" if self.is_current else "HISTORICAL"
        return f"{self.zoom_meeting_id} [{self.state}|{curr}] -> LC {lc_id}"


class ZoomAdminAuditLog(models.Model):
    """
    Immutable audit trail for manual review releases and administrative overrides.
    Records administrative identity, verified MFA status, Zoom verification evidence,
    and before/after system state.
    """
    class ResolutionType(models.TextChoices):
        CONFIRMED_NEVER_CREATED = "CONFIRMED_NEVER_CREATED", "Confirmed Never Created"
        CONFIRMED_TERMINATED_EXTERNALLY = "CONFIRMED_TERMINATED_EXTERNALLY", "Confirmed Terminated Externally"

    admin_user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="zoom_admin_actions"
    )
    action = models.CharField(max_length=64, default="MANUAL_RELEASE")
    target_live_class = models.ForeignKey(LiveClass, on_delete=models.SET_NULL, null=True, blank=True)
    target_dop = models.ForeignKey(LiveClassDurableOperation, on_delete=models.SET_NULL, null=True, blank=True)
    target_meeting_id = models.CharField(max_length=128, blank=True, default='')
    target_host = models.ForeignKey(ZoomHostAccount, on_delete=models.SET_NULL, null=True, blank=True)
    resolution_type = models.CharField(max_length=64, choices=ResolutionType.choices)
    reason = models.TextField()
    evidence = models.JSONField(default=dict, blank=True)
    before_state = models.JSONField(default=dict, blank=True)
    after_state = models.JSONField(default=dict, blank=True)
    ip_address = models.GenericIPAddressField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Zoom Admin Audit Log"
        verbose_name_plural = "Zoom Admin Audit Logs"

    def __str__(self):
        return f"AdminAction {self.action} by User {self.admin_user_id} on {self.created_at}"


class ZoomLifecycleOutbox(models.Model):
    """
    Transactional outbox for durable asynchronous lifecycle events, webhook notifications,
    and background compensation dispatch.
    """
    class Status(models.TextChoices):
        PENDING = "PENDING", "Pending"
        IN_FLIGHT = "IN_FLIGHT", "In Flight"
        COMPLETED = "COMPLETED", "Completed"
        RETRYING = "RETRYING", "Retrying"
        FAILED = "FAILED", "Failed"
        DEAD_LETTER = "DEAD_LETTER", "Dead Letter"

    aggregate_id = models.BigIntegerField(db_index=True)
    event_type = models.CharField(max_length=64, db_index=True)
    status = models.CharField(
        max_length=32,
        choices=Status.choices,
        default=Status.PENDING,
        db_index=True
    )
    payload = models.JSONField(default=dict, blank=True)
    retry_count = models.PositiveSmallIntegerField(default=0)
    max_retries = models.PositiveSmallIntegerField(default=5)
    next_retry_at = models.DateTimeField(null=True, blank=True, db_index=True)
    error_message = models.TextField(blank=True, default='')
    lease_worker = models.UUIDField(null=True, blank=True, db_index=True)
    lease_expires_at = models.DateTimeField(null=True, blank=True, db_index=True)
    version = models.PositiveIntegerField(default=1)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at"]
        verbose_name = "Zoom Lifecycle Outbox"
        verbose_name_plural = "Zoom Lifecycle Outbox Messages"

    def __str__(self):
        return f"Outbox {self.id}: {self.event_type} on {self.aggregate_id} [{self.status}]"


class ZoomWebhookVault(models.Model):
    """
    Durable vault for Zoom webhook secret tokens.
    Supports atomic secret rotation and retirement grace period.
    Only one secret may be ACTIVE at any time.
    """
    class Status(models.TextChoices):
        ACTIVE = "ACTIVE", "Active"
        RETIRED = "RETIRED", "Retired"

    secret_token = models.CharField(max_length=255)
    status = models.CharField(
        max_length=32,
        choices=Status.choices,
        default=Status.ACTIVE,
        db_index=True
    )
    activated_at = models.DateTimeField(auto_now_add=True, db_index=True)
    retired_at = models.DateTimeField(null=True, blank=True, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-activated_at"]
        verbose_name = "Zoom Webhook Vault Secret"
        verbose_name_plural = "Zoom Webhook Vault Secrets"
        constraints = [
            models.UniqueConstraint(
                fields=['status'],
                condition=models.Q(status='ACTIVE'),
                name='uq_zoom_webhook_single_active_secret'
            )
        ]

    def __str__(self):
        return f"Webhook Secret {self.id} [{self.status}]"


class ZoomApproverSecrets(models.Model):
    """
    Enrolled public keys/secrets for authorized governance approvers.
    """
    approver_id = models.CharField(max_length=64, unique=True, db_index=True)
    secret_hash = models.CharField(max_length=128)
    is_active = models.BooleanField(default=True, db_index=True)
    enrolled_at = models.DateTimeField(auto_now_add=True)
    revoked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["approver_id"]
        verbose_name = "Zoom Approver Secret"
        verbose_name_plural = "Zoom Approver Secrets"

    def __str__(self):
        return f"Approver {self.approver_id} (active={self.is_active})"


class ZoomManifestNonces(models.Model):
    """
    Replay protection nonces for reconciliation manifest approvals.
    """
    nonce = models.CharField(max_length=128, unique=True, db_index=True)
    used_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "Zoom Manifest Nonce"
        verbose_name_plural = "Zoom Manifest Nonces"

    def __str__(self):
        return f"Nonce {self.nonce} at {self.used_at}"


class ZoomRollbackSession(models.Model):
    """
    Cryptographically authenticated rollback sessions.
    Only valid sessions may invoke exact rollback procedures.
    """
    session_token = models.CharField(max_length=128, unique=True, db_index=True)
    approver_id = models.CharField(max_length=64, db_index=True)
    created_at = models.DateTimeField(auto_now_add=True)
    expires_at = models.DateTimeField(db_index=True)
    consumed_at = models.DateTimeField(null=True, blank=True, db_index=True)

    class Meta:
        ordering = ["-created_at"]
        verbose_name = "Zoom Rollback Session"
        verbose_name_plural = "Zoom Rollback Sessions"

    def __str__(self):
        return f"Rollback Session {self.session_token[:8]}... by {self.approver_id}"


class ZoomVerifiedEvidence(models.Model):
    """
    Durable evidence from external Zoom API queries (e.g., dual GET 404/3001 verification,
    cancellation saga DELETE responses). Used for zero-teardown invariant safety.
    """
    meeting_id = models.CharField(max_length=128, db_index=True)
    evidence_type = models.CharField(max_length=64, db_index=True)
    http_status = models.IntegerField()
    response_body = models.JSONField(default=dict, blank=True)
    verified_at = models.DateTimeField(auto_now_add=True, db_index=True)
    worker_id = models.CharField(max_length=64, blank=True, default='')
    # Phase B.5 repair (B2): the durable operation this evidence was gathered
    # for. Quarantine resolution only accepts evidence bound to the same DOP.
    # Plain integer (not an FK) so evidence rows are never cascaded or nulled.
    dop_id = models.BigIntegerField(null=True, blank=True, db_index=True)

    class Meta:
        ordering = ["-verified_at"]
        verbose_name = "Zoom Verified Evidence"
        verbose_name_plural = "Zoom Verified Evidence"

    def __str__(self):
        return f"Evidence {self.evidence_type} for {self.meeting_id} ({self.http_status})"


class ZoomReconciliationApproval(models.Model):
    """
    Immutable approvals for reconciliation manifests requiring dual-party authorization.
    """
    manifest_hash = models.CharField(max_length=128, db_index=True)
    target_commit = models.CharField(max_length=64, default='', blank=True)
    nonce = models.CharField(max_length=128, default='', blank=True)
    expires_at = models.DateTimeField(null=True, blank=True)
    approver_id = models.CharField(max_length=64, db_index=True)
    signature = models.CharField(max_length=255)
    approved_at = models.DateTimeField(auto_now_add=True)
    revoked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-approved_at"]
        verbose_name = "Zoom Reconciliation Approval"
        verbose_name_plural = "Zoom Reconciliation Approvals"
        constraints = [
            models.UniqueConstraint(
                fields=['manifest_hash', 'approver_id'],
                name='uq_manifest_approver'
            )
        ]

    def __str__(self):
        return f"Approval for {self.manifest_hash[:8]} by {self.approver_id}"



class HistoricalRecordingSession(models.Model):
    """
    Historical recordings migrated from the previous LMS.
    These are independent of LiveClass and the Zoom recording lifecycle.
    """
    course = models.ForeignKey(
        Course,
        related_name='historical_recording_sessions',
        on_delete=models.PROTECT,
    )
    source_session_id = models.CharField(max_length=64, unique=True, db_index=True)
    source_class_id = models.CharField(max_length=64, blank=True, default='')
    source_class_name = models.CharField(max_length=255, blank=True, default='')
    session_title = models.CharField(max_length=500, blank=True, default='')
    teacher_name = models.CharField(max_length=255, blank=True, default='')
    actual_start = models.DateTimeField(null=True, blank=True, db_index=True)
    actual_end = models.DateTimeField(null=True, blank=True)
    duration_text = models.CharField(max_length=64, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-actual_start', '-id']
        indexes = [
            models.Index(fields=['course', 'actual_start']),
        ]

    def __str__(self):
        return f"{self.session_title or self.source_session_id} ({self.course_id})"


class HistoricalRecordingFile(models.Model):
    """
    Reference to an existing private S3 object. This model never uploads,
    copies, moves, or changes the underlying S3 object.
    """
    class FileType(models.TextChoices):
        MP4 = 'MP4', 'Video'
        VTT = 'VTT', 'Transcript'

    session = models.ForeignKey(
        HistoricalRecordingSession,
        related_name='files',
        on_delete=models.CASCADE,
    )
    file_type = models.CharField(max_length=8, choices=FileType.choices)
    s3_bucket = models.CharField(max_length=255)
    s3_key = models.CharField(max_length=1024)
    filename = models.CharField(max_length=512, blank=True, default='')
    file_size_bytes = models.PositiveBigIntegerField(null=True, blank=True)
    content_type = models.CharField(max_length=100, blank=True, default='')
    is_verified = models.BooleanField(default=False, db_index=True)
    verified_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['file_type', 'id']
        constraints = [
            models.UniqueConstraint(
                fields=['s3_bucket', 's3_key'],
                name='uq_historical_recording_s3_object',
            ),
        ]
        indexes = [
            models.Index(fields=['session', 'file_type']),
        ]

    def __str__(self):
        return f"{self.file_type}: {self.s3_key}"


class HistoricalRecordingClassMapping(models.Model):
    """
    Reviewed link from an old-platform class id to exactly one LMS LiveBatch.

    Only CONFIRMED rows grant anything: students of the mapped batch (via
    LiveBatchStudent) may then see that class's historical sessions. AMBIGUOUS
    and UNRESOLVED rows are kept purely as an audit trail and never carry a
    batch. Rows are written only by the `map_historical_recordings` command
    from exact identifiers (class id, learner phone/email); never from names.
    """
    class Status(models.TextChoices):
        CONFIRMED = 'CONFIRMED', 'Confirmed'
        AMBIGUOUS = 'AMBIGUOUS', 'Ambiguous'
        UNRESOLVED = 'UNRESOLVED', 'Unresolved'

    source_class_id = models.CharField(max_length=64, unique=True)
    batch = models.ForeignKey(
        LiveBatch,
        null=True,
        blank=True,
        # Deleting a batch removes its mapping, so access fails closed.
        on_delete=models.CASCADE,
        related_name='historical_class_mappings',
    )
    status = models.CharField(max_length=16, choices=Status.choices, default=Status.UNRESOLVED, db_index=True)
    reason = models.CharField(max_length=255, blank=True, default='')
    source_learners = models.PositiveIntegerField(default=0)
    resolved_learners = models.PositiveIntegerField(default=0)
    matched_learners = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['source_class_id']
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(status='CONFIRMED', batch__isnull=False)
                    | (~models.Q(status='CONFIRMED') & models.Q(batch__isnull=True))
                ),
                name='historical_class_mapping_batch_iff_confirmed',
            ),
        ]

    def __str__(self):
        return f"{self.source_class_id} -> {self.batch_id or '-'} ({self.status})"


class HistoricalRecordingTeacher(models.Model):
    """
    Explicit teacher ownership of one historical session. A session may have
    several confirmed teachers. Teachers see only sessions listed here (and only
    while the session's class mapping is CONFIRMED).
    """
    class Source(models.TextChoices):
        SESSION_TEACHER = 'SESSION_TEACHER', 'Teacher who conducted the session'
        CORRECTION = 'CORRECTION', 'Confirmed teacher correction for the class'

    session = models.ForeignKey(
        HistoricalRecordingSession,
        on_delete=models.CASCADE,
        related_name='teacher_mappings',
    )
    teacher = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name='historical_recording_teacher_mappings',
    )
    source = models.CharField(max_length=20, choices=Source.choices)
    source_teacher_user_id = models.CharField(max_length=64, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['session_id', 'teacher_id']
        constraints = [
            models.UniqueConstraint(fields=['session', 'teacher'], name='uq_historical_recording_session_teacher'),
        ]

    def __str__(self):
        return f"session {self.session_id} -> teacher {self.teacher_id} ({self.source})"
