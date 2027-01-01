from django.conf import settings
from django.contrib.auth import get_user_model
from rest_framework import serializers
from .models import Course, Module, ModuleMaterial, VideoLesson, TranslatedAudio, LessonProgress, LiveClass, LiveBatch, LiveBatchStudent, LiveClassReport, CourseInstructor, Assessment, Question, QuestionOption, AssessmentAttempt, AssessmentAnswerOptionSnapshot, Certificate, CertificateTemplate, Assignment, AssignmentSubmission, VideoProtectionSetting
from .languages import get_language_name

# Students can join a live class from this many minutes before its scheduled
# start until its scheduled end (the website's long-standing rule).
LIVE_CLASS_JOIN_EARLY_MINUTES = 10


def student_join_window_open(live_class, now=None):
    """
    True while a student may join: the teacher started it from the LMS (LIVE),
    or it is between LIVE_CLASS_JOIN_EARLY_MINUTES before its scheduled start
    and its scheduled end. Starting a meeting directly in Zoom leaves the
    stored status SCHEDULED, so time decides as well as status.
    """
    from datetime import timedelta
    from django.utils import timezone
    if live_class.status == LiveClass.ClassStatus.LIVE:
        return True
    if live_class.status != LiveClass.ClassStatus.SCHEDULED or not live_class.scheduled_start:
        return False
    now = now or timezone.now()
    start = live_class.scheduled_start
    end = start + timedelta(minutes=live_class.duration_minutes or 60)
    return start - timedelta(minutes=LIVE_CLASS_JOIN_EARLY_MINUTES) <= now < end

User = get_user_model()


class CourseInstructorSerializer(serializers.ModelSerializer):
    """
    Course "who is responsible for it" -- completely separate from
    Enrollment ("who has access to learn it"). See CourseInstructor model.
    """
    user_name = serializers.SerializerMethodField()
    user_email = serializers.EmailField(source='user.email', read_only=True)
    user_phone = serializers.CharField(source='user.phone_number', read_only=True)
    is_active_user = serializers.BooleanField(source='user.is_active', read_only=True)

    class Meta:
        model = CourseInstructor
        fields = (
            'id', 'course', 'user', 'user_name', 'user_email', 'user_phone',
            'is_active_user', 'role', 'is_primary', 'created_at'
        )
        read_only_fields = ('id', 'created_at')

    def get_user_name(self, obj):
        name = f"{obj.user.first_name} {obj.user.last_name}".strip()
        return name or obj.user.username

    def validate(self, attrs):
        user = attrs.get('user') or getattr(self.instance, 'user', None)
        course = attrs.get('course') or getattr(self.instance, 'course', None)
        role = attrs.get('role') or getattr(self.instance, 'role', CourseInstructor.InstructorRole.TEACHER)

        if user is not None:
            is_eligible = (
                getattr(user, 'is_teacher', False)
                or getattr(user, 'is_mentor', False)
                or user.is_staff
                or user.is_superuser
            )
            if not is_eligible:
                raise serializers.ValidationError(
                    {"user": "Only teacher, mentor, or admin accounts can be assigned as a course instructor."}
                )

        if user is not None and course is not None:
            qs = CourseInstructor.objects.filter(course=course, user=user, role=role)
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)
            if qs.exists():
                raise serializers.ValidationError(
                    "This user already has this role on this course."
                )

        return attrs

class TranslatedAudioSerializer(serializers.ModelSerializer):
    class Meta:
        model = TranslatedAudio
        fields = ['id', 'lesson', 'language_code', 'language_name', 'audio_file', 'status', 'created_at', 'updated_at']
        read_only_fields = ['id', 'lesson', 'status', 'created_at', 'updated_at']


class TranslatedAudioUploadSerializer(serializers.Serializer):
    """
    Input validation for the manual audio-upload endpoint
    (VideoLessonViewSet.upload_audio). Deliberately separate from
    TranslatedAudioSerializer, which represents the stored/output shape.
    """
    language_code = serializers.CharField(max_length=10, allow_blank=False)
    language_name = serializers.CharField(max_length=100, required=False, allow_blank=True)
    audio_file = serializers.FileField()

    def validate_language_code(self, value):
        code = value.strip()
        if not code:
            raise serializers.ValidationError("language_code is required.")
        if code.lower() == 'en':
            raise serializers.ValidationError(
                "English is the original lesson audio and cannot be uploaded as a translated track."
            )
        return code

    def validate_audio_file(self, value):
        allowed_extensions = ('.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac')
        name = (value.name or '').lower()
        if not name.endswith(allowed_extensions):
            raise serializers.ValidationError(
                f"Unsupported audio file type. Allowed: {', '.join(allowed_extensions)}"
            )
        return value

    def validate(self, attrs):
        if not attrs.get('language_name'):
            attrs['language_name'] = get_language_name(attrs['language_code'])
        else:
            attrs['language_name'] = attrs['language_name'].strip()
        return attrs

class VideoLessonSerializer(serializers.ModelSerializer):
    translated_audios = TranslatedAudioSerializer(many=True, read_only=True)

    class Meta:
        model = VideoLesson
        fields = ['id', 'title', 'description', 'transcript', 'timed_transcript', 'video_file', 'order', 'module', 'translated_audios']

    def to_internal_value(self, data):
        # Support direct S3 presigned upload where video_file is already uploaded to S3 as a key string
        if isinstance(data, dict) and 'video_file' in data and isinstance(data['video_file'], str):
            video_file_str = data['video_file']
            data = data.copy()
            data.pop('video_file')
            ret = super().to_internal_value(data)
            ret['video_file'] = video_file_str
            return ret
        return super().to_internal_value(data)

def _serialize_assessment_summary_for_student(assessment, attempts):
    """
    Phase 4.3. Safe assessment summary for the module learning-discovery
    list -- title/question_count/time_limit/passing_percentage plus this
    ONE student's own status, derived only from `attempts` (already
    scoped to `student=request.user` by the caller, one query total for
    the whole request -- see CourseViewSet.get_serializer_context). Never
    touches Question/QuestionOption, so there is nothing here that could
    leak is_correct even by accident.

    Status is read-only/display-only: an IN_PROGRESS attempt whose time
    limit has technically elapsed is still shown as IN_PROGRESS here
    (this is a plain GET on a shared course-detail endpoint, so it never
    writes anything) -- the authoritative expiry check and status flip to
    TIMED_OUT happens exactly once, when the student actually opens
    GET .../assessment-attempts/<id>/ (see _expire_if_overdue in
    courses/views.py), the only source of truth for "is this attempt
    still actually active."
    """
    active = next((a for a in attempts if a.status == AssessmentAttempt.Status.IN_PROGRESS), None)
    passed_attempt = next((a for a in attempts if a.status == AssessmentAttempt.Status.SUBMITTED and a.passed), None)
    attempts_used = len(attempts)

    if active is not None:
        student_status = "IN_PROGRESS"
        cta_attempt_id = active.id
    elif passed_attempt is not None:
        student_status = "PASSED"
        cta_attempt_id = passed_attempt.id
    elif attempts_used >= assessment.max_attempts:
        student_status = "MAX_ATTEMPTS_REACHED"
        cta_attempt_id = attempts[0].id if attempts else None  # most recent -- default ordering is -started_at
    elif attempts_used > 0:
        student_status = "FAILED"
        cta_attempt_id = None
    else:
        student_status = "NOT_STARTED"
        cta_attempt_id = None

    return {
        "id": assessment.id,
        "title": assessment.title,
        "question_count": assessment.question_count,
        "time_limit_minutes": assessment.time_limit_minutes,
        "passing_percentage": assessment.passing_percentage,
        "max_attempts": assessment.max_attempts,
        "status": student_status,
        "attempts_used": attempts_used,
        "attempts_remaining": max(assessment.max_attempts - attempts_used, 0),
        "attempt_id": cta_attempt_id,
    }


def serialize_material(material):
    from .services.materials import material_kind
    return {
        'id': material.id,
        'module': material.module_id,
        'title': material.title,
        'file_name': material.file_name,
        'file_size': material.file_size,
        'kind': material_kind(material.file_name or material.file.name),
        'created_at': material.created_at.isoformat() if material.created_at else None,
    }


class ModuleMaterialUploadSerializer(serializers.Serializer):
    """Upload of one study material file to a module (multipart: module, file, optional title)."""
    module = serializers.PrimaryKeyRelatedField(queryset=Module.objects.all())
    file = serializers.FileField(max_length=255, allow_empty_file=False)
    title = serializers.CharField(max_length=255, required=False, allow_blank=True)

    def validate_file(self, upload):
        from django.core.validators import FileExtensionValidator
        from django.core.exceptions import ValidationError as DjangoValidationError
        from .validators import MATERIAL_FILE_EXTENSIONS, validate_material_file_size
        try:
            FileExtensionValidator(allowed_extensions=MATERIAL_FILE_EXTENSIONS)(upload)
            validate_material_file_size(upload)
        except DjangoValidationError as exc:
            raise serializers.ValidationError(list(exc.messages))
        return upload


class ModuleSerializer(serializers.ModelSerializer):
    """
    Course-content security follow-up (post-3.4.4): this is where locked
    lesson content actually gets redacted, not VideoLessonSerializer
    itself. The access decision needs a course id -- Module already has
    one directly (`course_id`, a plain FK field, zero extra queries) --
    whereas a VideoLesson only has it via `.module.course_id`, an extra
    hop that would cost one query PER LESSON unless the modules were
    prefetched specially for this. Deciding "locked or not" once per
    Module (reusing the same course_id for every lesson under it) and
    post-processing the already-serialized lesson dicts keeps this at
    zero additional queries beyond the one-time context computation in
    CourseViewSet.get_serializer_context() (see there for what populates
    `course_content_full_access_ids`/`bypass_content_lock`).
    """
    lessons = VideoLessonSerializer(many=True, read_only=True)
    assessments = serializers.SerializerMethodField()
    assignments = serializers.SerializerMethodField()
    materials = serializers.SerializerMethodField()

    class Meta:
        model = Module
        fields = ['id', 'title', 'order', 'lessons', 'course', 'assessments', 'assignments', 'materials']

    def get_materials(self, obj):
        """
        Study materials (PDFs, pictures, documents...) of this module: name,
        size and kind only -- never a file link. Opening one goes through
        /api/courses/materials/<id>/open/, which checks access again and
        hands out a link that expires. Empty for anyone who may not open
        this course's materials (decided once per request in
        CourseViewSet.get_serializer_context -- `material_course_ids`).
        """
        if not self._can_see_materials(obj):
            return []
        return [serialize_material(m) for m in obj.materials.all()]

    def _can_see_materials(self, obj):
        if self.context.get('bypass_content_lock'):
            return True
        ids = self.context.get('material_course_ids')
        if ids is None:
            return self._has_full_content_access(obj)
        return obj.course_id in ids

    def get_assignments(self, obj):
        """
        Phase 4.7: published assignments for this module, with per-student
        submission status -- exact same pattern as get_assessments (same
        access flag, same "never touch the DB when there's nothing to
        show", same "unpublished never appears regardless of role").
        Deliberately does NOT feed into completion.py -- assignments are
        not part of Phase 4.5 module/course completion in this phase.
        """
        if not self._has_full_content_access(obj):
            return []

        assignments = obj.assignments.filter(is_published=True).order_by('order')
        submissions_by_assignment = self.context.get('student_submissions_by_assignment_id', {})
        return [
            _serialize_assignment_summary_for_student(a, submissions_by_assignment.get(a.id, []))
            for a in assignments
        ]

    def get_assessments(self, obj):
        """
        Phase 4.3: published assessments for this module, with per-student
        status -- reuses the exact same `_has_full_content_access` flag
        this serializer already computes for lesson locking (course
        access OR instructor content-view access), so assessment
        visibility can never disagree with lesson visibility for the same
        module. Unauthenticated/no-access requests get `[]` with zero
        extra queries (the DB is never touched when there's nothing to
        show); is_published=False assessments never appear here at all,
        regardless of role -- this is the student learning view, not the
        admin authoring surface.
        """
        if not self._has_full_content_access(obj):
            return []

        from django.db.models import Count
        assessments = obj.assessments.filter(is_published=True).annotate(
            question_count=Count('questions')
        ).order_by('order')

        attempts_by_assessment = self.context.get('student_attempts_by_assessment_id', {})
        return [
            _serialize_assessment_summary_for_student(a, attempts_by_assessment.get(a.id, []))
            for a in assessments
        ]

    def _has_full_content_access(self, obj):
        if self.context.get('bypass_content_lock'):
            return True
        full_access_ids = self.context.get('course_content_full_access_ids')
        if full_access_ids is None:
            # No context populated at all -- fail CLOSED, never open. A
            # caller that forgets to populate this context should get a
            # locked response, not an accidentally-public one.
            return False
        return obj.course_id in full_access_ids

    def _has_authoring_access(self, obj):
        """
        Verify real endpoint permissions and the provenance of authoring access.
        Only genuine staff/superusers or assigned instructors for this course
        may receive direct storage media URLs. We do not treat context flags
        alone as proof of authorization.
        """
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not user or not getattr(user, 'is_authenticated', False):
            return False
        if getattr(user, 'is_superuser', False) or getattr(user, 'is_staff', False):
            return True
        cached_ids = self.context.get('authoring_course_ids')
        if cached_ids is not None:
            return obj.course_id in cached_ids
        from .services.access import instructor_course_ids_for_user
        return obj.course_id in instructor_course_ids_for_user(user)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        has_access = self._has_full_content_access(instance)
        can_author = self._has_authoring_access(instance)
        completed_lesson_ids = self.context.get('completed_lesson_ids', set())
        for lesson_data in data['lessons']:
            lesson_data['is_locked'] = not has_access
            # Phase 4.5: a completion FACT about this user's own history,
            # not paid content -- shown regardless of has_access (matches
            # the existing "outline visible" half of the lock contract,
            # extended to completion state; see the Phase 4.5 report).
            lesson_data['is_completed'] = lesson_data['id'] in completed_lesson_ids
            if not has_access:
                # Text transcripts stay hidden if locked
                lesson_data['transcript'] = None
                lesson_data['timed_transcript'] = None

            # Video & translated audio media URLs:
            # Student-facing course-detail responses MUST NEVER contain direct
            # media URLs (video_file / translated_audios), even for enrolled or
            # subscribed learners. Playable media URLs are only issued via the
            # authenticated, monitored playback-auth endpoint.
            # Only authenticated staff/instructors with legitimate authoring access
            # retain media filenames/URLs for editing, CMS, and preview workflows.
            if not can_author:
                lesson_data['video_file'] = None
                lesson_data['translated_audios'] = []

        # Phase 4.5: module completion, derived from the lesson/assessment
        # data already built above -- zero extra queries (see
        # courses/services/completion.py's own docstring). A locked
        # module gets None for all four fields, never a computed number --
        # assessments are already hidden ([]) when locked (Phase 4.3), so
        # computing "100%" from lessons alone here would be actively
        # wrong, not just imprecise; None means "not applicable," matching
        # this codebase's own established convention (see
        # CourseSerializer.progress_percentage's identical choice for
        # anonymous requests).
        from .services.completion import compute_module_completion, LOCKED_COMPLETION
        if has_access:
            data.update(compute_module_completion(data['lessons'], data['assessments']))
        else:
            data.update(LOCKED_COMPLETION)
        return data

class ModuleListSerializer(serializers.ModelSerializer):
    """
    Lightweight module serializer for course catalog listings.
    Omits heavy nested assessments and assignments to prevent N+1 query storms.
    """
    class Meta:
        model = Module
        fields = ['id', 'title', 'order', 'course']


class CourseListSerializer(serializers.ModelSerializer):
    """
    Lightweight serializer for course catalog and admin listings (GET /api/courses/).
    Does NOT serialize nested assessments/assignments or full question trees.
    Calculates progress_percentage using prefetched modules and lessons in O(1) time.
    """
    modules = ModuleListSerializer(many=True, read_only=True)
    progress_percentage = serializers.SerializerMethodField()
    apple_product_id = serializers.SerializerMethodField()

    class Meta:
        model = Course
        fields = [
            'id', 'title', 'description', 'price', 'thumbnail', 
            'is_published', 'created_at', 'course_type', 
            'modules', 'progress_percentage', 'apple_product_id'
        ]

    def get_apple_product_id(self, obj):
        bundle_id = getattr(settings, 'APPLE_BUNDLE_ID', 'com.natyaarts.academy')
        return getattr(obj, 'apple_product_id', None) or f"{bundle_id}.course.{obj.id}"

    def get_progress_percentage(self, obj):
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not user or not user.is_authenticated:
            return None

        completed_lesson_ids = self.context.get('completed_lesson_ids')
        if completed_lesson_ids is not None and len(completed_lesson_ids) == 0:
            return 0

        if hasattr(obj, '_prefetched_objects_cache') and 'modules' in obj._prefetched_objects_cache:
            lessons = [lesson for module in obj.modules.all() for lesson in getattr(module, '_prefetched_objects_cache', {}).get('lessons', module.lessons.all())]
            total_lessons = len(lessons)
            if total_lessons == 0:
                return 0
            if completed_lesson_ids is not None:
                completed_lessons = sum(1 for lesson in lessons if lesson.id in completed_lesson_ids)
                return round((completed_lessons / total_lessons) * 100)

        total_lessons = VideoLesson.objects.filter(module__course=obj).count()
        if total_lessons == 0:
            return 0
        completed_lessons = LessonProgress.objects.filter(
            user=user, lesson__module__course=obj, completed=True,
        ).count()
        return round((completed_lessons / total_lessons) * 100)


class CourseSerializer(serializers.ModelSerializer):
    modules = ModuleSerializer(many=True, read_only=True)
    progress_percentage = serializers.SerializerMethodField()
    apple_product_id = serializers.SerializerMethodField()

    class Meta:
        model = Course
        fields = ['id', 'title', 'description', 'price', 'thumbnail', 'is_published', 'created_at', 'course_type', 'modules', 'progress_percentage', 'apple_product_id']

    def get_apple_product_id(self, obj):
        bundle_id = getattr(settings, 'APPLE_BUNDLE_ID', 'com.natyaarts.academy')
        return getattr(obj, 'apple_product_id', None) or f"{bundle_id}.course.{obj.id}"

    def get_progress_percentage(self, obj):
        """
        Phase 3.9: real, server-computed course-level completion --
        previously the student dashboard hardcoded "0% Completed" and a
        static 5% progress bar for every course, never derived from
        LessonProgress at all. Computed as
        (this user's completed VideoLessons in this course) /
        (total VideoLessons in this course), matching exactly how
        LessonProgress/VideoLessonViewSet.progress already defines
        "completed" per lesson -- never re-deriving or guessing a
        different completion rule.

        Anonymous/unauthenticated requests (e.g. the public course catalog,
        which reuses this same serializer) get None rather than 0 -- "0%"
        would misleadingly imply a real, checked position; None means
        "not applicable, no user to compute this for", which the frontend
        must not render as a percentage.
        """
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not user or not user.is_authenticated:
            return None

        # Optimization: calculate from prefetched modules/lessons if available to avoid N+1 queries
        if hasattr(obj, '_prefetched_objects_cache') and 'modules' in obj._prefetched_objects_cache:
            lessons = [lesson for module in obj.modules.all() for lesson in module.lessons.all()]
            total_lessons = len(lessons)
            if total_lessons == 0:
                return 0
            completed_lesson_ids = self.context.get('completed_lesson_ids')
            if completed_lesson_ids is not None:
                completed_lessons = sum(1 for lesson in lessons if lesson.id in completed_lesson_ids)
                return round((completed_lessons / total_lessons) * 100)

        total_lessons = VideoLesson.objects.filter(module__course=obj).count()
        if total_lessons == 0:
            return 0

        completed_lessons = LessonProgress.objects.filter(
            user=user, lesson__module__course=obj, completed=True,
        ).count()
        return round((completed_lessons / total_lessons) * 100)

    def to_representation(self, instance):
        """
        Phase 4.5: course-level completion, derived from the already-
        serialized modules above -- zero extra queries. Deliberately
        separate from `progress_percentage` (Phase 3.9, lesson-only,
        still used by the dashboard card badge and left completely
        unchanged) -- this is the module-completion-based metric Phase
        4.5 introduces, under its own field names, extending rather than
        replacing the existing one. If any module came back locked (None
        -- module-level access is course-wide, so either all of a
        course's modules are locked or none are), the course-level fields
        are None too, for the same "never fabricate a number" reason.
        """
        data = super().to_representation(instance)
        from .services.completion import compute_course_completion, LOCKED_COURSE_COMPLETION
        modules_data = data.get('modules', [])
        if modules_data and any(m.get('is_completed') is None for m in modules_data):
            data.update(LOCKED_COURSE_COMPLETION)
        else:
            data.update(compute_course_completion(modules_data))
        return data

from .models import Enrollment

class AdminEnrollmentSerializer(serializers.ModelSerializer):
    student_name = serializers.SerializerMethodField()
    student_email = serializers.EmailField(source='user.email', read_only=True)
    student_phone = serializers.CharField(source='user.phone_number', read_only=True)
    course_title = serializers.CharField(source='course.title', read_only=True)
    source = serializers.SerializerMethodField()

    class Meta:
        model = Enrollment
        fields = (
            'id',
            'student_name',
            'student_email',
            'student_phone',
            'course_title',
            'enrolled_at',
            'source'
        )
        read_only_fields = fields

    def get_student_name(self, obj):
        if obj.user.first_name or obj.user.last_name:
            return f"{obj.user.first_name} {obj.user.last_name}".strip()
        return obj.user.username

    def get_source(self, obj):
        from orders.models import Purchase
        if Purchase.objects.filter(user=obj.user, course=obj.course, status='SUCCESS').exists():
            return 'Paid'
        return 'Manual / Free'


class LessonProgressSerializer(serializers.ModelSerializer):
    progress_percentage = serializers.ReadOnlyField()

    class Meta:
        model = LessonProgress
        fields = [
            'id',
            'lesson',
            'last_watched_position',
            'video_duration',
            'progress_percentage',
            'completed',
            'watched',
            'updated_at',
            'completed_at'
        ]
        read_only_fields = ['id', 'lesson', 'progress_percentage', 'watched', 'updated_at', 'completed_at']


class LiveClassReportSerializer(serializers.ModelSerializer):
    teacher_name = serializers.SerializerMethodField()
    visible_to_students_toggled_by_name = serializers.SerializerMethodField()
    batch_id = serializers.IntegerField(source='live_class.batch_id', read_only=True)
    batch_title = serializers.SerializerMethodField()
    live_class_title = serializers.CharField(source='live_class.title', read_only=True)
    engagement_display = serializers.CharField(source='get_student_engagement_display', read_only=True)

    class Meta:
        model = LiveClassReport
        fields = [
            'id',
            'live_class',
            'live_class_title',
            'teacher',
            'teacher_name',
            'batch_id',
            'batch_title',
            'topics_covered',
            'student_engagement',
            'engagement_display',
            'engagement_notes',
            'homework_instructions',
            'areas_of_improvement',
            'mentor_feedback',
            'is_visible_to_students',
            'visible_to_students_toggled_at',
            'visible_to_students_toggled_by',
            'visible_to_students_toggled_by_name',
            'created_at',
            'updated_at'
        ]
        read_only_fields = [
            'id',
            'teacher',
            'teacher_name',
            'batch_id',
            'batch_title',
            'live_class_title',
            'engagement_display',
            'is_visible_to_students',
            'visible_to_students_toggled_at',
            'visible_to_students_toggled_by',
            'visible_to_students_toggled_by_name',
            'created_at',
            'updated_at'
        ]

    def get_teacher_name(self, obj):
        if obj.teacher:
            return obj.teacher.get_full_name() or obj.teacher.username
        return ""

    def get_visible_to_students_toggled_by_name(self, obj):
        if obj.visible_to_students_toggled_by:
            return obj.visible_to_students_toggled_by.get_full_name() or obj.visible_to_students_toggled_by.username
        return ""

    def get_batch_title(self, obj):
        if obj.live_class and obj.live_class.batch:
            b = obj.live_class.batch
            b_type = b.get_batch_type_display() if hasattr(b, 'get_batch_type_display') else "Batch"
            c_title = b.course.title if b.course else ""
            return f"{c_title} - {b_type} Batch #{b.id}".strip(" - ")
        return ""


def _teaches_live_class(user, live_class):
    from courses.services.batch_teachers import teaches_live_class
    return teaches_live_class(user, live_class)


class LiveClassSerializer(serializers.ModelSerializer):
    course = serializers.PrimaryKeyRelatedField(queryset=Course.objects.all(), required=False)
    instructor = serializers.PrimaryKeyRelatedField(queryset=User.objects.all(), required=False, allow_null=True)
    substitute_instructor = serializers.PrimaryKeyRelatedField(queryset=User.objects.all(), required=False, allow_null=True)
    # Per-class thresholds are retired (global setting only): read-only, ignored.
    min_attendance_percentage = serializers.IntegerField(read_only=True, allow_null=True)
    effective_min_attendance_percentage = serializers.SerializerMethodField(read_only=True)

    def get_effective_min_attendance_percentage(self, obj):
        # The view puts the (global) setting in the context once per request;
        # reading it per row cost one query for every class in a list.
        default_pct = self.context.get('default_min_attendance_percentage')
        if default_pct is not None:
            return default_pct
        return obj.get_effective_min_attendance_percentage()

    def _student_entitlements(self, user):
        """
        (batch ids the student is in, course ids they are enrolled in), looked up
        once per response and shared by every row of a list -- not two queries
        per class.
        """
        cache = self.context.setdefault('_student_entitlements', {})
        if user.pk not in cache:
            from courses.models import LiveBatchStudent, Enrollment
            cache[user.pk] = (
                set(LiveBatchStudent.objects.filter(student=user).values_list('batch_id', flat=True)),
                set(Enrollment.objects.filter(user=user).values_list('course_id', flat=True)),
            )
        return cache[user.pk]

    class Meta:
        model = LiveClass
        fields = [
            'id',
            'batch',
            'course',
            'instructor',
            'substitute_instructor',
            'is_substitute_instructor',
            'title',
            'description',
            'scheduled_start',
            'duration_minutes',
            'meeting_provider',
            'meeting_url',
            'host_url',
            'zoom_meeting_id',
            'zoom_uuid',
            'status',
            'cancellation_reason',
            'recording_url',
            'recording_uploaded_at',
            'is_recording_only',
            'recurrence_rule',
            'min_attendance_percentage',
            'effective_min_attendance_percentage',
            'created_at',
            'updated_at'
        ]
        read_only_fields = ['id', 'zoom_meeting_id', 'zoom_uuid', 'cancellation_reason', 'recording_uploaded_at', 'is_recording_only', 'recurrence_rule', 'created_at', 'updated_at']
        extra_kwargs = {
            'meeting_url': {'required': False, 'allow_blank': True},
            'host_url': {'required': False, 'allow_blank': True},
        }

    def validate(self, attrs):
        import django.core.exceptions
        from django.utils import timezone
        from django.db.models import Q

        # For Zoom classes, allow empty meeting_url initially; provision_zoom_meeting provisions the real URL.
        # For non-Zoom classes, meeting_url must be provided and non-empty.
        provider = attrs.get('meeting_provider') or (self.instance.meeting_provider if self.instance else LiveClass.MeetingProvider.OTHER)
        if provider == LiveClass.MeetingProvider.ZOOM:
            if not attrs.get('meeting_url') and not (self.instance and self.instance.meeting_url):
                attrs['meeting_url'] = ''
        else:
            if not attrs.get('meeting_url') and not (self.instance and self.instance.meeting_url):
                raise serializers.ValidationError({"meeting_url": ["This field cannot be blank for non-Zoom classes."]})

        batch = attrs.get('batch')
        if not batch:
            if self.instance:
                batch = self.instance.batch

        # Validate that batch is required for new creation
        if not self.instance and not batch:
            raise serializers.ValidationError({"batch": "batch is required for new LiveClass creation."})

        if batch:
            # Promote batch.course to LIVE if not already
            if batch.course.course_type != 'LIVE':
                batch.course.course_type = Course.CourseType.LIVE
                batch.course.save(update_fields=['course_type'])

            # Verify batch has a valid instructor
            if not batch.instructor:
                raise serializers.ValidationError({"batch": "The batch must have an assigned instructor."})

            if not attrs.get('instructor'):
                attrs['instructor'] = batch.instructor
            if not attrs.get('course'):
                attrs['course'] = batch.course

            # Check for conflicting course/instructor values if provided in request.data
            request = self.context.get('request')
            if request and request.data:
                client_course = request.data.get('course')
                if client_course is not None and int(client_course) != batch.course.id:
                    raise serializers.ValidationError({"course": "Derived course and batch course do not match."})

                client_instructor = request.data.get('instructor')
                if client_instructor is not None and int(client_instructor) != batch.instructor.id:
                    raise serializers.ValidationError({"instructor": "Derived instructor and batch instructor do not match."})

            # If a teacher or mentor is creating/updating, verify they are
            # the instructor of the batch. Phase 2 fix: this previously only
            # checked is_teacher, so a mentor (who passes the view-level
            # has_permission check) could create a class under a batch they
            # don't actually own -- has_object_permission never runs for a
            # brand-new object on POST, so this serializer check was the
            # only real gate for mentors.
            user = self.context['request'].user
            if (getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False)) and not (user.is_superuser or user.is_staff):
                if self.instance and self.instance.substitute_instructor_id == user.id and batch != self.instance.batch:
                    raise serializers.ValidationError({"batch": "Substitute instructors cannot move an existing class to another batch."})
                is_existing_class_assignee = bool(
                    self.instance
                    and batch == self.instance.batch
                    and (
                        self.instance.instructor_id == user.id
                        or self.instance.substitute_instructor_id == user.id
                    )
                )
                from courses.services.batch_teachers import is_batch_substitute
                user_is_batch_substitute = batch.instructor != user and is_batch_substitute(user, batch)
                if batch.instructor != user and not is_existing_class_assignee and not user_is_batch_substitute:
                    raise serializers.ValidationError({"batch": "Teachers/mentors can only create/update sessions for their own batches."})
                # A batch substitute teacher scheduling a class teaches it: they become
                # the class's substitute instructor (Zoom host, host Join link, pay).
                if user_is_batch_substitute and not self.instance and not attrs.get('substitute_instructor'):
                    attrs['substitute_instructor'] = user

        duration_minutes = attrs.get('duration_minutes')
        if duration_minutes is None and self.instance:
            duration_minutes = self.instance.duration_minutes

        if duration_minutes is not None and duration_minutes <= 0:
            raise serializers.ValidationError({"duration_minutes": "Duration must be greater than 0."})

        # Phase D: Scheduling Conflict Detection
        scheduled_start = attrs.get('scheduled_start')
        if not scheduled_start and self.instance:
            scheduled_start = self.instance.scheduled_start

        if scheduled_start and duration_minutes:
            # 1. Past check (only when creating or modifying scheduled_start)
            if 'scheduled_start' in attrs and scheduled_start < timezone.now():
                raise serializers.ValidationError({"scheduled_start": ["Live classes cannot be scheduled in the past."]})

            # 2. Conflict check
            end = scheduled_start + timezone.timedelta(minutes=duration_minutes)

            instructor = attrs.get('instructor')
            if not instructor and self.instance:
                instructor = self.instance.instructor
            if not instructor and batch:
                instructor = batch.instructor
            # A class taught by a substitute is checked against the substitute's own
            # timetable (classes they instruct or substitute), not the instructor's.
            substitute = attrs.get('substitute_instructor') if 'substitute_instructor' in attrs else (
                self.instance.substitute_instructor if self.instance else None
            )

            # Query relevant active sessions within a 24-hour bounding box for efficiency
            qs = LiveClass.objects.filter(status__in=[LiveClass.ClassStatus.SCHEDULED, LiveClass.ClassStatus.LIVE])
            if self.instance:
                qs = qs.exclude(pk=self.instance.pk)

            min_start = scheduled_start - timezone.timedelta(hours=24)
            max_start = end

            if substitute:
                teacher_q = Q(instructor=substitute) | Q(substitute_instructor=substitute)
            else:
                teacher_q = Q(instructor=instructor)
            potential_conflicts = qs.filter(
                scheduled_start__lt=max_start,
                scheduled_start__gte=min_start
            ).filter(Q(batch=batch) | teacher_q)

            for pc in potential_conflicts:
                pc_end = pc.scheduled_start + timezone.timedelta(minutes=pc.duration_minutes)
                if pc.scheduled_start < end and pc_end > scheduled_start:
                    if batch and pc.batch_id == batch.id:
                        raise serializers.ValidationError({"scheduled_start": ["This batch already has another live class scheduled during this time."]})
                    if substitute:
                        if (pc.substitute_instructor_id or pc.instructor_id) == substitute.id:
                            raise serializers.ValidationError({"scheduled_start": ["This teacher already has another live class scheduled during this time."]})
                    elif instructor and pc.instructor_id == instructor.id:
                        raise serializers.ValidationError({"scheduled_start": ["This instructor already has another live class scheduled during this time."]})

            # 3. Availability check (Phase 2) -- opt-in: only enforced if the
            # instructor has defined TeacherAvailability windows at all, so
            # this never restricts scheduling for an instructor who hasn't
            # configured availability (backward compatible).
            if substitute or instructor:
                from .models import TeacherAvailability
                windows = TeacherAvailability.objects.filter(user=substitute or instructor, is_active=True)
                if windows.exists():
                    weekday = scheduled_start.weekday()
                    local_start = timezone.localtime(scheduled_start).time()
                    local_end = timezone.localtime(end).time()
                    day_windows = windows.filter(day_of_week=weekday)
                    fits_a_window = any(
                        w.start_time <= local_start and local_end <= w.end_time and local_end > local_start
                        for w in day_windows
                    )
                    if not fits_a_window:
                        raise serializers.ValidationError({
                            "scheduled_start": ["This time falls outside the instructor's configured availability."]
                        })

        return attrs

    def create(self, validated_data):
        batch = validated_data.get('batch')
        if batch:
            validated_data['course'] = batch.course
            validated_data['instructor'] = batch.instructor
        return super().create(validated_data)

    def update(self, instance, validated_data):
        batch = validated_data.get('batch')
        if batch:
            validated_data['course'] = batch.course
            validated_data['instructor'] = batch.instructor
        return super().update(instance, validated_data)

    def to_representation(self, instance):
        ret = super().to_representation(instance)
        # Never expose empty string or pending placeholder URL to any client
        if not ret.get('meeting_url') or 'pending-provision' in str(ret.get('meeting_url') or ''):
            ret['meeting_url'] = None
        request = self.context.get('request')
        if request and request.user:
            user = request.user
            if user.is_superuser or user.is_staff:
                pass
            elif getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False):
                # Phase 2 fix: this previously only checked is_teacher, so a
                # mentor conducting their own batch fell through to the
                # student branch below and had their own meeting_url hidden
                # (they're never a LiveBatchStudent on their own batch).
                # Teacher/mentor can see meeting_url only if they are the
                # batch instructor.
                from courses.services.batch_teachers import teaches_live_class
                if not instance.batch or not teaches_live_class(user, instance):
                    ret['meeting_url'] = None
            else:
                # A student sees the join link only for a class they're entitled
                # to -- mirroring LiveClassViewSet.get_queryset's student scoping
                # and the join_class permission (courses/views.py): a batch they
                # are assigned to, or a batchless (course-level) class in a course
                # they are enrolled in. Without the enrolment arm, a batchless
                # class appeared in the student's list with no Join link, even
                # though join_class already permits enrolled students to join it.
                batch_ids, course_ids = self._student_entitlements(user)
                if instance.batch_id:
                    entitled = instance.batch_id in batch_ids
                elif instance.course_id:
                    entitled = instance.course_id in course_ids
                else:
                    entitled = False
                if not entitled:
                    ret['meeting_url'] = None
                # What students see, on the website and every app version
                # (the installed app shows "Join Now" only for LIVE, and an
                # "Open Meeting Link" button for SCHEDULED with a link):
                # "Upcoming" with no join option until the class opens, then
                # live with the Join link -- also when the teacher started the
                # meeting straight in Zoom, which leaves the stored status
                # SCHEDULED. Joining itself goes through join_class, unchanged.
                if instance.status in (LiveClass.ClassStatus.SCHEDULED, LiveClass.ClassStatus.LIVE):
                    if student_join_window_open(instance):
                        ret['status'] = LiveClass.ClassStatus.LIVE.value
                    else:
                        ret['meeting_url'] = None
        else:
            ret['meeting_url'] = None

        # Secure host_url: only superuser or staff (admins) can see host_url in serializer output.
        # Teachers still join via LiveClassViewSet.join_class(), which preserves Zoom host/joining functionality.
        can_host = False
        if request and request.user:
            user = request.user
            if user.is_superuser or user.is_staff:
                can_host = True
        if not can_host:
            ret.pop('host_url', None)

        # Nest the recurrence rule (instead of a bare id) so the frontend can
        # render a "recurring series" badge without an extra request per class.
        if instance.recurrence_rule_id:
            ret['recurrence_rule'] = RecurrenceRuleSerializer(instance.recurrence_rule).data

        # Enrich representation with course_title, batch_name, instructor_name, and attendance counts
        if instance.course:
            ret['course_title'] = instance.course.title
        elif instance.batch and instance.batch.course:
            ret['course_title'] = instance.batch.course.title
        else:
            ret['course_title'] = ""

        if instance.batch:
            b_type = instance.batch.get_batch_type_display() if hasattr(instance.batch, 'get_batch_type_display') else "Group"
            ret['batch_name'] = f"{b_type} Batch #{instance.batch.id}"
            ret['batch_mentor_id'] = instance.batch.mentor_id
            ret['batch_mentor_name'] = (instance.batch.mentor.get_full_name() or instance.batch.mentor.username) if instance.batch.mentor else None
        else:
            ret['batch_name'] = ""
            ret['batch_mentor_id'] = None
            ret['batch_mentor_name'] = None

        if instance.instructor:
            ret['instructor_name'] = instance.instructor.get_full_name() or instance.instructor.username
        elif instance.batch and instance.batch.instructor:
            ret['instructor_name'] = instance.batch.instructor.get_full_name() or instance.batch.instructor.username
        else:
            ret['instructor_name'] = ""

        try:
            records = list(instance.attendance_records.all())
            total_recs = len(records)
            present_recs = sum(1 for r in records if r.status in ('PRESENT', 'LATE'))
            total_duration = sum(getattr(r, 'duration_minutes', 0) for r in records)
            annotated_batch_count = getattr(instance, 'batch_student_count', None)
            if annotated_batch_count is not None:
                batch_count = annotated_batch_count
            else:
                batch_count = instance.batch.students.count() if instance.batch else 0
            # Students without a record are NOT_VERIFIED, not missing: the total is
            # the larger of the records and the eligible roster (attendance roster
            # rules: active students, no teachers/mentors/staff/protected accounts).
            # The eligible roster is a subset of the batch, so it is only computed
            # when it could exceed the records.
            eligible = 0
            if not (instance.batch_id and total_recs >= batch_count):
                from courses.services.attendance_outcome import display_roster
                eligible = len(display_roster(instance))
            ret['attendance_total_count'] = max(total_recs, eligible)
            ret['attendance_present_count'] = present_recs
            ret['attendance_avg_duration'] = round(total_duration / present_recs) if present_recs > 0 else 0
        except Exception:
            ret['attendance_total_count'] = 0
            ret['attendance_present_count'] = 0
            ret['attendance_avg_duration'] = 0

        # History list only: actual Zoom minutes and Zoom joiners still to identify.
        if 'conducted_minutes' in self.context:
            ret['conducted_minutes'] = self.context['conducted_minutes'].get(instance.id)
        if 'unmatched_counts' in self.context:
            ret['unmatched_count'] = self.context['unmatched_counts'].get(instance.id, 0)

        # LiveClassReport representation scoping
        report = getattr(instance, 'report', None)
        ret['has_report'] = bool(report)
        ret['report_visible_to_students'] = bool(report and report.is_visible_to_students)
        ret['min_attendance_percentage'] = instance.min_attendance_percentage
        default_pct = self.context.get('default_min_attendance_percentage')
        if default_pct is not None:
            ret['effective_min_attendance_percentage'] = default_pct
        else:
            ret['effective_min_attendance_percentage'] = instance.get_effective_min_attendance_percentage()
        if report:
            can_see_report = False
            if request and request.user and request.user.is_authenticated:
                user = request.user
                if user.is_superuser or user.is_staff:
                    can_see_report = True
                elif getattr(user, 'is_teacher', False) and (instance.instructor_id == user.id or (instance.batch and instance.batch.instructor_id == user.id)):
                    can_see_report = True
                elif (getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False)) and _teaches_live_class(user, instance):
                    can_see_report = True
                elif getattr(user, 'is_mentor', False) and instance.batch and instance.batch.mentor_id == user.id:
                    can_see_report = True
                elif report.is_visible_to_students:
                    can_see_report = True

            if can_see_report:
                ret['report'] = LiveClassReportSerializer(report).data
            else:
                ret['report'] = None
        else:
            ret['report'] = None

        # Students: recording permission is checked separately (live-class
        # recording-access endpoint). With HIDE_STUDENT_RECORDING_URLS on they
        # only learn whether a recording exists; staff/teachers/mentors unchanged.
        from courses.services.live_recording_access import hide_student_recording_urls, is_recording_manager
        ret['has_recording'] = bool((instance.recording_url or '').strip())
        viewer = getattr(request, 'user', None) if request else None
        if hide_student_recording_urls() and not is_recording_manager(viewer):
            ret['recording_url'] = None
            return ret

        rec_url = ret.get('recording_url')
        if rec_url and 'amazonaws.com' in rec_url and '?' not in rec_url:
            try:
                from courses.services.recording import ZoomRecordingService
                presigned = ZoomRecordingService.generate_presigned_download_url(rec_url)
                if presigned:
                    ret['recording_url'] = presigned
            except Exception:
                pass

        return ret


class LiveBatchSerializer(serializers.ModelSerializer):
    student_count = serializers.IntegerField(read_only=True, default=0)
    course_title = serializers.CharField(source='course.title', read_only=True)
    instructor_username = serializers.CharField(source='instructor.username', read_only=True, allow_null=True)
    instructor_name = serializers.SerializerMethodField()
    mentor_username = serializers.CharField(source='mentor.username', read_only=True, allow_null=True)
    mentor_name = serializers.SerializerMethodField()
    # Extra teachers of this batch (admin-managed); see courses.services.batch_teachers.
    substitute_teachers = serializers.PrimaryKeyRelatedField(
        many=True, required=False, queryset=User.objects.filter(is_active=True)
    )
    substitute_teacher_details = serializers.SerializerMethodField()

    class Meta:
        model = LiveBatch
        fields = [
            'id', 'course', 'course_title',
            'instructor', 'instructor_username', 'instructor_name',
            'mentor', 'mentor_username', 'mentor_name',
            'substitute_teachers', 'substitute_teacher_details',
            'batch_type', 'max_participants', 'student_count', 'created_at', 'updated_at'
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def get_instructor_name(self, obj):
        if obj.instructor:
            return obj.instructor.get_full_name() or obj.instructor.username
        return ""

    def get_mentor_name(self, obj):
        if obj.mentor:
            return obj.mentor.get_full_name() or obj.mentor.username
        return ""

    def get_substitute_teacher_details(self, obj):
        if not obj.pk:
            return []
        return [
            {"id": u.id, "name": u.get_full_name() or u.username, "username": u.username}
            for u in obj.substitute_teachers.all()
        ]

    def validate_substitute_teachers(self, value):
        not_teachers = [
            u.get_full_name() or u.username for u in value
            if not (getattr(u, 'is_teacher', False) or getattr(u, 'is_mentor', False))
        ]
        if not_teachers:
            raise serializers.ValidationError(
                f"Only teacher or mentor accounts can be substitute teachers: {', '.join(not_teachers)}."
            )
        return value

    def validate(self, attrs):
        import django.core.exceptions

        request = self.context.get('request')
        user = getattr(request, 'user', None)
        substitutes = attrs.pop('substitute_teachers', None)
        if substitutes is not None:
            if user and not (user.is_superuser or user.is_staff):
                raise serializers.ValidationError({"substitute_teachers": "Only an admin can change a batch's substitute teachers."})
            # The batch's own instructor is never also listed as its substitute.
            instructor = attrs.get('instructor', getattr(self.instance, 'instructor', None))
            substitutes = [u for u in dict.fromkeys(substitutes) if not instructor or u.pk != instructor.pk]

        # Phase 2: a non-admin teacher/mentor may only create/manage a batch
        # where THEY are the instructor -- has_object_permission never runs
        # for a brand-new object on POST, so this is the real gate for
        # "teachers/mentors can create their own sessions" without letting
        # one teacher create a batch on another's behalf.
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if user and not (user.is_superuser or user.is_staff):
            course = attrs.get('course') or getattr(self.instance, 'course', None)
            is_course_mentor = bool(
                course and getattr(user, 'is_mentor', False)
                and course.instructors.filter(user=user, role='MENTOR').exists()
            )
            is_batch_mentor = bool(self.instance and self.instance.mentor_id == user.id)
            instructor = attrs.get('instructor')
            if instructor is None and not self.instance:
                attrs['instructor'] = user
                if getattr(user, 'is_mentor', False) and not attrs.get('mentor'):
                    attrs['mentor'] = user
            elif instructor is not None and instructor != user and not is_course_mentor:
                raise serializers.ValidationError({"instructor": "You can only create/manage sessions for yourself."})
            elif self.instance and self.instance.instructor != user and not (is_batch_mentor or is_course_mentor):
                raise serializers.ValidationError({"instructor": "You can only manage your own batches."})

        # Handle validation for both create and update instances
        instance = self.instance or LiveBatch()
        for field, value in attrs.items():
            setattr(instance, field, value)
        try:
            instance.clean()
        except django.core.exceptions.ValidationError as e:
            raise serializers.ValidationError(e.message_dict if hasattr(e, 'message_dict') else e.messages)
        if substitutes is not None:
            attrs['substitute_teachers'] = substitutes
        return attrs


class LiveBatchStudentSerializer(serializers.ModelSerializer):
    student_username = serializers.CharField(source='student.username', read_only=True)
    purchase_status = serializers.CharField(source='purchase.status', read_only=True, allow_null=True)
    # Name and contact details are only returned to admins and the batch's
    # own instructor/mentor -- the GET /students/ action is also readable by
    # students of the batch, who must not see classmates' personal details
    # (they get None, exactly as before these fields existed).
    student_name = serializers.SerializerMethodField()
    student_email = serializers.SerializerMethodField()
    student_phone = serializers.SerializerMethodField()

    class Meta:
        model = LiveBatchStudent
        fields = [
            'id', 'batch', 'student', 'student_username', 'student_name',
            'student_email', 'student_phone',
            'purchase', 'purchase_status', 'created_at', 'updated_at',
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def _is_batch_staff(self, obj):
        request = self.context.get('request')
        user = getattr(request, 'user', None)
        if not user or not user.is_authenticated:
            return False
        if user.is_superuser or user.is_staff:
            return True
        if user.id in (obj.batch.instructor_id, obj.batch.mentor_id):
            return True
        from courses.services.batch_teachers import is_batch_substitute
        return is_batch_substitute(user, obj.batch)

    def get_student_name(self, obj):
        if not self._is_batch_staff(obj):
            return None
        return obj.student.get_full_name() or obj.student.username

    def get_student_email(self, obj):
        return obj.student.email if self._is_batch_staff(obj) else None

    def get_student_phone(self, obj):
        return getattr(obj.student, 'phone_number', None) if self._is_batch_staff(obj) else None


from .models import RecurrenceRule, TeacherAvailability, Attendance, AttendanceConfiguration


class RecurrenceRuleSerializer(serializers.ModelSerializer):
    class Meta:
        model = RecurrenceRule
        fields = ['id', 'frequency', 'weekdays', 'end_date', 'occurrence_count', 'created_by', 'created_at']
        read_only_fields = ['id', 'created_by', 'created_at']


class TeacherAvailabilitySerializer(serializers.ModelSerializer):
    day_of_week_display = serializers.CharField(source='get_day_of_week_display', read_only=True)
    # Explicitly required=False: the model FK itself is required (every row
    # must belong to someone), but a self-service teacher/mentor POST omits
    # `user` entirely and relies on validate()/perform_create() defaulting it
    # to the caller -- only an admin needs to pass it, to act on someone
    # else's behalf.
    user = serializers.PrimaryKeyRelatedField(queryset=User.objects.all(), required=False)

    class Meta:
        model = TeacherAvailability
        fields = ['id', 'user', 'day_of_week', 'day_of_week_display', 'start_time', 'end_time', 'is_active', 'created_at', 'updated_at']
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate(self, attrs):
        import django.core.exceptions

        request = self.context.get('request')
        acting_user = getattr(request, 'user', None)
        target_user = attrs.get('user') or getattr(self.instance, 'user', None) or acting_user
        if acting_user and not (acting_user.is_superuser or acting_user.is_staff) and target_user != acting_user:
            raise serializers.ValidationError({"user": "You can only manage your own availability."})

        instance = self.instance or TeacherAvailability(user=target_user)
        for field, value in attrs.items():
            setattr(instance, field, value)
        try:
            instance.clean()
        except django.core.exceptions.ValidationError as e:
            raise serializers.ValidationError(e.message_dict if hasattr(e, 'message_dict') else e.messages)
        return attrs


class AttendanceConfigurationSerializer(serializers.ModelSerializer):
    updated_by_name = serializers.SerializerMethodField(read_only=True)

    class Meta:
        model = AttendanceConfiguration
        fields = [
            'id',
            'default_min_attendance_percentage',
            'late_after_minutes',
            'finalize_after_minutes',
            'updated_at',
            'updated_by',
            'updated_by_name'
        ]
        read_only_fields = ['id', 'updated_at', 'updated_by', 'updated_by_name']

    def get_updated_by_name(self, obj):
        if obj.updated_by:
            name = f"{obj.updated_by.first_name} {obj.updated_by.last_name}".strip()
            return name or obj.updated_by.username
        return None

    def validate_default_min_attendance_percentage(self, value):
        if value is None or value < 1 or value > 100:
            raise serializers.ValidationError("Percentage must be an integer between 1 and 100.")
        return value

    def validate_finalize_after_minutes(self, value):
        if value is None or value < 0 or value > 1440:
            raise serializers.ValidationError("Finalize after must be between 0 and 1440 minutes.")
        return value

    def validate_late_after_minutes(self, value):
        if value is None or value < 0 or value > 240:
            raise serializers.ValidationError("Late after must be between 0 (off) and 240 minutes.")
        return value


class AttendanceSerializer(serializers.ModelSerializer):
    student_name = serializers.SerializerMethodField()
    attendance_percentage = serializers.SerializerMethodField()
    suggested_status = serializers.SerializerMethodField()

    class Meta:
        model = Attendance
        fields = [
            'id', 'live_class', 'student', 'student_name', 'status',
            'duration_minutes', 'joined_at', 'left_at', 'marked_by',
            'marked_at', 'notes', 'attendance_percentage', 'suggested_status'
        ]
        read_only_fields = [
            'id', 'live_class', 'marked_by', 'marked_at', 'joined_at',
            'left_at', 'attendance_percentage', 'suggested_status'
        ]

    def _get_metrics(self, obj):
        if not hasattr(obj, '_cached_metrics'):
            # Same attended-time rule the automatic classifier uses (Zoom session
            # union, or the admin's manual duration), so suggested_status here
            # always matches what the system would store.
            from courses.services.attendance_classification import attended_seconds
            obj._cached_metrics = obj.live_class.calculate_attendance_metrics(attended_seconds(obj))
        return obj._cached_metrics

    def get_attendance_percentage(self, obj):
        return self._get_metrics(obj)["attendance_percentage"]

    def get_suggested_status(self, obj):
        from courses.services.attendance_outcome import suggested_status
        return suggested_status(obj, self._get_metrics(obj))

    def to_representation(self, instance):
        # `status` is the outcome to display (an unconfirmed legacy ABSENT is
        # NOT_VERIFIED); `recorded_status` is the stored value, never changed here.
        from courses.services.attendance_outcome import display_status
        data = super().to_representation(instance)
        data['recorded_status'] = instance.status
        data['status'] = display_status(instance)
        return data

    def get_student_name(self, obj):
        name = f"{obj.student.first_name} {obj.student.last_name}".strip()
        return name or obj.student.username

    def validate_status(self, value):
        if value not in Attendance.MANUAL_STATUSES:
            raise serializers.ValidationError("Choose PRESENT, LATE, ABSENT or EXCUSED.")
        return value

    def validate_student(self, value):
        live_class = self.context.get('live_class')
        if live_class and live_class.batch:
            from .models import LiveBatchStudent
            if not LiveBatchStudent.objects.filter(batch=live_class.batch, student=value).exists():
                raise serializers.ValidationError("This student is not assigned to this class's batch.")
        return value


# =============================================================================
# Phase 4.2: learner-facing assessment serializers.
#
# Every serializer below is a deliberate field WHITELIST (explicit
# `fields = [...]`), never `fields = '__all__'` -- so a field added to
# Question/QuestionOption in a later phase can't leak to a learner just
# because nobody remembered to exclude it. is_correct never appears here.
# =============================================================================

class SafeQuestionOptionSerializer(serializers.ModelSerializer):
    class Meta:
        model = QuestionOption
        fields = ['id', 'option_text', 'order']


class SafeQuestionSerializer(serializers.ModelSerializer):
    options = SafeQuestionOptionSerializer(many=True, read_only=True)

    class Meta:
        model = Question
        fields = ['id', 'question_text', 'question_type', 'order', 'marks', 'is_required', 'options']


class SafeAssessmentSerializer(serializers.ModelSerializer):
    """Assessment metadata safe to show a student before/while attempting
    it -- passing_percentage/max_attempts/time_limit_minutes are the
    syllabus, not the answer key, so they're fine to expose."""
    class Meta:
        model = Assessment
        fields = ['id', 'title', 'description', 'instructions', 'passing_percentage', 'max_attempts', 'time_limit_minutes']


class AssessmentAttemptListSerializer(serializers.ModelSerializer):
    """For GET /assessment-attempts/my/ -- attempt history, no question data."""
    assessment_id = serializers.IntegerField(source='assessment.id', read_only=True)
    assessment_title = serializers.CharField(source='assessment.title', read_only=True)
    can_review = serializers.SerializerMethodField()

    class Meta:
        model = AssessmentAttempt
        fields = [
            'id', 'assessment_id', 'assessment_title', 'attempt_number', 'status',
            'started_at', 'submitted_at', 'score', 'percentage', 'passed', 'can_review',
        ]

    def get_can_review(self, obj):
        # Phase 4.4: matches _serialize_finished_attempt's own gate in
        # courses/views.py -- a SUBMITTED or TIMED_OUT attempt can be
        # reviewed (GET .../<id>/ already returns the review payload for
        # both), an IN_PROGRESS one cannot.
        return obj.status in (AssessmentAttempt.Status.SUBMITTED, AssessmentAttempt.Status.TIMED_OUT)


class ReviewQuestionOptionSerializer(serializers.ModelSerializer):
    """
    Phase 4.4 CORRECTION. ONLY ever used for a SUBMITTED attempt's review
    (never for an IN_PROGRESS one -- SafeQuestionOptionSerializer, which
    has no correctness field at all, is used there). Built over
    AssessmentAnswerOptionSnapshot, NOT the live QuestionOption --
    `option_text`/`order` are this snapshot row's own frozen columns
    (copied from the option at submission time, so a later edit to
    QuestionOption.option_text can't change what a student's historical
    review shows), and `is_correct_answer` is sourced from the snapshot's
    frozen `was_correct`, never from live QuestionOption.is_correct. `id`
    is the underlying option's real id (via `option_id`) purely so the
    frontend can match this row against `selected_option_ids` -- no other
    field here is ever read from the live `option` relation.
    """
    id = serializers.IntegerField(source='option_id', read_only=True)
    is_correct_answer = serializers.BooleanField(source='was_correct', read_only=True)

    class Meta:
        model = AssessmentAnswerOptionSnapshot
        fields = ['id', 'option_text', 'order', 'is_correct_answer']


class CertificateSerializer(serializers.ModelSerializer):
    """
    Phase 4.6. Owner-facing -- returned only from endpoints already
    scoped to `student=request.user` (see CertificateViewSet). Explicit
    whitelist, matching every other learner-facing serializer in this
    module: course_id/course_title are included for convenience (avoids
    a second round-trip to resolve which course this certificate is
    for), but nothing assessment-derived (no score/marks/percentage --
    Phase 4.6 Section 6 explicitly prohibits inventing those on a
    certificate) is ever included here.
    """
    course_id = serializers.IntegerField(source='course.id', read_only=True)

    class Meta:
        model = Certificate
        fields = [
            'id', 'course_id', 'verification_id',
            'learner_name_snapshot', 'course_title_snapshot', 'issued_at',
        ]
        read_only_fields = fields


class AdminCertificateSerializer(CertificateSerializer):
    """
    Admin Dashboard Completion gap fix. CertificateViewSet has no
    admin-wide list/retrieve (every action is hard-scoped to
    student=request.user) -- this is the admin-facing surface, mirroring
    finance/serializers.py's AdminInvoiceSerializer(MyInvoiceSerializer)
    exact shape: extends the owner-facing serializer unchanged, adding
    only WHOSE certificate this is (the entire point of admin
    inspection), still nothing assessment-derived.
    """
    student = serializers.SerializerMethodField()

    class Meta(CertificateSerializer.Meta):
        fields = CertificateSerializer.Meta.fields + ['student', 'is_active', 'status_changed_at']
        read_only_fields = fields

    def get_student(self, obj):
        return {'id': obj.student_id, 'username': obj.student.username}


class PublicCertificateVerificationSerializer(serializers.ModelSerializer):
    """
    Phase 4.6. The PUBLIC, unauthenticated verification response --
    deliberately a much narrower whitelist than CertificateSerializer:
    no `id` (the internal DB pk), no `course_id`, no way to reach the
    owning student's account at all. Only what's needed to establish
    "yes, this is a real, valid certificate, issued to this name for
    this course, on this date" -- exactly Phase 4.6 Section 9's list,
    nothing more.
    """
    class Meta:
        model = Certificate
        fields = ['verification_id', 'learner_name_snapshot', 'course_title_snapshot', 'issued_at']
        read_only_fields = fields


class CertificateTemplateSerializer(serializers.ModelSerializer):
    course_title = serializers.CharField(source='course.title', read_only=True)

    class Meta:
        model = CertificateTemplate
        fields = [
            'id', 'course', 'course_title', 'title', 'institute_name', 'institute_tagline',
            'presentation_line', 'description_text', 'theme', 'border_style',
            'signatory1_name', 'signatory1_title', 'signatory1_signature', 'signatory1_font',
            'signatory2_name', 'signatory2_title', 'signatory2_signature', 'signatory2_font',
            'logo_url', 'logo_size', 'secondary_logo_url', 'secondary_logo_size',
            'watermark_url', 'watermark_opacity',
            'seal_type', 'seal_url', 'seal_text',
            'name_font_style', 'title_font_size', 'custom_gold_color',
            'show_qr', 'show_verification_id', 'show_issue_date',
            'created_at', 'updated_at'
        ]
        read_only_fields = ['id', 'created_at', 'updated_at']

    def validate(self, attrs):
        from .services.certificate_design import CHOICES, COLOR_RE, IMAGE_FIELDS, image_problem
        errors = {}
        for field, allowed in CHOICES.items():
            if field in attrs and attrs[field] not in allowed:
                errors[field] = 'Choose one of the listed options.'
        for field in IMAGE_FIELDS:
            problem = image_problem(attrs.get(field))
            if problem:
                errors[field] = problem
        if 'custom_gold_color' in attrs and not COLOR_RE.match(attrs['custom_gold_color'] or ''):
            errors['custom_gold_color'] = 'Use a colour like #A4802F.'
        if 'watermark_opacity' in attrs and not (0 <= (attrs['watermark_opacity'] or 0) <= 0.3):
            errors['watermark_opacity'] = 'Use a strength between 0 and 0.3.'
        if errors:
            raise serializers.ValidationError(errors)
        return attrs



# =============================================================================
# Phase 4.7: Assignments & Grading.
# =============================================================================

def _serialize_assignment_summary_for_student(assignment, submissions):
    """
    Mirrors _serialize_assessment_summary_for_student's exact shape and
    reasoning: a safe per-assignment summary derived only from THIS
    student's own submissions (already scoped to student=request.user by
    the caller -- see CourseViewSet.get_serializer_context), one query
    total for the whole request. `submissions` is this student's own
    AssignmentSubmission rows for this assignment, any order.
    """
    latest = max(submissions, key=lambda s: s.attempt_number) if submissions else None
    return {
        "id": assignment.id,
        "title": assignment.title,
        "max_marks": assignment.max_marks,
        "status": latest.status if latest else "NOT_SUBMITTED",
        "attempt_number": latest.attempt_number if latest else None,
        "submission_id": latest.id if latest else None,
        "marks_awarded": latest.marks_awarded if latest else None,
        "feedback": latest.feedback if (latest and latest.status != AssignmentSubmission.Status.SUBMITTED) else "",
    }


class AssignmentSerializer(serializers.ModelSerializer):
    """Safe fields only -- used for the learner-facing detail/submit
    screen. Matches SafeAssessmentSerializer's exact whitelist philosophy."""
    class Meta:
        model = Assignment
        fields = ['id', 'title', 'description', 'max_marks', 'order']
        read_only_fields = fields


class AdminAssignmentSerializer(serializers.ModelSerializer):
    """
    Admin Dashboard Completion gap fix. AssignmentViewSet has no
    list/create/update/destroy at all (student-facing retrieve/submit
    only, per this model's own established design -- authoring stays
    Django-admin-only, mirroring Assessment) -- there was no way for an
    admin/teacher to see "every assignment across every course" or spot
    which ones have ungraded submissions waiting, without already
    knowing a specific assignment_id to query AssignmentSubmissionViewSet.
    by_assignment. This is purely a read-only aggregate view over
    already-existing data -- course/module context plus a submission
    count annotated in the view's queryset (never computed here), no new
    grading logic, no change to how grading itself works.
    """
    course_id = serializers.IntegerField(source='module.course.id', read_only=True)
    course_title = serializers.CharField(source='module.course.title', read_only=True)
    module_id = serializers.IntegerField(source='module.id', read_only=True)
    module_title = serializers.CharField(source='module.title', read_only=True)
    pending_submission_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Assignment
        fields = [
            'id', 'title', 'course_id', 'course_title', 'module_id', 'module_title',
            'max_marks', 'order', 'is_published', 'pending_submission_count',
        ]
        read_only_fields = fields


class AssignmentSubmissionSerializer(serializers.ModelSerializer):
    """
    Used for both the student's own view of their submission(s) and the
    teacher/admin grading queue -- exposing the student's own name/email
    back to themselves is not a security concern (CourseInstructorSerializer's
    get_user_name is the exact same pattern), and a teacher legitimately
    needs to know WHOSE submission they're grading. Ownership/authorization
    itself is enforced entirely at the view/queryset layer, never here.
    """
    student_name = serializers.SerializerMethodField()
    student_email = serializers.EmailField(source='student.email', read_only=True)
    assignment_title = serializers.CharField(source='assignment.title', read_only=True)
    max_marks = serializers.DecimalField(source='assignment.max_marks', max_digits=6, decimal_places=2, read_only=True)

    class Meta:
        model = AssignmentSubmission
        fields = [
            'id', 'assignment', 'assignment_title', 'max_marks',
            'student', 'student_name', 'student_email',
            'attempt_number', 'status', 'content', 'submitted_file',
            'marks_awarded', 'feedback', 'graded_by', 'graded_at',
            'submitted_at', 'updated_at',
        ]
        read_only_fields = fields

    def get_student_name(self, obj):
        name = f"{obj.student.first_name} {obj.student.last_name}".strip()
        return name or obj.student.username


class VideoProtectionSettingSerializer(serializers.ModelSerializer):
    """
    Serializer for global video protection configuration.
    Validates position interval bounds (5 to 300 seconds).
    """
    updated_by_username = serializers.ReadOnlyField(source='updated_by.username')

    class Meta:
        model = VideoProtectionSetting
        fields = [
            'id',
            'watermark_enabled',
            'download_enabled',
            'screen_capture_protection_enabled',
            'moving_watermark_enabled',
            'watermark_position_interval',
            'updated_at',
            'updated_by',
            'updated_by_username',
        ]
        read_only_fields = ['id', 'updated_at', 'updated_by', 'updated_by_username']

    def validate_watermark_position_interval(self, value):
        if value < 5 or value > 300:
            raise serializers.ValidationError("Watermark position interval must be between 5 and 300 seconds.")
        return value

