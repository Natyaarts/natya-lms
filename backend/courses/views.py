import logging
from django.views.decorators.csrf import csrf_exempt

logger = logging.getLogger(__name__)
from django.utils.decorators import method_decorator
from django.conf import settings
from rest_framework import viewsets, permissions, status as drf_status
from rest_framework.views import APIView
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.exceptions import PermissionDenied as DRFPermissionDenied
from .models import Course, Module, ModuleMaterial, VideoLesson, Enrollment, LessonProgress, LiveClass, LiveBatch, LiveBatchStudent, LiveClassReport, TranslatedAudio, CourseInstructor, RecurrenceRule, TeacherAvailability, Attendance, VideoProtectionSetting
from .services.batch_teachers import teaches_live_class
from .serializers import CourseSerializer, CourseListSerializer, ModuleSerializer, VideoLessonSerializer, LessonProgressSerializer, LiveClassSerializer, LiveClassReportSerializer, LiveBatchSerializer, LiveBatchStudentSerializer, TranslatedAudioSerializer, TranslatedAudioUploadSerializer, CourseInstructorSerializer, RecurrenceRuleSerializer, TeacherAvailabilitySerializer, AttendanceSerializer, VideoProtectionSettingSerializer, AttendanceConfigurationSerializer
from users.permissions import IsSuperAdminOrTeacherOrReadOnly  # noqa: F401 -- retained for any other reuse; Course/Module/Lesson now use IsSuperAdminOrCourseInstructorOrReadOnly below


class IsSuperAdminOrCourseInstructorOrReadOnly(permissions.BasePermission):
    """
    Phase 1: replaces IsSuperAdminOrTeacherOrReadOnly on Course/Module/
    VideoLesson so a teacher can only manage courses they are actually
    assigned to via CourseInstructor -- not every course in the system
    (the old class had no has_object_permission at all, so any is_teacher
    user could previously write to any course).

    Mentors are deliberately NOT granted write access here even if they
    hold a CourseInstructor row -- "should NOT automatically receive full
    teacher permissions" (see ARCHITECTURE_PROPOSAL.md Phase 1). Only
    TEACHER/ASSISTANT roles grant write access; MENTOR is read-only.

    Backward compatibility: a legacy teacher who predates CourseInstructor
    and only has the old "enrolled in their own course" relationship still
    gets write access via a fallback check, so no existing teacher account
    loses access because of this change.
    """
    WRITE_ROLES = (CourseInstructor.InstructorRole.TEACHER, CourseInstructor.InstructorRole.ASSISTANT)

    def has_permission(self, request, view):
        if request.method in permissions.SAFE_METHODS:
            return True
        if not (request.user and request.user.is_authenticated):
            return False
        if request.user.is_superuser or request.user.is_staff:
            return True
        # List-level create still requires an is_teacher account (matches
        # existing admin/courses/new UI gating); object-level checks below
        # narrow further to the actual assigned course for update/delete.
        return bool(getattr(request.user, 'is_teacher', False))

    def has_object_permission(self, request, view, obj):
        if request.method in permissions.SAFE_METHODS:
            return True
        user = request.user
        if user.is_superuser or user.is_staff:
            return True

        course = obj if isinstance(obj, Course) else getattr(obj, 'course', None)
        if course is None:
            course = getattr(getattr(obj, 'module', None), 'course', None)
        if course is None:
            return False

        if CourseInstructor.objects.filter(course=course, user=user, role__in=self.WRITE_ROLES).exists():
            return True

        # Legacy fallback for teachers not yet captured by a CourseInstructor
        # row (e.g. assigned before Phase 0's backfill ran).
        if getattr(user, 'is_teacher', False) and course.enrollments.filter(user=user).exists():
            return True

        return False


class IsSuperAdminOrCourseTeacherOrReadOnly(IsSuperAdminOrCourseInstructorOrReadOnly):
    """
    Stricter variant for Course-level writes (title/description/price/
    thumbnail/publish-status/delete): only the TEACHER role -- not
    ASSISTANT -- may edit course metadata. Assistants may still manage
    lesson/module/audio content (ModuleViewSet/VideoLessonViewSet keep
    using the base class with its wider WRITE_ROLES) but not the course's
    own settings. Everything else (superuser/staff bypass, legacy
    self-enrollment fallback, read access) is inherited unchanged.
    """
    WRITE_ROLES = (CourseInstructor.InstructorRole.TEACHER,)


class CourseViewSet(viewsets.ModelViewSet):
    queryset = Course.objects.all()
    serializer_class = CourseSerializer
    permission_classes = [IsSuperAdminOrCourseTeacherOrReadOnly]

    def get_serializer_class(self):
        if self.action == 'list':
            return CourseListSerializer
        return CourseSerializer

    def get_queryset(self):
        user = self.request.user
        if user.is_authenticated and (user.is_superuser or user.is_staff):
            qs = Course.objects.all()
        elif user.is_authenticated:
            from django.db.models import Q
            assigned_only = self.request.query_params.get('assigned_only') in ('true', '1')
            is_instructor_user = getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False)
            is_catalog_request = self.request.query_params.get('catalog') in ('true', '1')
            if assigned_only or (self.action == 'list' and is_instructor_user and not is_catalog_request):
                qs = Course.objects.filter(
                    Q(instructors__user=user) |
                    Q(live_batches__instructor=user) |
                    Q(live_batches__substitute_teachers=user) |
                    Q(live_batches__mentor=user) |
                    Q(enrollments__user=user)
                ).distinct()
            else:
                # Student catalog / listing or instructor catalog request:
                # Recorded courses: published recorded courses with published lesson content are public/discoverable.
                # Live courses: ONLY accessible if the student is assigned to a live batch or enrolled!
                # Instructors see live courses they instruct or mentor.
                public_recorded_q = Q(
                    course_type=Course.CourseType.RECORDED,
                    is_published=True,
                    modules__lessons__isnull=False
                )
                qs = Course.objects.filter(
                    public_recorded_q |
                    Q(course_type=Course.CourseType.LIVE, live_batches__students__student=user) |
                    Q(course_type=Course.CourseType.LIVE, live_batches__instructor=user) |
                    Q(course_type=Course.CourseType.LIVE, live_batches__substitute_teachers=user) |
                    Q(course_type=Course.CourseType.LIVE, live_batches__mentor=user) |
                    Q(enrollments__user=user) |
                    Q(instructors__user=user)
                ).distinct()
        else:
            # Anonymous users only see published RECORDED courses with actual lesson content
            from django.db.models import Q
            public_recorded_q = Q(
                course_type=Course.CourseType.RECORDED,
                is_published=True,
                modules__lessons__isnull=False
            )
            qs = Course.objects.filter(public_recorded_q).distinct()

        if self.action == 'list':
            from django.db.models import Prefetch
            if user.is_authenticated and (user.is_superuser or user.is_staff):
                qs = qs.prefetch_related(
                    Prefetch('modules', queryset=Module.objects.only('id', 'title', 'order', 'course_id')),
                )
            else:
                qs = qs.prefetch_related(
                    Prefetch('modules', queryset=Module.objects.only('id', 'title', 'order', 'course_id')),
                    Prefetch('modules__lessons', queryset=VideoLesson.objects.only('id', 'module_id')),
                )
        else:
            qs = qs.prefetch_related(
                'modules',
                'modules__lessons',
                'modules__lessons__translated_audios',
                'modules__assessments',
                'modules__assessments__questions',
                'modules__materials',
            )
        return qs

    def destroy(self, request, *args, **kwargs):
        instance = self.get_object()
        from django.db.models import ProtectedError
        try:
            # 1. Unlink nullable protected OrderItem rows (preserves order finance history without blocking course deletion)
            from orders.models import OrderItem
            OrderItem.objects.filter(course=instance).update(course=None)

            # 2. Clean up test certificates if any
            from courses.models import Certificate
            Certificate.objects.filter(course=instance).delete()

            # 3. Clean up announcement references
            from notifications.models import Announcement
            Announcement.objects.filter(course=instance).update(course=None)

            return super().destroy(request, *args, **kwargs)
        except ProtectedError:
            return Response(
                {"error": "Cannot delete this course because it has permanent financial ledger records. You can unpublish it instead."},
                status=drf_status.HTTP_400_BAD_REQUEST
            )
        except Exception as e:
            return Response(
                {"error": f"Failed to delete course: {str(e)}"},
                status=drf_status.HTTP_400_BAD_REQUEST
            )

    def get_serializer_context(self):
        """
        Course-content security follow-up (post-3.4.4): computed ONCE per
        request (list or detail, any number of courses/modules/lessons),
        not once per course/lesson -- ModuleSerializer reads this to decide
        whether to redact a course's lesson content. This is deliberately
        the only place that computes it; ModuleSerializer/VideoLessonSerializer
        never call the database themselves for this decision.
        """
        context = super().get_serializer_context()
        user = self.request.user
        if user.is_authenticated and (user.is_superuser or user.is_staff):
            context['bypass_content_lock'] = True
        else:
            from .services.access import accessible_course_ids_for_user, instructor_course_ids_for_user
            instructor_ids = instructor_course_ids_for_user(user)
            context['authoring_course_ids'] = instructor_ids
            context['course_content_full_access_ids'] = (
                accessible_course_ids_for_user(user) | instructor_ids
            )
            if self.action != 'list':
                # Study materials: lesson access, plus live-batch students
                # (not paused) and the course's batch teachers/mentors.
                from .services.materials import material_course_ids_for_user
                context['material_course_ids'] = material_course_ids_for_user(
                    user, content_access_ids=context['course_content_full_access_ids']
                )

        is_list_action = (self.action == 'list')

        if user.is_authenticated and not is_list_action:
            from collections import defaultdict
            from .models import AssessmentAttempt
            attempts_by_assessment = defaultdict(list)
            for attempt in AssessmentAttempt.objects.filter(student=user):
                attempts_by_assessment[attempt.assessment_id].append(attempt)
            context['student_attempts_by_assessment_id'] = attempts_by_assessment
        else:
            context['student_attempts_by_assessment_id'] = {}

        if user.is_authenticated and not (is_list_action and (user.is_superuser or user.is_staff)):
            from .models import LessonProgress
            context['completed_lesson_ids'] = set(
                LessonProgress.objects.filter(user=user, completed=True).values_list('lesson_id', flat=True)
            )
        else:
            context['completed_lesson_ids'] = set()

        if user.is_authenticated and not is_list_action:
            from collections import defaultdict
            from .models import AssignmentSubmission
            submissions_by_assignment = defaultdict(list)
            for submission in AssignmentSubmission.objects.filter(student=user):
                submissions_by_assignment[submission.assignment_id].append(submission)
            context['student_submissions_by_assignment_id'] = submissions_by_assignment
        else:
            context['student_submissions_by_assignment_id'] = {}
        return context

    @action(detail=False, methods=['get'], permission_classes=[permissions.IsAuthenticated])
    def my_courses(self, request):
        # RBAC fix: this previously allowed AllowAny and silently fell back
        # to get_user_model().objects.first() for anonymous requests, which
        # returned a real (usually the earliest-created) user's accessible
        # courses and progress to anyone with no authentication at all.
        # Authentication is now required; there is no fallback user.
        user = request.user

        # Phase 3.4.4: was Enrollment-only; now also includes courses
        # granted by a currently-valid Subscription, via the same
        # centralized helper the `progress` action uses -- e.g. lets
        # CheckoutButton's existing "already have access -> show 'Go to
        # Course Dashboard'" check (it reads this exact endpoint) correctly
        # recognize subscription-covered courses too, with no frontend
        # change needed.
        from .services.access import accessible_course_ids_for_user
        accessible_courses = Course.objects.filter(
            id__in=accessible_course_ids_for_user(user)
        ).prefetch_related('modules__materials')
        serializer = self.get_serializer(accessible_courses, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=['get'], url_path='paused', permission_classes=[permissions.IsAuthenticated])
    def paused(self, request):
        """
        The courses whose access an admin has paused for the requesting user
        (CourseAccessPause), so the website/app can show the "paused" message
        instead of the course simply disappearing from My Learning.
        """
        from .models import CourseAccessPause
        from .services.course_pause import PAUSED_CODE, PAUSED_MESSAGE
        pauses = (
            CourseAccessPause.objects.filter(student=request.user, resumed_at__isnull=True)
            .select_related('course')
            .order_by('course__title', 'id')
        )
        data = []
        for p in pauses:
            thumb = None
            if p.course.thumbnail:
                try:
                    thumb = request.build_absolute_uri(p.course.thumbnail.url)
                except Exception:
                    thumb = None
            data.append({
                "course_id": p.course_id,
                "course_title": p.course.title,
                "thumbnail": thumb,
                "paused_at": p.paused_at,
                "message": PAUSED_MESSAGE,
                "code": PAUSED_CODE,
            })
        return Response(data)

    @action(detail=True, methods=['get', 'post'], url_path='instructors')
    def instructors(self, request, pk=None):
        """
        GET: list instructors assigned to this course (any authenticated
        user who can already see the course -- i.e. get_object() succeeds).
        POST: assign an instructor -- admin/staff only. Backend-enforced;
        the frontend hiding the "Add Instructor" button is not security.
        """
        course = self.get_object()

        if request.method == 'GET':
            qs = CourseInstructor.objects.filter(course=course).select_related('user')
            serializer = CourseInstructorSerializer(qs, many=True)
            return Response(serializer.data)

        # POST
        if not (request.user.is_superuser or request.user.is_staff):
            return Response(
                {"detail": "Only admins can assign course instructors."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        # request.data may be a QueryDict (form/multipart POST); spreading it
        # with ** wraps every value in a list ("['MENTOR']" is not a valid
        # choice"). .copy() preserves single-value semantics for both
        # QueryDict and plain dict (JSON) request bodies.
        data = request.data.copy()
        data['course'] = course.id
        serializer = CourseInstructorSerializer(data=data)
        serializer.is_valid(raise_exception=True)

        from django.db import transaction
        with transaction.atomic():
            if serializer.validated_data.get('is_primary'):
                CourseInstructor.objects.filter(course=course, is_primary=True).update(is_primary=False)
            instance = serializer.save(course=course)

        # Phase 3.9: audit trail for course-instructor assignment (affects
        # both access and, via is_primary/commission_rate, revenue
        # attribution -- see finance/services.py). Never blocks the
        # assignment itself if logging somehow fails (AdminAuditLog.record
        # never raises).
        from users.models import AdminAuditLog
        AdminAuditLog.record(
            actor=request.user, action='COURSE_INSTRUCTOR_ASSIGNED', target_type='CourseInstructor', target_id=instance.id,
            description=f"Assigned {instance.user.username} as {instance.role} on course #{course.id} ({course.title}).",
            metadata={'course_id': course.id, 'user_id': instance.user_id, 'role': instance.role, 'is_primary': instance.is_primary},
        )

        return Response(CourseInstructorSerializer(instance).data, status=drf_status.HTTP_201_CREATED)

    @action(detail=True, methods=['delete'], url_path=r'instructors/(?P<instructor_id>[^/.]+)')
    def remove_instructor(self, request, pk=None, instructor_id=None):
        course = self.get_object()
        if not (request.user.is_superuser or request.user.is_staff):
            return Response(
                {"detail": "Only admins can remove course instructors."},
                status=drf_status.HTTP_403_FORBIDDEN
            )
        try:
            ci = CourseInstructor.objects.get(pk=instructor_id, course=course)
        except (CourseInstructor.DoesNotExist, ValueError):
            return Response({"error": "Instructor assignment not found for this course."}, status=drf_status.HTTP_404_NOT_FOUND)

        removed_user_id, removed_role = ci.user_id, ci.role
        ci.delete()

        from users.models import AdminAuditLog
        AdminAuditLog.record(
            actor=request.user, action='COURSE_INSTRUCTOR_REMOVED', target_type='CourseInstructor', target_id=instructor_id,
            description=f"Removed instructor assignment (user #{removed_user_id}, role={removed_role}) from course #{course.id} ({course.title}).",
            metadata={'course_id': course.id, 'user_id': removed_user_id, 'role': removed_role},
        )

        return Response(status=drf_status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['get'], url_path='students')
    def students(self, request, pk=None):
        """
        GET: return only students actually assigned/enrolled in this course
        (or a specific batch_id within this course), deduplicated across
        recorded Enrollment and LiveBatchStudent relationships.
        """
        course = self.get_object()
        user = request.user
        is_admin = bool(user.is_superuser or user.is_staff)
        is_course_instructor = (
            getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False)
        ) and (
            CourseInstructor.objects.filter(course=course, user=user).exists()
            or LiveBatch.objects.filter(course=course).filter(Q(instructor=user) | Q(mentor=user)).exists()
        )
        if not (is_admin or is_course_instructor):
            return Response(
                {"detail": "Only administrators or course instructors can view assigned students."},
                status=drf_status.HTTP_403_FORBIDDEN,
            )

        batch_id_param = request.query_params.get('batch_id')
        selected_batch = None
        if batch_id_param not in (None, ''):
            try:
                batch_id_int = int(batch_id_param)
            except (TypeError, ValueError):
                return Response({"error": "Invalid batch_id."}, status=drf_status.HTTP_400_BAD_REQUEST)
            selected_batch = LiveBatch.objects.filter(id=batch_id_int, course=course).first()
            if not selected_batch:
                return Response({"error": "Batch not found for this course."}, status=drf_status.HTTP_404_NOT_FOUND)

        students_by_id = {}

        def _register_student(student_obj, source_label, batch_id=None):
            if not student_obj:
                return
            sid = student_obj.id
            if sid not in students_by_id:
                full_name = f"{getattr(student_obj, 'first_name', '') or ''} {getattr(student_obj, 'last_name', '') or ''}".strip()
                students_by_id[sid] = {
                    "id": sid,
                    "name": full_name or student_obj.username,
                    "username": student_obj.username,
                    "email": getattr(student_obj, 'email', '') or '',
                    "phone_number": getattr(student_obj, 'phone_number', '') or '',
                    "assignment_sources": [],
                    "batch_ids": [],
                }
            entry = students_by_id[sid]
            if source_label not in entry["assignment_sources"]:
                entry["assignment_sources"].append(source_label)
            if batch_id is not None and batch_id not in entry["batch_ids"]:
                entry["batch_ids"].append(batch_id)

        if selected_batch is not None:
            batch_rows = LiveBatchStudent.objects.filter(batch=selected_batch).select_related('student')
            for row in batch_rows:
                _register_student(row.student, "LIVE_BATCH", batch_id=row.batch_id)
        else:
            enrollment_rows = Enrollment.objects.filter(course=course).select_related('user')
            for enr in enrollment_rows:
                _register_student(enr.user, "COURSE_ENROLLMENT")

            batch_rows = LiveBatchStudent.objects.filter(batch__course=course).select_related('student')
            for row in batch_rows:
                _register_student(row.student, "LIVE_BATCH", batch_id=row.batch_id)

        students_list = sorted(students_by_id.values(), key=lambda s: (s["name"].lower(), s["id"]))
        for s in students_list:
            s["batch_ids"].sort()

        # Admins: each student's temporary pause for this course (the "Access"
        # switch on the course page), in one query. Teachers don't get the
        # pause details -- pausing is admin-only and the reason is admin-only.
        if is_admin:
            from courses.services.course_pause import active_pauses_by_student, admin_pause_state
            pauses = active_pauses_by_student(course.id, students_by_id.keys())
            for s in students_list:
                s.update(admin_pause_state(pauses.get(s["id"])))

        course_batches = [
            {
                "id": b.id,
                "batch_type": b.batch_type,
                "instructor_name": (
                    f"{b.instructor.first_name} {b.instructor.last_name}".strip() or b.instructor.username
                    if b.instructor else None
                ),
            }
            for b in LiveBatch.objects.filter(course=course).select_related('instructor').order_by('id')
        ]

        return Response({
            "course_id": course.id,
            "batch_id": selected_batch.id if selected_batch else None,
            "count": len(students_list),
            "students": students_list,
            "batches": course_batches,
        })

class ModuleViewSet(viewsets.ModelViewSet):
    """
    Course-content security follow-up (post-3.4.4): this viewset's GET
    (list/retrieve) was previously fully unrestricted for ANY request --
    IsSuperAdminOrCourseInstructorOrReadOnly's has_permission() returns
    True unconditionally for SAFE_METHODS, and there was no get_queryset()
    override at all, so no filtering or even authentication was applied.
    Confirmed via a repo-wide frontend search that nothing legitimate
    reads through this endpoint (the admin course editor and the student
    learn page both read course/module/lesson data exclusively via the
    nested CourseSerializer response from CourseViewSet; this viewset is
    only ever POSTed/PATCHed to for authoring) -- so restricting GET to
    authoring access closes the gap with no known regression. Writes are
    unaffected: permission_classes below is untouched, and get_queryset()
    still includes every course a legitimate instructor (or the legacy
    self-enrolled-teacher fallback) is assigned to, so PATCH/DELETE via
    get_object() continues to work exactly as before for them.
    """
    queryset = Module.objects.all()
    serializer_class = ModuleSerializer
    permission_classes = [IsSuperAdminOrCourseInstructorOrReadOnly]

    def get_queryset(self):
        user = self.request.user
        if user.is_authenticated and (user.is_superuser or user.is_staff):
            return Module.objects.all()
        if not user.is_authenticated:
            return Module.objects.none()
        from .services.access import instructor_course_ids_for_user
        return Module.objects.filter(course_id__in=instructor_course_ids_for_user(user))

    def get_serializer_context(self):
        # Anyone reaching the serializer here already passed the
        # authoring-only queryset above -- always full content, no
        # per-course lock decision needed (unlike CourseViewSet, which
        # serves both owners and non-owners from the same queryset).
        context = super().get_serializer_context()
        context['bypass_content_lock'] = True
        return context

class ModuleMaterialViewSet(viewsets.GenericViewSet):
    """
    Study materials (PDFs, pictures, documents, audio) inside a course module.

    POST   /api/courses/materials/             multipart: module, file, title (optional)
    PATCH  /api/courses/materials/<id>/        {"title": "..."}  (rename only)
    DELETE /api/courses/materials/<id>/
    GET    /api/courses/materials/<id>/open/   ?download=1 -> {"url", "expires_in", "file_name"}

    Upload/rename/delete: admins and that course's teachers/mentors
    (services.materials.can_manage_course_materials). Open: those, plus
    students with access to the course (same rule as its lessons, and live
    batch students unless paused). The file itself is private; `open` returns
    a link that expires after 15 minutes. Listing happens through the course
    page (ModuleSerializer.materials) -- there is no list endpoint here.
    """
    permission_classes = [permissions.IsAuthenticated]
    queryset = ModuleMaterial.objects.select_related('module')

    def get_parsers(self):
        from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
        return [MultiPartParser(), FormParser(), JSONParser()]

    def _material_or_404(self, pk):
        from django.http import Http404
        try:
            return ModuleMaterial.objects.select_related('module__course').get(pk=pk)
        except (ModuleMaterial.DoesNotExist, ValueError, TypeError):
            raise Http404

    def _require_manager(self, course_id):
        from .services.materials import can_manage_course_materials
        if not can_manage_course_materials(self.request.user, course_id):
            raise DRFPermissionDenied("Only admins and this course's teachers can change its study materials.")

    def create(self, request):
        import os
        import re
        from django.db.models import Max
        from .serializers import ModuleMaterialUploadSerializer, serialize_material
        from .services.materials import content_type_for

        serializer = ModuleMaterialUploadSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        module = serializer.validated_data['module']
        self._require_manager(module.course_id)

        upload = serializer.validated_data['file']
        # Original name, kept only for display and for the download's file name.
        file_name = re.sub(r'[\x00-\x1f\x7f]', '', os.path.basename(upload.name or '')).strip()[:255] or 'material'
        title = (serializer.validated_data.get('title') or '').strip() or os.path.splitext(file_name)[0].strip() or file_name
        next_order = (module.materials.aggregate(m=Max('order'))['m'] or 0) + 1

        material = ModuleMaterial(
            module=module,
            title=title[:255],
            file_name=file_name,
            file_size=upload.size or 0,
            content_type=content_type_for(file_name),
            order=next_order,
            uploaded_by=request.user,
        )
        material.file.save(file_name, upload, save=False)
        try:
            material.save()
        except Exception:
            material.file.delete(save=False)
            raise
        return Response(serialize_material(material), status=drf_status.HTTP_201_CREATED)

    def partial_update(self, request, pk=None):
        from .serializers import serialize_material
        material = self._material_or_404(pk)
        self._require_manager(material.module.course_id)
        title = str(request.data.get('title') or '').strip()
        if not title:
            return Response({'title': ['Enter a name for this file.']}, status=drf_status.HTTP_400_BAD_REQUEST)
        if len(title) > 255:
            return Response({'title': ['Keep the name under 255 characters.']}, status=drf_status.HTTP_400_BAD_REQUEST)
        material.title = title
        material.save(update_fields=['title'])
        return Response(serialize_material(material))

    def destroy(self, request, pk=None):
        material = self._material_or_404(pk)
        self._require_manager(material.module.course_id)
        material.delete()  # the stored file is removed after commit (models._remove_material_file)
        return Response(status=drf_status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['get'], url_path='open')
    def open(self, request, pk=None):
        from .services.course_pause import PAUSED_CODE, PAUSED_MESSAGE, is_course_paused
        from .services.materials import LINK_SECONDS, can_open_course_materials, material_link

        material = self._material_or_404(pk)
        course = material.module.course
        if not can_open_course_materials(request.user, course):
            if is_course_paused(request.user, course.id):
                return Response({'detail': PAUSED_MESSAGE, 'code': PAUSED_CODE}, status=drf_status.HTTP_403_FORBIDDEN)
            return Response(
                {'detail': 'You do not have access to this course\'s study materials.'},
                status=drf_status.HTTP_403_FORBIDDEN,
            )
        if not material.file:
            return Response({'detail': 'This file is no longer available.'}, status=drf_status.HTTP_404_NOT_FOUND)
        download = request.query_params.get('download') in ('1', 'true')
        return Response({
            'url': material_link(material, download=download, request=request),
            'expires_in': LINK_SECONDS,
            'file_name': material.file_name,
        })


class VideoLessonViewSet(viewsets.ModelViewSet):
    """
    Course-content security follow-up (post-3.4.4): same reasoning as
    ModuleViewSet above -- GET here was previously fully unrestricted
    (the pre-existing get_queryset() override read `request.user` but
    never actually used it, always returning every VideoLesson in the
    database regardless of auth or course publish state -- confirmed by
    reading the code before this change, not assumed). Restricted to
    authoring access for the default list/retrieve/write actions, with
    ONE deliberate exception: the `progress` action (used by ENROLLED/
    SUBSCRIBED STUDENTS, not instructors) needs get_object() to find ANY
    lesson -- its own body already calls user_has_course_access() to do
    the actual authorization (see the `progress` method below, unchanged
    by this edit) -- so it gets the unrestricted queryset, exactly as
    before.
    """
    queryset = VideoLesson.objects.all()
    serializer_class = VideoLessonSerializer
    permission_classes = [IsSuperAdminOrCourseInstructorOrReadOnly]

    def get_queryset(self):
        user = self.request.user
        if user.is_authenticated and (user.is_superuser or user.is_staff):
            return VideoLesson.objects.all()
        if self.action in ('progress', 'playback_auth'):
            return VideoLesson.objects.all()
        if not user.is_authenticated:
            return VideoLesson.objects.none()
        from .services.access import instructor_course_ids_for_user
        course_ids = instructor_course_ids_for_user(user)
        return VideoLesson.objects.filter(module__course_id__in=course_ids)

    def get_serializer_context(self):
        # Same reasoning as ModuleViewSet.get_serializer_context() -- the
        # queryset above is already the real gate for list/retrieve/write;
        # `progress` doesn't use VideoLessonSerializer at all, so this
        # flag is inert for it either way.
        context = super().get_serializer_context()
        context['bypass_content_lock'] = True
        return context

    @action(detail=False, methods=['post'], url_path='get-upload-url')
    def get_upload_url(self, request):
        """
        Generate a presigned S3 PUT URL for direct browser-to-S3 video uploads.
        Bypasses Cloudflare's 100 MB proxy cutoff and eliminates backend memory spikes.
        """
        user = request.user
        if not (user.is_authenticated and (user.is_superuser or user.is_staff or getattr(user, 'is_teacher', False))):
            return Response({'error': 'Permission denied.'}, status=drf_status.HTTP_403_FORBIDDEN)

        filename = request.data.get('filename')
        file_type = request.data.get('file_type', 'video/mp4')
        if not filename:
            return Response({'error': 'filename is required.'}, status=drf_status.HTTP_400_BAD_REQUEST)

        import os
        import re
        import uuid
        import boto3
        from botocore.config import Config
        from django.conf import settings

        ext = os.path.splitext(filename)[1].lower() or '.mp4'
        clean_name = re.sub(r'[^a-zA-Z0-9_\-\.]', '_', os.path.splitext(filename)[0])
        unique_filename = f"{uuid.uuid4().hex[:12]}_{clean_name}{ext}"
        s3_key = f"videos/lessons/{unique_filename}"

        bucket_name = settings.AWS_STORAGE_BUCKET_NAME
        if not bucket_name:
            return Response({'error': 'AWS S3 storage is not configured on this server.'}, status=drf_status.HTTP_500_INTERNAL_SERVER_ERROR)

        client_kwargs = {
            'region_name': getattr(settings, 'AWS_S3_REGION_NAME', 'ap-south-1') or 'ap-south-1',
            'config': Config(signature_version='s3v4')
        }
        if getattr(settings, 'AWS_ACCESS_KEY_ID', None) and getattr(settings, 'AWS_SECRET_ACCESS_KEY', None):
            client_kwargs['aws_access_key_id'] = settings.AWS_ACCESS_KEY_ID
            client_kwargs['aws_secret_access_key'] = settings.AWS_SECRET_ACCESS_KEY

        s3_client = boto3.client('s3', **client_kwargs)

        presigned_url = s3_client.generate_presigned_url(
            'put_object',
            Params={
                'Bucket': bucket_name,
                'Key': s3_key,
            },
            ExpiresIn=3600
        )

        # Attempt to auto-enable CORS for direct uploads if IAM permissions permit
        try:
            s3_client.put_bucket_cors(
                Bucket=bucket_name,
                CORSConfiguration={
                    'CORSRules': [
                        {
                            'AllowedHeaders': ['*'],
                            'AllowedMethods': ['GET', 'PUT', 'POST', 'HEAD'],
                            'AllowedOrigins': [
                                'https://academy.natyaarts.com',
                                'https://natya-lms.vercel.app',
                                'http://localhost:3000',
                                '*'
                            ],
                            'ExposeHeaders': ['ETag'],
                            'MaxAgeSeconds': 3000
                        }
                    ]
                }
            )
        except Exception:
            pass

        return Response({
            'upload_url': presigned_url,
            's3_key': s3_key,
            'file_name': unique_filename
        })

    @action(detail=True, methods=['post'])
    def generate_ai_audio(self, request, pk=None):
        from django.db import transaction
        from .tasks import generate_dubbed_audio_task
        from .models import TranslatedAudio

        lesson = self.get_object()

        if not lesson.transcript and not lesson.timed_transcript:
            return Response(
                {
                    "error": "Please fill in the 'Timing for Speaking' section (or a transcript) before generating AI Audio."
                },
                status=400,
            )

        target_languages_input = request.data.get('target_languages')
        if target_languages_input is not None:
            if not isinstance(target_languages_input, list):
                return Response({"error": "target_languages must be a list of language codes."}, status=400)

            from courses.services.ai_translator import LANGUAGE_MAP
            for lang in target_languages_input:
                if lang not in LANGUAGE_MAP:
                    return Response({"error": f"Unsupported language code: {lang}."}, status=400)

            target_languages = target_languages_input
        else:
            target_languages = ['hi', 'ta', 'ml']

        with transaction.atomic():
            # Lock TranslatedAudio records for this lesson to prevent concurrent requests
            existing_tracks = TranslatedAudio.objects.select_for_update().filter(
                lesson=lesson,
                language_code__in=target_languages
            )

            # Zombie Task Recovery
            # NOTE: TranslatedAudio does not have an updated_at or celery heartbeat.
            # This is a fallback stale detection using created_at, not true heartbeat monitoring.
            from django.conf import settings
            from django.utils import timezone
            from datetime import timedelta
            import logging

            logger = logging.getLogger(__name__)
            stale_hours = getattr(settings, 'AI_AUDIO_STALE_HOURS', 6)
            stale_threshold = timezone.now() - timedelta(hours=stale_hours)

            active_processing_langs = []
            for track in existing_tracks:
                if track.status == 'processing':
                    if track.created_at >= stale_threshold:
                        active_processing_langs.append(track.language_code)
                    else:
                        logger.warning(f"Found stale processing track for lesson {lesson.id} lang {track.language_code}. Allowing retry.")

            # If any requested language is actively processing, reject the duplicate run
            if active_processing_langs:
                return Response(
                    {"error": f"AI Audio generation is already in progress for languages: {active_processing_langs}."},
                    status=status.HTTP_400_BAD_REQUEST
                )

            langs_to_process = []
            for lang in target_languages:
                track = next((t for t in existing_tracks if t.language_code == lang), None)
                if track:
                    # Skip if completed
                    if track.status == 'completed':
                        continue
                    # Reset created_at if we are recovering a stale track
                    if track.status == 'processing':
                        track.created_at = timezone.now()
                    track.status = 'processing'
                    track.save()
                else:
                    TranslatedAudio.objects.create(
                        lesson=lesson,
                        language_code=lang,
                        status='processing'
                    )
                langs_to_process.append(lang)

            if not langs_to_process:
                return Response({"message": f"AI Audio tracks for '{lesson.title}' are already generated and completed."})

            # Enqueue Celery task
            generate_dubbed_audio_task.delay(lesson.id, target_languages=langs_to_process)

        return Response({"message": f"AI Audio generation started in background for '{lesson.title}'."})

    @action(detail=True, methods=['post'], url_path='audio')
    def upload_audio(self, request, pk=None):
        """
        Manual audio-track upload for a lesson (POST /api/courses/lessons/{id}/audio/).

        This is the primary, supported workflow for translated/dubbed lesson
        audio: the client produces the audio externally (AI service, human
        voice artist, studio, etc.) and uploads the resulting file here. The
        LMS does not generate or care how the audio was produced -- it just
        stores it against (lesson, language_code), replacing any existing
        track for that language rather than creating a duplicate.

        This never triggers the AI dubbing pipeline (generate_ai_audio /
        generate_dubbed_audio_task) -- that remains a separate, unrelated
        workflow kept only for backward compatibility.
        """
        lesson = self.get_object()

        upload_serializer = TranslatedAudioUploadSerializer(data=request.data)
        upload_serializer.is_valid(raise_exception=True)
        validated = upload_serializer.validated_data

        language_code = validated['language_code']
        language_name = validated['language_name']
        audio_file = validated['audio_file']

        audio_obj, created = TranslatedAudio.objects.get_or_create(
            lesson=lesson,
            language_code=language_code,
            defaults={'language_name': language_name, 'status': 'completed'}
        )

        if not created:
            # Replacing an existing track for this language: drop the old
            # file from storage before attaching the new one.
            if audio_obj.audio_file:
                try:
                    audio_obj.audio_file.delete(save=False)
                except Exception:
                    pass
            audio_obj.language_name = language_name

        audio_obj.audio_file = audio_file
        audio_obj.status = 'completed'  # No background processing for manual uploads.
        audio_obj.save()

        from .services.audio_duration import check_duration_mismatch
        duration_warning = check_duration_mismatch(lesson, audio_obj)

        response_data = TranslatedAudioSerializer(audio_obj).data
        if duration_warning:
            response_data['duration_warning'] = duration_warning

        return Response(
            response_data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK
        )

    @action(detail=True, methods=['delete'], url_path=r'audio/(?P<audio_id>[^/.]+)')
    def delete_audio(self, request, pk=None, audio_id=None):
        """Delete a single translated audio track (DELETE /api/courses/lessons/{id}/audio/{audio_id}/)."""
        lesson = self.get_object()
        try:
            audio_obj = TranslatedAudio.objects.get(pk=audio_id, lesson=lesson)
        except (TranslatedAudio.DoesNotExist, ValueError):
            return Response({"error": "Audio track not found for this lesson."}, status=status.HTTP_404_NOT_FOUND)

        if audio_obj.audio_file:
            try:
                audio_obj.audio_file.delete(save=False)
            except Exception:
                pass
        audio_obj.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['get', 'post', 'patch'], url_path='progress', permission_classes=[permissions.IsAuthenticated])
    def progress(self, request, pk=None):
        from django.utils import timezone

        lesson = self.get_object()
        user = request.user

        # Access control check: permanent Enrollment OR a currently-valid
        # Subscription covering this course (unless superuser). Phase
        # 3.4.4: was a raw Enrollment-only check; now goes through the
        # centralized helper so subscription access is additive here too,
        # without duplicating the subscription-validity logic.
        from .services.access import user_has_course_access
        has_access = user_has_course_access(user, lesson.module.course)
        if not has_access and not user.is_superuser:
            from .services.course_pause import is_course_paused, paused_response
            if is_course_paused(user, lesson.module.course_id):
                return paused_response()
            return Response({"detail": "You do not have access to this course's progress tracking."}, status=403)

        if request.method == 'GET':
            try:
                progress_obj = LessonProgress.objects.get(user=user, lesson=lesson)
                serializer = LessonProgressSerializer(progress_obj)
                return Response(serializer.data)
            except LessonProgress.DoesNotExist:
                # Return sensible default/empty progress response
                return Response({
                    "id": None,
                    "lesson": lesson.id,
                    "last_watched_position": 0.0,
                    "video_duration": 0.0,
                    "progress_percentage": 0.0,
                    "completed": False,
                    "watched": False,
                    "updated_at": None,
                    "completed_at": None
                })

        else: # POST / PATCH
            last_watched_position = request.data.get('last_watched_position')
            video_duration = request.data.get('video_duration')
            completed_input = request.data.get('completed')

            # Validation
            if last_watched_position is not None:
                try:
                    last_watched_position = float(last_watched_position)
                except (ValueError, TypeError):
                    return Response({"error": "last_watched_position must be a float."}, status=400)
                if last_watched_position < 0:
                    return Response({"error": "last_watched_position cannot be negative."}, status=400)

            if video_duration is not None:
                try:
                    video_duration = float(video_duration)
                except (ValueError, TypeError):
                    return Response({"error": "video_duration must be a float."}, status=400)
                if video_duration < 0:
                    return Response({"error": "video_duration cannot be negative."}, status=400)

            progress_obj, created = LessonProgress.objects.get_or_create(user=user, lesson=lesson)

            # Apply duration update if provided
            if video_duration is not None:
                progress_obj.video_duration = video_duration

            # Clamp last_watched_position to duration if applicable
            current_duration = progress_obj.video_duration
            if last_watched_position is not None:
                if current_duration > 0 and last_watched_position > current_duration:
                    last_watched_position = current_duration
                progress_obj.last_watched_position = last_watched_position
            elif current_duration > 0 and progress_obj.last_watched_position > current_duration:
                # If duration decreased or was set, clamp the existing position
                progress_obj.last_watched_position = current_duration

            from .services.lesson_questions import has_open_questions, reached_end
            if reached_end(progress_obj.last_watched_position, progress_obj.video_duration):
                progress_obj.watched = True

            # Completion logic. A recorded video with questions is completed by
            # answering them (services/lesson_questions.py), never from here.
            needs_questions = False
            if completed_input is not None:
                completed_val = bool(completed_input)
                if completed_val and not progress_obj.completed:
                    needs_questions = has_open_questions(lesson, user)
                if completed_val and not needs_questions:
                    if not progress_obj.completed:
                        progress_obj.completed = True
                        progress_obj.completed_at = timezone.now()
                else:
                    # Do not revert to incomplete if already completed
                    if not progress_obj.completed:
                        progress_obj.completed = False

            progress_obj.save()

            # Phase 4.6: eager certificate-issuance trigger -- fires
            # after the save above has committed (LessonProgress isn't
            # wrapped in an explicit transaction.atomic() here, so this
            # read of the just-saved row is never "in-flight" data).
            # Swallows its own errors entirely (see
            # maybe_issue_certificate_and_notify's own docstring) --
            # never breaks this response. A lazy fallback
            # (CertificateViewSet.by_course) still covers any missed case.
            if progress_obj.completed:
                from .services.certificates import maybe_issue_certificate_and_notify
                maybe_issue_certificate_and_notify(lesson.module.course, user)

            serializer = LessonProgressSerializer(progress_obj)
            return Response({**serializer.data, 'needs_questions': needs_questions})

    @action(detail=True, methods=['get'], url_path='playback-auth', permission_classes=[permissions.IsAuthenticated])
    def playback_auth(self, request, pk=None):
        """
        Unified playback authorization endpoint for Web and Mobile players.
        Validates lesson access via user_has_course_access(user, lesson.module.course)
        (or instructor/staff privileges). Returns short-lived signed URLs for video
        and translated-audio tracks, watermark parameters (using user's stable student_id),
        and active protection settings.
        """
        lesson = self.get_object()
        user = request.user
        course = lesson.module.course

        from .services.access import user_has_course_access, instructor_course_ids_for_user
        is_staff_or_super = user.is_staff or user.is_superuser
        is_instructor = course.id in instructor_course_ids_for_user(user)
        has_access = is_staff_or_super or is_instructor or user_has_course_access(user, course)

        if not has_access:
            from .services.course_pause import is_course_paused, paused_response
            if is_course_paused(user, course.id):
                return paused_response()
            return Response(
                {"detail": "You do not have access to this course's video playback."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        if not lesson.video_file:
            return Response(
                {"detail": "No video file uploaded for this lesson."},
                status=drf_status.HTTP_404_NOT_FOUND
            )

        # Retrieve video protection settings
        settings_obj = VideoProtectionSetting.get_settings()

        # Retrieve or generate stable student_id for watermark
        student_id = getattr(user, 'student_id', None) or user.get_or_create_student_id()

        # Playback signed URL validity (15 minutes = 900s)
        expires_in = 900

        def _get_signed_url(file_field):
            if not file_field:
                return None
            bucket_name = getattr(settings, 'AWS_STORAGE_BUCKET_NAME', '')
            access_key = getattr(settings, 'AWS_ACCESS_KEY_ID', None)
            secret_key = getattr(settings, 'AWS_SECRET_ACCESS_KEY', None)
            use_s3 = bool(bucket_name and (bool(access_key and secret_key) or getattr(settings, 'IS_STAGING', False) or getattr(settings, 'AWS_S3_ENABLED', False)))
            if use_s3:
                try:
                    import boto3
                    from botocore.config import Config
                    client_kwargs = {
                        'region_name': getattr(settings, 'AWS_S3_REGION_NAME', None) or 'ap-south-1',
                        'config': Config(signature_version='s3v4')
                    }
                    if access_key and secret_key:
                        client_kwargs['aws_access_key_id'] = access_key
                        client_kwargs['aws_secret_access_key'] = secret_key
                    s3_client = boto3.client('s3', **client_kwargs)
                    s3_key = str(file_field.name if hasattr(file_field, 'name') else file_field).lstrip('/')
                    return s3_client.generate_presigned_url(
                        'get_object',
                        Params={
                            'Bucket': bucket_name,
                            'Key': s3_key,
                            'ResponseContentDisposition': 'inline',
                        },
                        ExpiresIn=expires_in
                    )
                except Exception as e:
                    import logging
                    logging.getLogger(__name__).warning("Failed to generate presigned S3 URL: %s", e)
            if hasattr(file_field, 'url'):
                try:
                    return request.build_absolute_uri(file_field.url)
                except Exception:
                    return file_field.url
            url_str = str(file_field)
            if url_str.startswith(('http://', 'https://')):
                return url_str
            return request.build_absolute_uri(f"/media/{url_str.lstrip('/')}")

        signed_video_url = _get_signed_url(lesson.video_file)

        # Generate signed URLs for completed translated audio tracks
        audio_tracks = []
        for track in lesson.translated_audios.all():
            if track.status == 'completed' and track.audio_file:
                signed_audio = _get_signed_url(track.audio_file)
                audio_tracks.append({
                    "id": track.id,
                    "language_code": track.language_code,
                    "language_name": track.language_name,
                    "audio_file": signed_audio,
                    "audio_url": signed_audio,
                    "status": track.status,
                })

        # Fetch saved progress video duration if known
        progress = LessonProgress.objects.filter(user=user, lesson=lesson).first()
        video_duration = progress.video_duration if progress and progress.video_duration else None

        return Response({
            "lesson_id": lesson.id,
            "title": lesson.title,
            "video_url": signed_video_url,
            "video_duration": video_duration,
            "expires_in": expires_in,
            "student_id": student_id,
            "watermark": {
                "enabled": settings_obj.watermark_enabled,
                "text": student_id,
                "student_id": student_id,
                "moving": settings_obj.moving_watermark_enabled,
                "interval_seconds": settings_obj.watermark_position_interval,
            },
            "protection": {
                "watermark_enabled": settings_obj.watermark_enabled,
                "download_enabled": settings_obj.download_enabled,
                "screen_capture_protection_enabled": settings_obj.screen_capture_protection_enabled,
            },
            "translated_audios": audio_tracks,
        }, status=drf_status.HTTP_200_OK)



# =============================================================================
# Phase 4.2: learner-facing assessment attempt/scoring endpoints.
#
# Course-access is checked via the SAME centralized
# courses.services.access.user_has_course_access used by `progress` above
# -- no separate/duplicate access system. Ownership of an attempt is
# enforced by scoping every queryset to `student=request.user` (so a
# non-owned attempt id 404s exactly like a non-existent one, matching
# this codebase's established "Subscription not found"-style precedent
# in orders/views.py rather than a 403 that would confirm the id exists).
# =============================================================================

from decimal import Decimal

from django.db import transaction
from django.db.models import Prefetch
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import mixins
from rest_framework.pagination import PageNumberPagination

from .models import Assessment, AssessmentAttempt, AssessmentAnswerOption
from .serializers import (
    SafeAssessmentSerializer, SafeQuestionSerializer, SafeQuestionOptionSerializer, AssessmentAttemptListSerializer,
    ReviewQuestionOptionSerializer,
)
from .services.access import user_has_course_access
from .services.assessment_scoring import AnswerValidationError, score_attempt, validate_and_normalize_answers


def _attempt_deadline(attempt):
    """None if the assessment has no time limit."""
    minutes = attempt.assessment.time_limit_minutes
    if minutes is None:
        return None
    from datetime import timedelta
    return attempt.started_at + timedelta(minutes=minutes)


def _expire_if_overdue(attempt):
    """
    Lazy expiry check -- there is no background job flipping IN_PROGRESS
    attempts to TIMED_OUT the instant their deadline passes; instead,
    every read/write path that touches an attempt calls this first, so an
    overdue attempt is always corrected before it's acted on. Returns the
    (possibly updated) attempt.
    """
    if attempt.status != AssessmentAttempt.Status.IN_PROGRESS:
        return attempt
    deadline = _attempt_deadline(attempt)
    if deadline is not None and timezone.now() > deadline:
        attempt.status = AssessmentAttempt.Status.TIMED_OUT
        attempt.save(update_fields=['status', 'updated_at'])
    return attempt


def _serialize_in_progress_attempt(attempt):
    questions = attempt.assessment.questions.prefetch_related('options').all()
    return {
        "attempt_id": attempt.id,
        "attempt_number": attempt.attempt_number,
        "status": attempt.status,
        "started_at": attempt.started_at,
        "deadline": _attempt_deadline(attempt),
        "assessment": SafeAssessmentSerializer(attempt.assessment).data,
        "questions": SafeQuestionSerializer(questions, many=True).data,
    }


def _build_review_questions(attempt):
    """
    Phase 4.4 + CORRECTION. The per-question review list for a
    SUBMITTED/TIMED_OUT attempt.

    question_text/question_type/order/explanation are live -- descriptive
    facts about the question, never part of the frozen result (unchanged
    from the original Phase 4.4 design; the CORRECTION did not touch
    these, only marks/option-correctness/option-text, per the audit).

    For a question that WAS answered (has an AssessmentAnswer row --
    every question in the assessment at submission time, for a SUBMITTED
    attempt): "marks" is the answer's frozen `marks_possible`, and
    "options" comes from that answer's AssessmentAnswerOptionSnapshot
    rows -- frozen option_text/order/was_correct, never the live
    QuestionOption. This is what makes the review immune to a later
    admin editing Question.marks, QuestionOption.is_correct, or
    QuestionOption.option_text (see the Phase 4.4 CORRECTION report).

    A TIMED_OUT attempt has NO AssessmentAnswer rows at all (nothing was
    ever submitted under this project's final-submission-only design) --
    there is no historical snapshot to show, so these questions fall back
    to the CURRENT live question/options with NO correctness reveal
    (SafeQuestionOptionSerializer's shape -- no is_correct_answer key at
    all), never deriving anything from live QuestionOption.is_correct.
    This is a deliberate behavior change from the original Phase 4.4
    design (which showed live is_correct_answer for a timed-out review);
    the CORRECTION's "never show live correctness in review" rule applies
    here too, and a timed-out attempt simply has nothing frozen to show.

    Fixed query count regardless of question count (5, 20, or 50
    questions): one for the assessment's questions, one for their
    options (both via prefetch_related, used only for the TIMED_OUT
    fallback and marks display), one for this attempt's answers, one for
    those answers' selected-option links, one for those answers' option
    snapshots -- never one query per question.
    """
    questions = attempt.assessment.questions.prefetch_related('options').all()
    answers = attempt.answers.prefetch_related(
        Prefetch('option_links', queryset=AssessmentAnswerOption.objects.select_related('option')),
        'option_snapshots',
    )
    answers_by_question_id = {a.question_id: a for a in answers}

    review = []
    for question in questions:
        answer = answers_by_question_id.get(question.id)
        if answer is not None:
            selected_option_ids = [link.option_id for link in answer.option_links.all()]
            options_data = ReviewQuestionOptionSerializer(answer.option_snapshots.all(), many=True).data
            marks_shown = answer.marks_possible
            answered_correctly = answer.is_correct
            marks_awarded = answer.marks_awarded
        else:
            # TIMED_OUT, never scored -- no snapshot exists; show the
            # live question with NO correctness reveal at all.
            selected_option_ids = []
            options_data = SafeQuestionOptionSerializer(question.options.all(), many=True).data
            marks_shown = question.marks
            answered_correctly = False
            marks_awarded = Decimal("0.00")

        review.append({
            "id": question.id,
            "question_text": question.question_text,
            "question_type": question.question_type,
            "order": question.order,
            "marks": marks_shown,
            "explanation": question.explanation,
            "options": options_data,
            "selected_option_ids": selected_option_ids,
            "answered_correctly": answered_correctly,
            "marks_awarded": marks_awarded,
        })
    return review, answers_by_question_id


def _serialize_finished_attempt(attempt, include_review=True):
    """
    Phase 4.4: extended with the assessment summary, frozen total_marks,
    and (by default) the full per-question review -- see
    _build_review_questions for why this is safe to include unconditionally
    here: this function is only ever called for a SUBMITTED or TIMED_OUT
    attempt (never IN_PROGRESS -- that path uses
    _serialize_in_progress_attempt, which has no correctness data at
    all), so "answer keys must never be exposed before submission" is
    enforced by WHICH function gets called, not by a flag on this one.
    `include_review=False` exists only for the `submit` response, which
    doesn't need to re-fetch what it just built in the same request.
    """
    data = {
        "attempt_id": attempt.id,
        "attempt_number": attempt.attempt_number,
        "status": attempt.status,
        "started_at": attempt.started_at,
        "submitted_at": attempt.submitted_at,
        "assessment": SafeAssessmentSerializer(attempt.assessment).data,
        "score": attempt.score,
        "percentage": attempt.percentage,
        "passed": attempt.passed,
        "total_marks": attempt.total_marks,
    }
    if not include_review:
        return data

    review, answers_by_question_id = _build_review_questions(attempt)
    data["questions"] = review
    # Frozen for a SUBMITTED attempt (one AssessmentAnswer row exists per
    # question that existed in the assessment at submission time, and
    # PROTECT means that row can never silently disappear); a TIMED_OUT
    # attempt has none, so this falls back to the assessment's CURRENT
    # question count -- purely informational, since nothing was ever
    # actually scored for a timed-out attempt.
    data["question_count"] = len(answers_by_question_id) or attempt.assessment.questions.count()
    data["correct_count"] = sum(1 for a in answers_by_question_id.values() if a.is_correct)
    return data


class AssessmentViewSet(mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
    No list on purpose -- there is no generic "browse assessments" API in
    this phase (Django admin remains the authoring surface, per Phase
    4.1). `retrieve` DOES exist, added specifically because the frontend
    "start assessment" screen (Phase 4.2's own explicit product
    requirement) needs to show title/instructions/passing_percentage/
    max_attempts/time_limit_minutes BEFORE the student commits to
    starting -- and `start` can't serve that purpose itself, since
    calling it creates the attempt and starts the time-limit clock. This
    is intentionally the same SafeAssessmentSerializer data `start`
    already returns, with zero side effects, and the exact same
    access/published checks -- not a general-purpose browsing endpoint.
    """
    queryset = Assessment.objects.all()
    permission_classes = [permissions.IsAuthenticated]

    def get_throttles(self):
        # General API rate limiting gap fix -- only `start` gets the
        # dedicated scope; `retrieve` (the preview screen, read-only) stays
        # on the general 'user' baseline.
        if self.action == 'start':
            return [AssessmentStartRateThrottle()]
        return super().get_throttles()

    def retrieve(self, request, pk=None):
        assessment, error_response = self._get_accessible_published_assessment(request, pk)
        if error_response:
            return error_response

        existing = list(AssessmentAttempt.objects.filter(assessment=assessment, student=request.user))
        active = next((a for a in existing if a.status == AssessmentAttempt.Status.IN_PROGRESS), None)
        if active is not None:
            active = _expire_if_overdue(active)
            if active.status != AssessmentAttempt.Status.IN_PROGRESS:
                active = None

        data = SafeAssessmentSerializer(assessment).data
        data["question_count"] = assessment.questions.count()
        data["attempts_used"] = len(existing)
        data["attempts_remaining"] = max(assessment.max_attempts - len(existing), 0)
        data["active_attempt_id"] = active.id if active else None
        data["can_start"] = active is not None or len(existing) < assessment.max_attempts
        return Response(data)

    def _get_accessible_published_assessment(self, request, pk):
        """Shared by retrieve/start: 404 for unpublished/nonexistent (never
        confirms existence), 403 for published-but-no-course-access."""
        try:
            assessment = Assessment.objects.select_related('module__course').get(pk=pk)
        except Assessment.DoesNotExist:
            return None, Response({"error": "Assessment not found."}, status=drf_status.HTTP_404_NOT_FOUND)

        user = request.user
        if not assessment.is_published and not user.is_superuser:
            return None, Response({"error": "Assessment not found."}, status=drf_status.HTTP_404_NOT_FOUND)

        course = assessment.module.course
        if not user_has_course_access(user, course) and not user.is_superuser:
            from .services.course_pause import is_course_paused, paused_response
            if is_course_paused(user, course.id):
                return None, paused_response(key="error")
            return None, Response({"error": "You do not have access to this course."}, status=drf_status.HTTP_403_FORBIDDEN)

        return assessment, None

    @action(detail=True, methods=['post'], url_path='start')
    def start(self, request, pk=None):
        assessment, error_response = self._get_accessible_published_assessment(request, pk)
        if error_response:
            return error_response
        user = request.user

        if not assessment.questions.exists():
            return Response({"error": "This assessment has no questions yet."}, status=drf_status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            # Lock any existing rows for this (student, assessment) pair
            # before counting/creating, so two concurrent `start` calls
            # can't both compute the same attempt_number or both slip
            # past a max_attempts check that's about to be exceeded --
            # the UniqueConstraints on the model are the final backstop.
            existing = list(
                AssessmentAttempt.objects.select_for_update().filter(assessment=assessment, student=user)
            )

            active = next((a for a in existing if a.status == AssessmentAttempt.Status.IN_PROGRESS), None)
            if active is not None:
                active = _expire_if_overdue(active)
                if active.status == AssessmentAttempt.Status.IN_PROGRESS:
                    return Response(_serialize_in_progress_attempt(active), status=drf_status.HTTP_200_OK)
                # else: it just expired -- fall through and (if attempts remain) start a new one.
                existing = list(
                    AssessmentAttempt.objects.select_for_update().filter(assessment=assessment, student=user)
                )

            if len(existing) >= assessment.max_attempts:
                return Response(
                    {"error": f"Maximum attempts ({assessment.max_attempts}) reached for this assessment."},
                    status=drf_status.HTTP_403_FORBIDDEN,
                )

            attempt = AssessmentAttempt.objects.create(
                assessment=assessment, student=user, attempt_number=len(existing) + 1,
            )

        return Response(_serialize_in_progress_attempt(attempt), status=drf_status.HTTP_201_CREATED)


class AssessmentAttemptViewSet(mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
    retrieve: GET /assessment-attempts/<id>/ -- owner only.
    submit:   POST /assessment-attempts/<id>/submit/
    my:       GET /assessment-attempts/my/ -- this student's own history.

    No list/create/update/destroy -- attempts are only ever created via
    AssessmentViewSet.start and finalized via `submit`.
    """
    permission_classes = [permissions.IsAuthenticated]

    def get_throttles(self):
        # General API rate limiting gap fix -- only `submit` gets the
        # dedicated scope; `retrieve`/`my` (read-only) stay on the general
        # 'user' baseline.
        if self.action == 'submit':
            return [AssessmentSubmitRateThrottle()]
        return super().get_throttles()

    def get_queryset(self):
        # Ownership boundary: every lookup is pre-scoped to the
        # requesting user, so a non-owned id 404s like a nonexistent one.
        return AssessmentAttempt.objects.filter(student=self.request.user).select_related('assessment')

    def retrieve(self, request, pk=None):
        attempt = self.get_object()
        attempt = _expire_if_overdue(attempt)
        if attempt.status == AssessmentAttempt.Status.IN_PROGRESS:
            return Response(_serialize_in_progress_attempt(attempt))
        return Response(_serialize_finished_attempt(attempt))

    @action(detail=True, methods=['post'], url_path='submit')
    def submit(self, request, pk=None):
        with transaction.atomic():
            attempt = get_object_or_404(
                AssessmentAttempt.objects.select_for_update().filter(student=request.user), pk=pk
            )
            attempt = _expire_if_overdue(attempt)

            if attempt.status == AssessmentAttempt.Status.TIMED_OUT:
                return Response(
                    {"error": "This attempt has expired and cannot be submitted.", "status": attempt.status},
                    status=drf_status.HTTP_400_BAD_REQUEST,
                )
            if attempt.status != AssessmentAttempt.Status.IN_PROGRESS:
                # Duplicate submission -- idempotent/safe rejection, not
                # a re-score. The first submission's result stands.
                return Response(
                    {"error": "This attempt has already been submitted.", "status": attempt.status},
                    status=drf_status.HTTP_409_CONFLICT,
                )

            try:
                normalized, questions_by_id = validate_and_normalize_answers(attempt.assessment, request.data.get('answers', []))
            except AnswerValidationError as e:
                return Response({"error": str(e)}, status=drf_status.HTTP_400_BAD_REQUEST)

            score_attempt(attempt, normalized, questions=questions_by_id.values())
            attempt.status = AssessmentAttempt.Status.SUBMITTED
            attempt.submitted_at = timezone.now()
            attempt.save()

        # Phase 4.6: eager certificate-issuance trigger -- deliberately
        # OUTSIDE the `with transaction.atomic():` block above, so it only
        # ever runs after this attempt's passing result has actually
        # committed (Phase 4.6 Section 16's explicit "avoid race
        # conditions... before the transaction commits"). Never breaks
        # this response; see maybe_issue_certificate_and_notify's own
        # docstring.
        if attempt.passed:
            from .services.certificates import maybe_issue_certificate_and_notify
            maybe_issue_certificate_and_notify(attempt.assessment.module.course, request.user)

        return Response(_serialize_finished_attempt(attempt))

    @action(detail=False, methods=['get'], url_path='my')
    def my(self, request):
        queryset = self.get_queryset().order_by('-started_at')
        assessment_id = request.query_params.get('assessment_id')
        if assessment_id is not None:
            try:
                queryset = queryset.filter(assessment_id=int(assessment_id))
            except (TypeError, ValueError):
                return Response({"error": "assessment_id must be an integer."}, status=drf_status.HTTP_400_BAD_REQUEST)

        paginator = AssessmentAttemptResultsSetPagination()
        page = paginator.paginate_queryset(queryset, request)
        serializer = AssessmentAttemptListSerializer(page, many=True)
        return paginator.get_paginated_response(serializer.data)


class AssessmentAttemptResultsSetPagination(PageNumberPagination):
    page_size = 10
    page_size_query_param = 'page_size'
    max_page_size = 100


from rest_framework import viewsets
from rest_framework.pagination import PageNumberPagination
from users.permissions import IsSuperAdminOrAdmin
from .models import Enrollment
from .serializers import AdminEnrollmentSerializer

class EnrollmentResultsSetPagination(PageNumberPagination):
    page_size = 10
    page_size_query_param = 'page_size'
    max_page_size = 100

class AdminEnrollmentViewSet(viewsets.ModelViewSet):
    queryset = Enrollment.objects.all().select_related('user', 'course').order_by('-enrolled_at')
    serializer_class = AdminEnrollmentSerializer
    permission_classes = [IsSuperAdminOrAdmin]
    pagination_class = EnrollmentResultsSetPagination

    def get_queryset(self):
        queryset = Enrollment.objects.all().select_related('user', 'course').order_by('-enrolled_at')

        # Limit to student accounts only
        queryset = queryset.filter(user__is_student=True, user__is_teacher=False)

        source_filter = self.request.query_params.get('source')
        search_param = self.request.query_params.get('search')

        if search_param:
            from django.db.models import Q
            queryset = queryset.filter(
                Q(user__username__icontains=search_param) |
                Q(user__first_name__icontains=search_param) |
                Q(user__last_name__icontains=search_param) |
                Q(user__email__icontains=search_param) |
                Q(user__phone_number__icontains=search_param) |
                Q(course__title__icontains=search_param)
            )

        if source_filter:
            from orders.models import Purchase
            from django.db.models import OuterRef, Exists

            purchases = Purchase.objects.filter(
                user_id=OuterRef('user_id'),
                course_id=OuterRef('course_id'),
                status='SUCCESS'
            )

            if source_filter == 'Paid':
                queryset = queryset.filter(Exists(purchases))
            elif source_filter == 'Manual':
                queryset = queryset.filter(~Exists(purchases))

        return queryset


from rest_framework import status
from django.utils import timezone
from django.db.models import Q, Count

class IsSuperAdminOrAuthorizedTeacherOrReadOnly(permissions.BasePermission):
    """
    Phase 1: extended to also recognize is_mentor, alongside the existing
    (already-correct) per-instructor scoping via LiveBatch/LiveClass.instructor
    -- a real FK, not a hack. This class already prevented a teacher from
    accessing another teacher's class; mentors now get the same treatment
    for classes they are actually assigned to as instructor.
    """
    def has_permission(self, request, view):
        if not request.user or not request.user.is_authenticated:
            return False
        if request.method in permissions.SAFE_METHODS:
            return True
        if getattr(view, 'action', None) in ('join_class', 'heartbeat', 'leave_class'):
            return True
        return (
            request.user.is_superuser or request.user.is_staff
            or getattr(request.user, 'is_teacher', False)
            or getattr(request.user, 'is_mentor', False)
        )

    def has_object_permission(self, request, view, obj):
        # Admins have full access
        if request.user.is_superuser or request.user.is_staff:
            return True
        # If student/user is joining/heartbeating/leaving
        if getattr(view, 'action', None) in ('join_class', 'heartbeat', 'leave_class'):
            from .models import LiveBatchStudent, Enrollment
            if obj.batch and LiveBatchStudent.objects.filter(batch=obj.batch, student=request.user).exists():
                return True
            if obj.course and Enrollment.objects.filter(course=obj.course, user=request.user).exists():
                return True
            if getattr(request.user, 'is_teacher', False) or getattr(request.user, 'is_mentor', False):
                return True
            return False
        # If batch is NULL, students/teachers/mentors have NO access (legacy/orphaned isolation)
        if not obj.batch:
            return False
        # Teachers/mentors can access classes where they are the batch instructor, direct/substitute instructor, or assigned mentor
        if getattr(request.user, 'is_teacher', False) or getattr(request.user, 'is_mentor', False):
            from .services.batch_teachers import is_batch_substitute
            is_assigned_instructor = (
                obj.instructor_id == request.user.id
                or obj.substitute_instructor_id == request.user.id
                or obj.batch.instructor_id == request.user.id
                or is_batch_substitute(request.user, obj.batch)
            )
            is_assigned_mentor = (obj.batch.mentor_id == request.user.id)
            if request.method in permissions.SAFE_METHODS:
                return is_assigned_instructor or is_assigned_mentor
            if getattr(view, 'action', None) in ('report', 'toggle_report_visibility'):
                return is_assigned_instructor or is_assigned_mentor
            if view.__class__.__name__ == 'AdminZoomMeetingCreateView':
                return is_assigned_instructor or is_assigned_mentor
            return is_assigned_instructor
        # Students can only access classes they are assigned to via LiveBatchStudent (Safe methods only)
        if request.method in permissions.SAFE_METHODS:
            from .models import LiveBatchStudent
            return LiveBatchStudent.objects.filter(batch=obj.batch, student=request.user).exists()
        return False


class LiveClassResultsSetPagination(PageNumberPagination):
    page_size = 10
    page_size_query_param = 'page_size'
    max_page_size = 100


def _schedule_class_reminders(live_class):
    """
    Phase 2: schedules all three reminders (24h/1h/15m before) for a
    LiveClass, reusing the single existing `send_class_reminder` Celery task
    (parameterized by reminder_type) -- no second notification/scheduling
    system. A reminder whose ETA has already passed (e.g. a class created
    less than 24h out) is simply not scheduled for that window; the task
    itself also no-ops if the class was cancelled/rescheduled by the time it fires.
    """
    from .tasks import send_class_reminder
    from django.utils import timezone
    import datetime

    now = timezone.now()
    start_timestamp = int(live_class.scheduled_start.timestamp())
    for reminder_type, delta in (('24h', datetime.timedelta(hours=24)), ('1h', datetime.timedelta(hours=1)), ('15m', datetime.timedelta(minutes=15))):
        eta = live_class.scheduled_start - delta
        if eta <= now:
            continue
        send_class_reminder.apply_async(
            args=[live_class.id, start_timestamp, reminder_type],
            eta=eta
        )


def _generate_occurrence_datetimes(start_dt, frequency, weekdays, end_date, occurrence_count):
    """
    Phase 2: pure date-math for a recurring series -- returns a list of
    datetimes (same time-of-day as start_dt) per the rule, capped at
    RecurrenceRule.MAX_OCCURRENCES as a safety bound.
    """
    import datetime as dt

    limit = RecurrenceRule.MAX_OCCURRENCES
    if occurrence_count:
        limit = min(int(occurrence_count), limit)

    if frequency == RecurrenceRule.Frequency.ONE_TIME:
        return [start_dt]

    if frequency == RecurrenceRule.Frequency.DAILY:
        dates = []
        cur = start_dt
        while len(dates) < limit:
            if end_date and cur.date() > end_date:
                break
            dates.append(cur)
            cur = cur + dt.timedelta(days=1)
        return dates

    if frequency == RecurrenceRule.Frequency.WEEKLY:
        target_weekdays = weekdays or [start_dt.weekday()]
        dates = []
        cur = start_dt
        scanned = 0
        max_scan_days = 400  # safety bound (~1 year) against an unreachable weekday combo with no end_date
        while len(dates) < limit and scanned < max_scan_days:
            if cur.weekday() in target_weekdays:
                if end_date and cur.date() > end_date:
                    break
                dates.append(cur)
            cur = cur + dt.timedelta(days=1)
            scanned += 1
        return dates

    return [start_dt]


def _teardown_zoom_for_cancelled_class(live_class_id, reason=""):
    """
    Deletes the Zoom meeting of a just-cancelled class and releases its pool host, via
    cancel_zoom_meeting. Must be called OUTSIDE any transaction (it makes an HTTP call).

    Only a class with a CURRENT meeting record is torn down here. A class whose CREATE is
    still in flight is left alone: provision_zoom_meeting's phase-3 fencing sees the
    CANCELLED status and compensates (deletes the meeting, releases the host) itself.
    Calling cancel_zoom_meeting in that window would cancel the PROVISIONAL reservation
    under the in-flight operation.
    """
    from courses.models import ZoomMeetingRecord
    from courses.services.zoom_lifecycle import cancel_zoom_meeting, ZoomLifecycleError

    if not ZoomMeetingRecord.objects.filter(live_class_id=live_class_id, is_current=True).exists():
        return {"status": "NOT_PROVISIONED"}
    try:
        result = cancel_zoom_meeting(live_class_id=live_class_id, reason=reason or "Class cancelled")
        return {"status": "RELEASED", "meeting_id": (result or {}).get("cancelled_meeting_id")}
    except ZoomLifecycleError as exc:
        # DELETE not confirmed: host held in MANUAL_REVIEW, meeting record COMPENSATING;
        # the cancellation-saga watchdog retries the delete and releases the host.
        logger.warning(f"[LiveClassCancel] Zoom teardown for LC {live_class_id} pending verification: {exc}")
        return {"status": "PENDING_VERIFICATION", "detail": str(exc)}
    except Exception:
        logger.exception(f"[LiveClassCancel] Zoom teardown for LC {live_class_id} failed")
        return {"status": "ERROR", "detail": "Zoom teardown failed; see server logs."}


def _rollback_recurring_series(created_instances, provisioned_instances, rule):
    """
    Release-closure B10: rolls back a partially provisioned recurring series without ever
    500-ing midway or deleting an occurrence that still carries Zoom obligations.

    1. Cancel every provisioned occurrence through cancel_zoom_meeting (which holds the host
       in MANUAL_REVIEW if the DELETE is not confirmed; the scheduled watchdog finishes it).
    2. For each occurrence, in its own savepoint: delete it only if the zero-teardown
       invariant proves it clean; otherwise (meeting record, held reservation, in-flight or
       quarantined operation, pending outbox) keep it, marked CANCELLED, for the lifecycle
       to tear down and audit.
    3. Delete the recurrence rule only when no occurrence was retained.
    """
    from courses.services.zoom_lifecycle import cancel_zoom_meeting, validate_zero_teardown_invariant

    cancel_failures = {}
    for inst in provisioned_instances:
        try:
            cancel_zoom_meeting(live_class_id=inst.id, reason="Recurring series rollback")
        except Exception as ce:
            cancel_failures[inst.id] = str(ce)
            logger.warning(f"[Recurring Rollback] Cancel of LC {inst.id} not confirmed; host held: {ce}")

    deleted, retained = [], []
    for inst in created_instances:
        try:
            with transaction.atomic():
                validate_zero_teardown_invariant(inst.id)
                LiveClass.objects.get(id=inst.id).delete()
            deleted.append(inst.id)
        except Exception as exc:
            LiveClass.objects.filter(id=inst.id).update(status=LiveClass.ClassStatus.CANCELLED)
            retained.append({"live_class_id": inst.id, "reason": type(exc).__name__,
                             "cancel_error": cancel_failures.get(inst.id, "")})

    if rule is not None and rule.pk and not retained:
        rule.delete()
    return {"deleted_live_class_ids": deleted, "retained_cancelled": retained,
            "recurrence_rule_retained": bool(retained)}


class LiveClassViewSet(viewsets.ModelViewSet):
    serializer_class = LiveClassSerializer
    permission_classes = [permissions.IsAuthenticated, IsSuperAdminOrAuthorizedTeacherOrReadOnly]
    pagination_class = LiveClassResultsSetPagination

    def destroy(self, request, *args, **kwargs):
        """
        Only a super admin (is_superuser) may delete a class -- not admins,
        teachers or mentors. Every delete writes an AdminAuditLog entry
        (who, when, and a snapshot of the class) in the same transaction;
        if the log cannot be written, nothing is deleted. Recording files in
        S3 are never removed here; their keys are kept in the log.
        """
        if not request.user.is_superuser:
            return Response(
                {'detail': 'Only the super admin can delete a class.'},
                status=drf_status.HTTP_403_FORBIDDEN,
            )
        from django.db import transaction as db_transaction
        from users.models import AdminAuditLog
        from courses.models import LiveClassRecordingFile

        live_class = self.get_object()
        instructor = live_class.instructor
        snapshot = {
            'title': live_class.title,
            'course_id': live_class.course_id,
            'course_title': getattr(live_class.course, 'title', ''),
            'batch_id': live_class.batch_id,
            'instructor_id': live_class.instructor_id,
            'instructor_name': (instructor.get_full_name() or instructor.username) if instructor else '',
            'scheduled_start': live_class.scheduled_start.isoformat() if live_class.scheduled_start else None,
            'duration_minutes': live_class.duration_minutes,
            'status': live_class.status,
            'meeting_provider': live_class.meeting_provider,
            'zoom_meeting_id': live_class.zoom_meeting_id or '',
            'recording_url': live_class.recording_url or '',
            'recording_files': list(
                LiveClassRecordingFile.objects.filter(live_class=live_class)
                .exclude(s3_key='').values_list('s3_bucket', 's3_key')
            ),
        }
        when = live_class.scheduled_start.strftime('%d %b %Y %H:%M UTC') if live_class.scheduled_start else 'no date'
        class_id = live_class.pk
        with db_transaction.atomic():
            _, deleted = live_class.delete()
            snapshot['also_deleted'] = {label: n for label, n in deleted.items() if n}
            entry = AdminAuditLog.record(
                actor=request.user,
                action='LIVE_CLASS_DELETED',
                target_type='LiveClass',
                target_id=class_id,
                description=f"Deleted class '{snapshot['title']}' ({snapshot['course_title']}, batch #{snapshot['batch_id']}, {when})",
                metadata=snapshot,
            )
            if entry is None:
                db_transaction.set_rollback(True)
                return Response(
                    {'detail': 'Could not write the deletion log, so nothing was deleted. Please try again.'},
                    status=drf_status.HTTP_503_SERVICE_UNAVAILABLE,
                )
        return Response(status=drf_status.HTTP_204_NO_CONTENT)

    def _refresh_open_attendance_durations(self, live_class):
        """
        Only adjusts existing records: a student who joined and is PRESENT but
        whose heartbeat paused (closed the tab) gets the elapsed time.

        It never creates attendance records and never adds anyone to a batch:
        opening a class list or an attendance screen, or a class ending, must
        not mark anybody ABSENT. Roster students without a record are shown as
        NOT_VERIFIED (attendance_outcome.virtual_record) without writing anything.
        """
        if not live_class:
            return
        from courses.models import Attendance
        open_rows = Attendance.objects.filter(
            live_class=live_class,
            status__in=(Attendance.Status.PRESENT, Attendance.Status.LATE),
            is_duration_manual_override=False,
            duration_minutes__lte=1,
            joined_at__isnull=False,
        )
        for att in open_rows:
            now = timezone.now()
            planned_duration = live_class.duration_minutes or 60
            elapsed = int((now - att.joined_at).total_seconds() / 60)
            att.duration_minutes = min(max(elapsed, 1), planned_duration)
            att.save(update_fields=['duration_minutes'])

    # The clean-up below runs inside a page request, so it stops starting new
    # classes after this many seconds; the rest are finished on the next load.
    auto_complete_time_budget_seconds = 3.0

    def _auto_complete_expired_classes(self):
        """
        Clean-up run before the list/today/upcoming/history pages load: marks
        classes whose scheduled end has passed as COMPLETED, refreshes open
        attendance durations (never creates ABSENT rows), and starts the Zoom attendance/recording follow-ups.

        Because it runs inside a page request, it must never fail or stall that
        page. Each class is handled on its own: an error in one class is logged
        and skipped, never raised. No new class is started once the time budget
        above is used up; whatever is left is picked up by the next page load.
        """
        import time
        from datetime import timedelta
        from django.utils import timezone
        now = timezone.now()
        started = time.monotonic()
        expired_classes = list(
            LiveClass.objects.filter(
                status__in=[LiveClass.ClassStatus.LIVE, LiveClass.ClassStatus.SCHEDULED],
                scheduled_start__lt=now
            ).select_related('batch', 'course', 'instructor').order_by('scheduled_start', 'id')[:20]
        )
        for lc in expired_classes:
            if time.monotonic() - started > self.auto_complete_time_budget_seconds:
                break
            end_time = lc.scheduled_start + timedelta(minutes=lc.duration_minutes or 60)
            if now < end_time:
                continue

            # 1) Flip the status with a direct update. It changes only the status,
            #    so unrelated data on the class can't block it: LiveClass.save()
            #    re-validates every field (full_clean), and a class whose teacher
            #    no longer matched its batch, or whose substitute was no longer
            #    eligible, made that save throw -- failing every live-class page.
            #    Flips only if still LIVE/SCHEDULED; if another page load already
            #    completed it, skip the follow-ups so they don't run twice.
            try:
                changed = LiveClass.objects.filter(
                    pk=lc.pk,
                    status__in=[LiveClass.ClassStatus.LIVE, LiveClass.ClassStatus.SCHEDULED],
                ).update(status=LiveClass.ClassStatus.COMPLETED)
            except Exception:
                logger.exception(f"[AutoCompleteClass] Could not mark LiveClass #{lc.id} completed; will retry on a later page load.")
                continue
            if not changed:
                continue
            lc.status = LiveClass.ClassStatus.COMPLETED

            # 2) Attendance rows, in one transaction: one commit instead of one
            #    per student, and an error here is rolled back and skipped.
            try:
                with transaction.atomic():
                    self._refresh_open_attendance_durations(lc)
            except Exception:
                logger.exception(f"[AutoCompleteClass] Could not refresh attendance durations for LiveClass #{lc.id}.")

            # 3) Zoom follow-ups run in the background; starting them must not break the page either.
            try:
                if getattr(settings, 'ENABLE_ZOOM_ATTENDANCE_V2', False) and lc.meeting_provider == LiveClass.MeetingProvider.ZOOM and (lc.zoom_uuid or lc.zoom_meeting_id):
                    from courses.services.attendance_automation import automatic_reconciliation_allowed
                    # Classes before ZOOM_ATTENDANCE_AUTOMATION_START are never reconciled automatically.
                    if not lc.attendance_finalized_at and automatic_reconciliation_allowed(lc):
                        try:
                            from courses.tasks import reconcile_zoom_attendance_task
                            reconcile_zoom_attendance_task.apply_async(args=[lc.id], countdown=900)
                            logger.info(f"[AutoCompleteClass] Scheduled reconciliation for LiveClass #{lc.id}")
                        except Exception as task_err:
                            logger.warning(f"[AutoCompleteClass] Could not schedule reconciliation for LiveClass #{lc.id}: {task_err}")
                if lc.meeting_provider == LiveClass.MeetingProvider.ZOOM and not lc.recording_url:
                    from courses.services.recording import ZoomRecordingService
                    ZoomRecordingService.auto_sync_live_class_recording(lc.id)
            except Exception:
                logger.exception(f"[AutoCompleteClass] Could not start Zoom follow-ups for LiveClass #{lc.id}.")

    def get_serializer_context(self):
        context = super().get_serializer_context()
        from .models import AttendanceConfiguration
        context['default_min_attendance_percentage'] = AttendanceConfiguration.get_default_percentage()
        return context

    def get_queryset(self):
        if self.action in ('list', 'today', 'upcoming', 'history'):
            try:
                self._auto_complete_expired_classes()
            except Exception:
                # Clean-up only: the page must still load.
                logger.exception("[AutoCompleteClass] Clean-up failed; serving the list without it.")
        user = self.request.user
        if not user or not user.is_authenticated:
            return LiveClass.objects.none()

        related_fields = (
            'course', 'instructor', 'recurrence_rule',
            'batch', 'batch__course', 'batch__instructor', 'batch__mentor',
            'report', 'report__teacher', 'report__visible_to_students_toggled_by',
        )

        if user.is_superuser or user.is_staff:
            queryset = LiveClass.objects.all().select_related(*related_fields).prefetch_related('attendance_records')
        elif getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False):
            queryset = LiveClass.objects.filter(
                Q(batch__instructor=user) |
                Q(batch__substitute_teachers=user) |
                Q(batch__mentor=user) |
                Q(instructor=user) |
                Q(substitute_instructor=user)
            ).distinct().select_related(*related_fields).prefetch_related('attendance_records')
        else:
            queryset = LiveClass.objects.filter(
                Q(batch__students__student=user) |
                Q(batch__isnull=True, course__enrollments__user=user)
            ).distinct().select_related(*related_fields).prefetch_related('attendance_records')
            # Courses an admin has paused for this student: their classes are hidden.
            from .services.course_pause import paused_course_ids
            paused_ids = paused_course_ids(user)
            if paused_ids:
                queryset = queryset.exclude(course_id__in=paused_ids).exclude(batch__course_id__in=paused_ids)

        # Students per batch, for the serialized lists (not needed by the
        # compact per-batch summary, where it would only slow the query).
        if self.action != 'upcoming_by_batch':
            queryset = queryset.annotate(batch_student_count=Count('batch__students', distinct=True))

        # Filter by course
        course_id = self.request.query_params.get('course')
        if course_id:
            queryset = queryset.filter(course_id=course_id)

        # Filter by batch (admin batch-details view)
        batch_id = (self.request.query_params.get('batch') or '').strip()
        if batch_id:
            queryset = queryset.filter(batch_id=batch_id) if batch_id.isdigit() else queryset.none()

        # Filter by status
        status_param = self.request.query_params.get('status')
        if status_param:
            queryset = queryset.filter(status=status_param)

        # Filter by instructor
        instructor_id = self.request.query_params.get('instructor')
        if instructor_id:
            queryset = queryset.filter(instructor_id=instructor_id)

        # Filter by assigned student (admin/staff use, e.g. viewing a
        # specific student's session history -- students themselves are
        # already scoped to only their own classes above, this just lets an
        # admin narrow the "see everything" queryset the same way `instructor` does).
        student_id = self.request.query_params.get('student')
        if student_id:
            queryset = queryset.filter(batch__students__student_id=student_id).distinct()

        if self.action == 'list' and self._is_student_request() and not self.request.query_params.get('status'):
            return self._student_list_order(queryset)
        return queryset.order_by('scheduled_start', 'id')

    def _is_student_request(self):
        user = self.request.user
        return bool(
            user and user.is_authenticated
            and not (user.is_superuser or user.is_staff
                     or getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False))
        )

    @staticmethod
    def _student_list_order(queryset):
        """
        The plain list as students need it: live classes first, then today's and
        upcoming scheduled classes (soonest first), then everything else (most
        recent first). The installed Android app (1.0.6) reads only the first
        page of this list, oldest first -- so a student with more than one page
        of past classes never saw today's class or its Join button.
        Staff, teachers and status-filtered requests keep the scheduled_start order.
        """
        from django.db.models import Case, DateTimeField, F, IntegerField, Value, When
        import datetime as _dt

        today_start = timezone.make_aware(_dt.datetime.combine(timezone.localdate(), _dt.time.min))
        queryset = queryset.annotate(
            list_bucket=Case(
                When(status=LiveClass.ClassStatus.LIVE, then=Value(0)),
                When(status=LiveClass.ClassStatus.SCHEDULED, scheduled_start__gte=today_start, then=Value(1)),
                default=Value(2),
                output_field=IntegerField(),
            ),
            upcoming_start=Case(
                When(status=LiveClass.ClassStatus.LIVE, then='scheduled_start'),
                When(status=LiveClass.ClassStatus.SCHEDULED, scheduled_start__gte=today_start, then='scheduled_start'),
                default=None,
                output_field=DateTimeField(),
            ),
        )
        return queryset.order_by('list_bucket', F('upcoming_start').asc(nulls_last=True), '-scheduled_start', '-id')

    def create(self, request, *args, **kwargs):
        """
        Phase 2: a `recurrence` block in the payload (frequency/weekdays/
        end_date/occurrence_count) creates a series instead of a single
        class. Reuses the same per-occurrence validation (conflict/
        availability/past-date checks all run individually per date) and
        the same notification/reminder dispatch as a normal single create --
        nothing about the underlying LiveClass creation path is duplicated
        or rebuilt, just looped inside one transaction.
        """
        recurrence_payload = request.data.get('recurrence')
        if not recurrence_payload:
            return super().create(request, *args, **kwargs)

        from django.db import transaction
        from django.utils.dateparse import parse_datetime, parse_date

        base_data = {k: v for k, v in request.data.items() if k != 'recurrence'}
        scheduled_start_str = base_data.get('scheduled_start')
        start_dt = parse_datetime(scheduled_start_str) if scheduled_start_str else None
        if not start_dt:
            return Response({"scheduled_start": ["A valid scheduled_start is required for a recurring series."]}, status=drf_status.HTTP_400_BAD_REQUEST)

        frequency = recurrence_payload.get('frequency', RecurrenceRule.Frequency.ONE_TIME)
        weekdays = recurrence_payload.get('weekdays') or []
        end_date_str = recurrence_payload.get('end_date')
        end_date = parse_date(end_date_str) if end_date_str else None
        occurrence_count = recurrence_payload.get('occurrence_count')

        occurrence_dates = _generate_occurrence_datetimes(start_dt, frequency, weekdays, end_date, occurrence_count)
        if not occurrence_dates:
            return Response({"recurrence": ["No occurrences could be generated from the given rule."]}, status=drf_status.HTTP_400_BAD_REQUEST)

        created_instances = []
        with transaction.atomic():
            rule = RecurrenceRule.objects.create(
                frequency=frequency, weekdays=weekdays, end_date=end_date,
                occurrence_count=occurrence_count, created_by=request.user
            )
            for occ_dt in occurrence_dates:
                occ_data = dict(base_data)
                occ_data['scheduled_start'] = occ_dt.isoformat()
                serializer = self.get_serializer(data=occ_data)
                serializer.is_valid(raise_exception=True)  # any failure rolls back the whole series
                instance = serializer.save()
                instance.recurrence_rule = rule
                instance.save(update_fields=['recurrence_rule'])
                created_instances.append(instance)

        # Phase B.4: If meeting provider is Zoom, provision each occurrence via lifecycle engine
        if base_data.get('meeting_provider') == LiveClass.MeetingProvider.ZOOM:
            from courses.services.zoom_lifecycle import (
                provision_zoom_meeting,
                cancel_zoom_meeting,
                HostCapacityExhaustedError,
                ZeroTeardownInvariantViolation,
                RetryableZoomProvisionError,
                ZoomLifecycleError,
            )
            import time as _time
            provisioned_instances = []
            failure_reason = None
            for instance in created_instances:
                when = instance.scheduled_start.strftime('%Y-%m-%d %H:%M')
                result = None
                for attempt in range(2):
                    try:
                        result = provision_zoom_meeting(live_class_id=instance.id)
                        break
                    except RetryableZoomProvisionError as e:
                        if attempt == 0:
                            logger.warning(
                                f"[LiveClassViewSet] Transient Zoom failure for recurring occurrence LC {instance.id} on {when}; retrying once: {e}"
                            )
                            _time.sleep(0.5)
                            continue
                        failure_reason = f"Failed to provision Zoom meeting for occurrence on {when}: {str(e)}"
                        result = None
                    except HostCapacityExhaustedError as e:
                        failure_reason = f"Host capacity exhausted for occurrence on {when}: {str(e)}"
                        result = None
                        break
                    except Exception as e:
                        failure_reason = f"Failed to provision Zoom meeting for occurrence on {when}: {str(e)}"
                        result = None
                        break
                if failure_reason:
                    break
                # Release-closure B10: an ambiguous CREATE (OUTCOME_UNKNOWN) is not a success --
                # a meeting may exist, so the series stops and that occurrence is held, not deleted.
                if not isinstance(result, dict) or result.get("status") not in ("SUCCESS", "ALREADY_COMPLETED"):
                    status_text = result.get("status") if isinstance(result, dict) else result
                    failure_reason = (f"Zoom outcome for occurrence on {when} is {status_text}; "
                                      f"its host is held until the outcome is verified.")
                    break
                instance.refresh_from_db()
                provisioned_instances.append(instance)

            if failure_reason:
                rollback = _rollback_recurring_series(created_instances, provisioned_instances, rule)
                return Response(
                    {"error": f"Recurring scheduling failed: {failure_reason}", "rollback": rollback},
                    status=drf_status.HTTP_409_CONFLICT
                )

        # One "scheduled" WhatsApp per student for the whole series (the earliest class), not
        # 52 at once. Every occurrence still gets its in-app notice and reminders, and its own
        # WhatsApp with the Join button shortly before it starts (send_class_starting_whatsapp).
        first_id = min(created_instances, key=lambda c: c.scheduled_start).id if created_instances else None
        for instance in created_instances:
            self._dispatch_scheduled_notifications(instance, send_whatsapp=(instance.id == first_id))

        out_serializer = self.get_serializer(created_instances, many=True)
        return Response(out_serializer.data, status=drf_status.HTTP_201_CREATED)

    def _dispatch_scheduled_notifications(self, live_class, send_whatsapp=True):
        from django.db import transaction
        from notifications.services import LiveClassNotificationService

        def dispatch():
            LiveClassNotificationService.notify_scheduled(live_class, send_whatsapp=send_whatsapp)
            _schedule_class_reminders(live_class)

        connection = transaction.get_connection()
        if connection.in_atomic_block:
            transaction.on_commit(dispatch)
        else:
            dispatch()

    def perform_create(self, serializer):
        live_class = serializer.save()
        if live_class.meeting_provider == LiveClass.MeetingProvider.ZOOM and not live_class.zoom_meeting_id:
            from courses.services.zoom_lifecycle import (
                provision_zoom_meeting,
                HostCapacityExhaustedError,
                ZeroTeardownInvariantViolation,
                RetryableZoomProvisionError,
                ZoomLifecycleError,
            )
            try:
                provision_zoom_meeting(live_class_id=live_class.id)
                live_class.refresh_from_db()
            except HostCapacityExhaustedError as e:
                logger.error(f"[LiveClassViewSet] Host capacity exhausted for LC {live_class.id}: {e}")
                from courses.models import LiveClassDurableOperation
                LiveClassDurableOperation.objects.filter(live_class=live_class).update(status=LiveClassDurableOperation.Status.FAILED)
                live_class.delete()
                from rest_framework.exceptions import APIException
                exc = APIException(detail=f"Host capacity exhausted: {str(e)}")
                exc.status_code = drf_status.HTTP_409_CONFLICT
                raise exc
            except ZeroTeardownInvariantViolation as e:
                logger.error(f"[LiveClassViewSet] Zero-teardown violation for LC {live_class.id}: {e}")
                from courses.models import LiveClassDurableOperation
                LiveClassDurableOperation.objects.filter(live_class=live_class).update(status=LiveClassDurableOperation.Status.FAILED)
                live_class.delete()
                from rest_framework.exceptions import APIException
                exc = APIException(detail=f"Scheduling conflict: {str(e)}")
                exc.status_code = drf_status.HTTP_409_CONFLICT
                raise exc
            except RetryableZoomProvisionError as e:
                # Preserve LiveClass record on retryable rate-limit / transient Zoom failure so teacher can retry.
                logger.warning(f"[LiveClassViewSet] Retryable Zoom failure for LC {live_class.id} (LiveClass preserved): {e}")
                from rest_framework.exceptions import APIException
                exc = APIException(detail=f"Zoom temporarily rate-limited or unavailable; class saved for retry: {str(e)}")
                exc.status_code = (
                    drf_status.HTTP_429_TOO_MANY_REQUESTS
                    if "429" in str(e) or "rate" in str(e).lower()
                    else drf_status.HTTP_503_SERVICE_UNAVAILABLE
                )
                raise exc
            except Exception as e:
                logger.error(f"[LiveClassViewSet] Failed to auto-generate Zoom meeting for LC {live_class.id}: {e}")
                from courses.models import LiveClassDurableOperation
                LiveClassDurableOperation.objects.filter(live_class=live_class).update(status=LiveClassDurableOperation.Status.FAILED)
                live_class.delete()
                from rest_framework.exceptions import APIException
                exc = APIException(detail=f"Failed to auto-generate Zoom meeting: {str(e)}")
                exc.status_code = drf_status.HTTP_500_INTERNAL_SERVER_ERROR
                raise exc

        if (
            live_class.meeting_provider != LiveClass.MeetingProvider.ZOOM
            or ((live_class.zoom_meeting_id or "").strip() and (live_class.meeting_url or "").strip())
        ):
            self._dispatch_scheduled_notifications(live_class)

    def perform_update(self, serializer):
        old_live_class = LiveClass.objects.get(pk=serializer.instance.pk)
        old_eff_instructor_id = old_live_class.effective_instructor_id
        live_class = serializer.save()
        new_eff_instructor_id = live_class.effective_instructor_id

        # Phase B.4: If substitute/effective instructor changed on a class with an active Zoom meeting
        if (
            live_class.meeting_provider == LiveClass.MeetingProvider.ZOOM
            and live_class.zoom_meeting_id
            and old_eff_instructor_id != new_eff_instructor_id
        ):
            from courses.services.zoom_lifecycle import replace_zoom_meeting
            try:
                replace_zoom_meeting(live_class_id=live_class.id)
            except Exception as e:
                logger.warning(
                    f"[LiveClassViewSet] Could not migrate Zoom meeting for LC {live_class.id} "
                    f"to new instructor: {e}"
                )

    @action(detail=True, methods=['post'], url_path='generate-zoom')
    def generate_zoom(self, request, pk=None):
        live_class = self.get_object()
        from courses.models import ZoomMeetingRecord
        # Idempotency check: Reuse existing active meeting if already provisioned
        zmr = ZoomMeetingRecord.objects.filter(live_class=live_class, is_current=True).first()
        if zmr and live_class.zoom_meeting_id and live_class.meeting_url:
            serializer = self.get_serializer(live_class)
            return Response(serializer.data)

        from courses.services.zoom_lifecycle import (
            provision_zoom_meeting,
            HostCapacityExhaustedError,
            ZeroTeardownInvariantViolation,
        )

        try:
            provision_zoom_meeting(live_class_id=live_class.id)
            live_class.refresh_from_db()
            serializer = self.get_serializer(live_class)
            return Response(serializer.data)
        except HostCapacityExhaustedError as e:
            return Response(
                {"error": f"Host capacity exhausted: {str(e)}"},
                status=drf_status.HTTP_409_CONFLICT
            )
        except ZeroTeardownInvariantViolation as e:
            return Response(
                {"error": f"Scheduling conflict: {str(e)}"},
                status=drf_status.HTTP_409_CONFLICT
            )
        except Exception as e:
            return Response(
                {"error": f"Zoom error: {str(e)}"},
                status=drf_status.HTTP_500_INTERNAL_SERVER_ERROR
            )

    @action(detail=True, methods=['post'])
    def start(self, request, pk=None):
        live_class = self.get_object()
        if live_class.status != LiveClass.ClassStatus.SCHEDULED:
            if live_class.status == LiveClass.ClassStatus.LIVE:
                serializer = self.get_serializer(live_class)
                return Response(serializer.data)
            return Response(
                {"error": f"Cannot transition to LIVE from {live_class.status}."},
                status=drf_status.HTTP_400_BAD_REQUEST
            )
        live_class.status = LiveClass.ClassStatus.LIVE
        if live_class.meeting_provider == LiveClass.MeetingProvider.ZOOM and not live_class.zoom_meeting_id:
            from courses.services.zoom_lifecycle import provision_zoom_meeting
            try:
                provision_zoom_meeting(live_class_id=live_class.id)
                live_class.refresh_from_db()
            except Exception as e:
                logger.error(f"[LiveClassViewSet.start] Failed to provision Zoom meeting for LC {live_class.id}: {e}")
        live_class.save(update_fields=['status'])
        serializer = self.get_serializer(live_class)
        return Response(serializer.data)

    @action(detail=True, methods=['post'])
    def end(self, request, pk=None):
        live_class = self.get_object()
        if live_class.status not in [LiveClass.ClassStatus.LIVE, LiveClass.ClassStatus.SCHEDULED]:
            return Response(
                {"error": f"Cannot transition to COMPLETED from {live_class.status}."},
                status=drf_status.HTTP_400_BAD_REQUEST
            )
        live_class.status = LiveClass.ClassStatus.COMPLETED
        live_class.save(update_fields=['status'])
        if live_class.meeting_provider == LiveClass.MeetingProvider.ZOOM and live_class.zoom_meeting_id:
            try:
                from courses.services.zoom_lifecycle import complete_zoom_meeting_reservation
                complete_zoom_meeting_reservation(
                    live_class_id=live_class.id,
                    meeting_id=live_class.zoom_meeting_id,
                    source="explicit_end",
                    end_on_zoom=True,
                )
            except Exception as comp_err:
                logger.warning(f"[LiveClassViewSet.end] Could not finalize Zoom reservation for LC {live_class.id}: {comp_err}")
        self._refresh_open_attendance_durations(live_class)
        if live_class.meeting_provider == LiveClass.MeetingProvider.ZOOM and not live_class.recording_url:
            try:
                from courses.services.recording import ZoomRecordingService
                ZoomRecordingService.auto_sync_live_class_recording(live_class.id)
            except Exception:
                pass
        serializer = self.get_serializer(live_class)
        return Response(serializer.data)

    @action(detail=True, methods=['get', 'post'], url_path='report')
    def report(self, request, pk=None):
        live_class = self.get_object()
        user = request.user
        is_admin = bool(user.is_superuser or user.is_staff)
        is_instructor = bool(
            live_class.instructor_id == user.id or
            (live_class.batch and live_class.batch.instructor_id == user.id) or
            teaches_live_class(user, live_class)
        )
        is_mentor = bool(
            live_class.batch and live_class.batch.mentor_id == user.id
        )

        if request.method == 'GET':
            report = getattr(live_class, 'report', None)
            if not report:
                return Response(
                    {"detail": "No report submitted for this live class yet."},
                    status=drf_status.HTTP_404_NOT_FOUND
                )

            # Check if viewer has teacher, mentor, or admin access
            if is_admin or is_instructor or is_mentor:
                return Response(LiveClassReportSerializer(report).data)

            # Check student permission
            from courses.models import LiveBatchStudent, Enrollment
            is_student_in_batch = (
                (live_class.batch and LiveBatchStudent.objects.filter(batch=live_class.batch, student=user).exists()) or
                (live_class.course and Enrollment.objects.filter(course=live_class.course, user=user).exists())
            )
            if is_student_in_batch:
                if report.is_visible_to_students:
                    return Response(LiveClassReportSerializer(report).data)
                return Response(
                    {"detail": "Class report has not been published to students yet."},
                    status=drf_status.HTTP_403_FORBIDDEN
                )

            return Response(
                {"detail": "You do not have permission to view this class report."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        elif request.method == 'POST':
            # Only the assigned instructor or admin can submit/update the teacher report
            if not (is_admin or is_instructor):
                return Response(
                    {"detail": "Only the assigned instructor or administrator can submit a class report."},
                    status=drf_status.HTTP_403_FORBIDDEN
                )

            topics_covered = request.data.get('topics_covered')
            if not topics_covered:
                return Response(
                    {"topics_covered": "This field is required."},
                    status=drf_status.HTTP_400_BAD_REQUEST
                )

            report, created = LiveClassReport.objects.get_or_create(
                live_class=live_class,
                defaults={'teacher': user, 'topics_covered': topics_covered}
            )

            if not created:
                report.topics_covered = topics_covered

            if not report.teacher:
                report.teacher = user

            if 'student_engagement' in request.data:
                report.student_engagement = request.data.get('student_engagement')
            if 'engagement_notes' in request.data:
                report.engagement_notes = request.data.get('engagement_notes', '')
            if 'homework_instructions' in request.data:
                report.homework_instructions = request.data.get('homework_instructions', '')
            if 'areas_of_improvement' in request.data:
                report.areas_of_improvement = request.data.get('areas_of_improvement', '')

            report.save()

            return Response(
                LiveClassReportSerializer(report).data,
                status=drf_status.HTTP_201_CREATED if created else drf_status.HTTP_200_OK
            )

    @action(detail=True, methods=['post'], url_path='toggle-report-visibility')
    def toggle_report_visibility(self, request, pk=None):
        from django.utils import timezone
        live_class = self.get_object()
        user = request.user
        is_admin = bool(user.is_superuser or user.is_staff)
        is_assigned_mentor = bool(live_class.batch and live_class.batch.mentor_id == user.id)

        if not (is_admin or is_assigned_mentor):
            return Response(
                {"detail": "Only the assigned batch mentor or an administrator can toggle student visibility."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        report = getattr(live_class, 'report', None)
        if not report:
            return Response(
                {"detail": "No report has been submitted for this live class yet."},
                status=drf_status.HTTP_404_NOT_FOUND
            )

        was_visible = report.is_visible_to_students
        if 'is_visible_to_students' in request.data:
            val = request.data.get('is_visible_to_students')
            if isinstance(val, str):
                val = val.lower() in ('true', '1', 'yes')
            report.is_visible_to_students = bool(val)
        else:
            report.is_visible_to_students = not report.is_visible_to_students

        if 'mentor_feedback' in request.data:
            report.mentor_feedback = request.data.get('mentor_feedback', '')

        # "Shared by" names whoever last changed what students see; saving only
        # the mentor feedback keeps it.
        if report.is_visible_to_students != was_visible:
            report.visible_to_students_toggled_at = timezone.now()
            report.visible_to_students_toggled_by = user
        report.save()

        return Response(LiveClassReportSerializer(report).data)

    @action(detail=True, methods=['post'])
    def cancel(self, request, pk=None):
        from django.db import transaction
        from notifications.services import LiveClassNotificationService

        live_class = self.get_object()
        if live_class.status != LiveClass.ClassStatus.SCHEDULED:
            return Response(
                {"error": f"Cannot transition to CANCELLED from {live_class.status}."},
                status=status.HTTP_400_BAD_REQUEST
            )
        with transaction.atomic():
            live_class.status = LiveClass.ClassStatus.CANCELLED
            live_class.cancellation_reason = request.data.get('reason', '')
            live_class.save()

        # Release the Zoom meeting and its pool host (outside any transaction).
        zoom_teardown = None
        if live_class.meeting_provider == LiveClass.MeetingProvider.ZOOM:
            zoom_teardown = _teardown_zoom_for_cancelled_class(live_class.id, live_class.cancellation_reason)
            live_class.refresh_from_db()

        def dispatch_cancellation():
            LiveClassNotificationService.notify_cancelled(live_class)

        connection = transaction.get_connection()
        if connection.in_atomic_block:
            transaction.on_commit(dispatch_cancellation)
        else:
            dispatch_cancellation()

        data = dict(self.get_serializer(live_class).data)
        if zoom_teardown is not None:
            data['zoom_teardown'] = zoom_teardown
        return Response(data)

    @action(detail=True, methods=['post'], url_path='cancel-series')
    def cancel_series(self, request, pk=None):
        """
        Phase 2: cancels every still-SCHEDULED occurrence sharing this
        class's RecurrenceRule (including this one). One-off classes (no
        recurrence_rule) simply cancel themselves, same as `cancel`.
        """
        from django.db import transaction
        from notifications.services import LiveClassNotificationService

        live_class = self.get_object()
        reason = request.data.get('reason', '')

        if not live_class.recurrence_rule_id:
            siblings = LiveClass.objects.filter(pk=live_class.pk)
        else:
            siblings = LiveClass.objects.filter(
                recurrence_rule_id=live_class.recurrence_rule_id,
                status=LiveClass.ClassStatus.SCHEDULED
            )

        cancelled = []
        with transaction.atomic():
            for occ in siblings.select_for_update():
                if occ.status != LiveClass.ClassStatus.SCHEDULED:
                    continue
                occ.status = LiveClass.ClassStatus.CANCELLED
                occ.cancellation_reason = reason
                occ.save()
                cancelled.append(occ)

        # Release each occurrence's Zoom meeting and pool host -- after the commit above,
        # never inside it (the teardown makes HTTP calls).
        zoom_teardown = {}
        for occ in cancelled:
            if occ.meeting_provider == LiveClass.MeetingProvider.ZOOM:
                zoom_teardown[occ.id] = _teardown_zoom_for_cancelled_class(occ.id, reason)
                occ.refresh_from_db()
        unreleased = {k: v["status"] for k, v in zoom_teardown.items()
                      if v["status"] not in ("RELEASED", "NOT_PROVISIONED")}
        if unreleased:
            logger.warning(f"[LiveClassCancelSeries] Zoom teardown not confirmed for: {unreleased}")

        def dispatch():
            # One cancellation WhatsApp per student (the earliest class); in-app for each.
            first_id = min(cancelled, key=lambda c: c.scheduled_start).id if cancelled else None
            for occ in cancelled:
                LiveClassNotificationService.notify_cancelled(occ, send_whatsapp=(occ.id == first_id))

        connection = transaction.get_connection()
        if connection.in_atomic_block:
            transaction.on_commit(dispatch)
        else:
            dispatch()

        serializer = self.get_serializer(cancelled, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=['post'])
    def reschedule(self, request, pk=None):
        from django.db import transaction
        from notifications.services import LiveClassNotificationService

        live_class = self.get_object()
        if live_class.status != LiveClass.ClassStatus.SCHEDULED:
            return Response(
                {"detail": "Only scheduled live classes can be rescheduled."},
                status=status.HTTP_400_BAD_REQUEST
            )

        new_scheduled_start_str = request.data.get('scheduled_start')
        new_duration = request.data.get('duration_minutes')
        from django.utils.dateparse import parse_datetime
        new_start_dt = parse_datetime(new_scheduled_start_str) if new_scheduled_start_str else None
        if new_scheduled_start_str and not new_start_dt:
            return Response({"scheduled_start": ["Invalid date/time format."]}, status=status.HTTP_400_BAD_REQUEST)

        # Phase B.4: If Zoom meeting exists and time/duration changes, invoke replace_zoom_meeting
        if (
            live_class.meeting_provider == LiveClass.MeetingProvider.ZOOM
            and live_class.zoom_meeting_id
            and (new_start_dt or new_duration)
        ):
            from courses.services.zoom_lifecycle import (
                replace_zoom_meeting,
                HostCapacityExhaustedError,
                ZeroTeardownInvariantViolation,
                ZoomLifecycleError,
            )
            target_start = new_start_dt or live_class.scheduled_start
            target_dur = int(new_duration) if new_duration else live_class.duration_minutes
            try:
                replace_zoom_meeting(
                    live_class_id=live_class.id,
                    new_start_time=target_start,
                    new_duration=target_dur
                )
            except HostCapacityExhaustedError as e:
                return Response(
                    {"error": f"No Zoom host available for the new timeslot: {str(e)}"},
                    status=drf_status.HTTP_409_CONFLICT
                )
            except ZeroTeardownInvariantViolation as e:
                return Response(
                    {"error": f"Rescheduling conflict: {str(e)}"},
                    status=drf_status.HTTP_409_CONFLICT
                )
            except Exception as e:
                return Response(
                    {"error": f"Zoom rescheduling error: {str(e)}"},
                    status=drf_status.HTTP_500_INTERNAL_SERVER_ERROR
                )

        with transaction.atomic():
            locked_class = LiveClass.objects.select_for_update().get(pk=live_class.pk)

            if locked_class.status != LiveClass.ClassStatus.SCHEDULED:
                return Response(
                    {"detail": "Only scheduled live classes can be rescheduled."},
                    status=status.HTTP_400_BAD_REQUEST
                )

            old_scheduled_start = locked_class.scheduled_start

            serializer = self.get_serializer(locked_class, data=request.data, partial=True)
            serializer.is_valid(raise_exception=True)
            updated_class = serializer.save()

            if updated_class.scheduled_start != old_scheduled_start:
                def dispatch_reschedule():
                    LiveClassNotificationService.notify_rescheduled(updated_class, old_scheduled_start)
                    _schedule_class_reminders(updated_class)
                transaction.on_commit(dispatch_reschedule)

        serializer = self.get_serializer(updated_class)
        return Response(serializer.data)

    @action(detail=False, methods=['get'])
    def today(self, request):
        import datetime

        today_local = timezone.localdate()
        start_of_day = timezone.make_aware(datetime.datetime.combine(today_local, datetime.time.min))
        end_of_day = timezone.make_aware(datetime.datetime.combine(today_local, datetime.time.max))

        queryset = self.filter_queryset(self.get_queryset())
        queryset = queryset.filter(
            scheduled_start__gte=start_of_day, scheduled_start__lte=end_of_day
        ).order_by('scheduled_start')

        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)

        serializer = self.get_serializer(queryset, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=['get', 'post'], url_path='attendance')
    def attendance(self, request, pk=None):
        """
        GET: instructor/admin see every student's record; a student sees
        only their own row (backend-enforced, not just hidden client-side).
        POST: instructor/admin only, mark one or many records (a plain
        object or a list of {student, status, notes}); upserts so re-marking
        is safe.
        """
        live_class = self.get_object()
        user = request.user
        is_manager = bool(user.is_superuser or user.is_staff or (live_class.batch and live_class.batch.instructor == user) or teaches_live_class(user, live_class))

        if request.method == 'GET':
            from courses.services.attendance_outcome import roster_without_records, virtual_record
            if live_class.status == LiveClass.ClassStatus.COMPLETED or is_manager:
                self._refresh_open_attendance_durations(live_class)
            qs = Attendance.objects.filter(live_class=live_class).select_related('student').prefetch_related('sessions')
            if not is_manager:
                qs = qs.filter(student=user)
            data = list(AttendanceSerializer(qs, many=True).data)
            # Roster students with no record are NOT_VERIFIED (read-only; nothing is created).
            if is_manager or live_class.status == LiveClass.ClassStatus.COMPLETED:
                missing = roster_without_records(live_class, [row['student'] for row in data])
                if not is_manager:
                    missing = [u for u in missing if u.pk == user.pk]
                data += [virtual_record(live_class, u) for u in missing]
            return Response(data)

        if not is_manager:
            return Response({"detail": "Only the instructor or admin can mark attendance."}, status=drf_status.HTTP_403_FORBIDDEN)

        records = request.data if isinstance(request.data, list) else [request.data]
        results = []
        for rec in records:
            # A record without a decision (no status, or NOT_VERIFIED) is never
            # saved: a missing status must not become ABSENT.
            if not isinstance(rec, dict) or rec.get('status') in (None, '', Attendance.Status.NOT_VERIFIED):
                continue
            serializer = AttendanceSerializer(data=rec, context={'live_class': live_class})
            serializer.is_valid(raise_exception=True)
            student = serializer.validated_data['student']
            is_duration_manual_raw = rec.get('is_duration_manual')
            if is_duration_manual_raw is None:
                is_duration_manual = bool('duration_minutes' in rec and rec['duration_minutes'] is not None)
            else:
                is_duration_manual = bool(is_duration_manual_raw)

            new_status = serializer.validated_data['status']
            notes = serializer.validated_data.get('notes', '')

            obj, created = Attendance.objects.get_or_create(
                live_class=live_class, student=student,
                defaults={
                    'status': new_status,
                    'duration_minutes': serializer.validated_data.get('duration_minutes', 0),
                    'marked_by': user,
                    'notes': notes,
                    'is_manual_override': True,
                    'is_duration_manual_override': is_duration_manual,
                }
            )
            if not created:
                obj.status = new_status
                obj.is_manual_override = True
                obj.marked_by = user
                if notes:
                    obj.notes = notes
                if is_duration_manual:
                    obj.duration_minutes = serializer.validated_data.get('duration_minutes', obj.duration_minutes)
                    obj.is_duration_manual_override = True
                obj.save()
            results.append(AttendanceSerializer(obj).data)
        return Response(results, status=drf_status.HTTP_200_OK)

    @action(detail=True, methods=['get'], url_path='attendance/live')
    def live_attendance(self, request, pk=None):
        """
        Real-time attendance view for live class admin panel.
        Calculates dynamic duration of active sessions based on server clock.
        Provides multi-session breakdown and unmatched attendees for admin resolution.
        """
        live_class = self.get_object()
        user = request.user
        is_manager = bool(
            user.is_superuser
            or user.is_staff
            or (live_class.batch and live_class.batch.instructor == user)
            or live_class.instructor == user
            or teaches_live_class(user, live_class)
        )
        if not is_manager:
            return Response(
                {"detail": "Only the instructor or admin can view live attendance."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        self._refresh_open_attendance_durations(live_class)
        now = timezone.now()

        from courses.models import Attendance, AttendanceSession, UnmatchedZoomParticipant
        from courses.services.attendance_classification import evidence_cutoff
        from courses.services.attendance_outcome import (
            display_status, roster_without_records, student_display_name,
            suggested_status as outcome_suggested_status,
        )

        qs = (
            Attendance.objects.filter(live_class=live_class)
            .select_related('student')
            .prefetch_related('sessions')
        )

        total_enrolled = qs.count()
        currently_connected = 0
        total_joined = 0
        students_data = []

        for att in qs:
            student = att.student
            sessions_qs = att.sessions.all().order_by('join_time')
            session_list = []
            calculated_total_sec = 0

            has_active_session = False
            for s in sessions_qs:
                dur = s.calculate_duration(now)
                if s.is_active:
                    has_active_session = True
                session_list.append({
                    "id": s.id,
                    "session_id": s.session_id,
                    "join_time": s.join_time.isoformat() if s.join_time else None,
                    "leave_time": s.leave_time.isoformat() if s.leave_time else None,
                    "duration_seconds": dur,
                    "is_active": s.is_active,
                    "source": s.source
                })

            if has_active_session or att.is_currently_in_class:
                currently_connected += 1
            if att.first_joined_at or att.joined_at or len(session_list) > 0:
                total_joined += 1

            # Union of session intervals (webhook + report + linked sessions overlap
            # for the same attendance), the same figure the classifier uses.
            calculated_total_sec = att.calculate_total_duration_seconds(current_time=evidence_cutoff(att, now))
            raw_zoom_min = int(calculated_total_sec // 60)
            total_min = raw_zoom_min
            is_dur_manual = getattr(att, 'is_duration_manual_override', False)
            if is_dur_manual:
                total_min = att.duration_minutes
                calculated_total_sec = (total_min or 0) * 60

            hours = total_min // 60
            mins = total_min % 60
            formatted_duration = f"{hours}h {mins}m" if hours > 0 else f"{mins}m"

            phone = getattr(student, 'phone_number', None) or getattr(student, 'phone', None) or student.username
            student_code = getattr(student, 'student_code', None) or f"NATYA-{student.id:04d}"
            full_name = f"{student.first_name} {student.last_name}".strip() or student.username

            metrics = live_class.calculate_attendance_metrics(calculated_total_sec)

            students_data.append({
                "student_id": student.id,
                "student_name": full_name,
                "student_code": student_code,
                "phone_number": phone,
                "status": display_status(att),
                "recorded_status": att.status,
                "is_currently_connected": has_active_session or att.is_currently_in_class,
                "first_joined_at": att.first_joined_at.isoformat() if att.first_joined_at else (att.joined_at.isoformat() if att.joined_at else None),
                "last_left_at": att.last_left_at.isoformat() if att.last_left_at else (att.left_at.isoformat() if att.left_at else None),
                "total_duration_seconds": calculated_total_sec,
                "total_duration_minutes": total_min,
                "zoom_duration_minutes": raw_zoom_min,
                "formatted_duration": formatted_duration,
                "reconnect_count": max(0, len(session_list) - 1),
                "is_manual_override": att.is_manual_override,
                "is_duration_manual_override": is_dur_manual,
                "reconciliation_status": att.reconciliation_status,
                "sessions": session_list,
                "attendance_percentage": metrics["attendance_percentage"],
                "suggested_status": outcome_suggested_status(att, metrics),
            })

        # Roster students with no record: NOT_VERIFIED, shown without creating anything.
        zero_metrics = live_class.calculate_attendance_metrics(0)
        for student in roster_without_records(live_class, [row["student_id"] for row in students_data]):
            phone = getattr(student, 'phone_number', None) or getattr(student, 'phone', None) or student.username
            students_data.append({
                "student_id": student.id,
                "student_name": student_display_name(student),
                "student_code": getattr(student, 'student_code', None) or f"NATYA-{student.id:04d}",
                "phone_number": phone,
                "status": Attendance.Status.NOT_VERIFIED,
                "recorded_status": None,
                "is_currently_connected": False,
                "first_joined_at": None,
                "last_left_at": None,
                "total_duration_seconds": 0,
                "total_duration_minutes": 0,
                "zoom_duration_minutes": 0,
                "formatted_duration": "0m",
                "reconnect_count": 0,
                "is_manual_override": False,
                "is_duration_manual_override": False,
                "reconciliation_status": None,
                "sessions": [],
                "attendance_percentage": zero_metrics["attendance_percentage"],
                "suggested_status": Attendance.Status.NOT_VERIFIED,
            })
        total_enrolled = len(students_data)

        unmatched_qs = UnmatchedZoomParticipant.objects.filter(
            live_class=live_class,
            status=UnmatchedZoomParticipant.Status.PENDING
        ).order_by('-created_at')

        unmatched_data = []
        for u in unmatched_qs:
            dur = u.duration_seconds
            if u.is_active and u.join_time:
                dur = max(dur, int((now - u.join_time).total_seconds()))
            u_hours = (dur // 60) // 60
            u_mins = (dur // 60) % 60
            u_formatted = f"{u_hours}h {u_mins}m" if u_hours > 0 else f"{u_mins}m"

            # Identify suggested enrolled student for admin convenience (without auto-linking)
            suggested_id = None
            suggested_reason = None
            # A suggestion only (the admin still confirms). Never based on display
            # or device names; a join click counts only when exactly one student
            # clicked Join around this participant's join time.
            if u.join_time:
                from datetime import timedelta
                from courses.models import LiveClassJoinIntent
                intents = list(
                    LiveClassJoinIntent.objects.filter(
                        live_class=live_class,
                        created_at__gte=u.join_time - timedelta(minutes=15),
                        created_at__lte=u.join_time + timedelta(minutes=15),
                    ).select_related('student')
                )
                distinct_students = {i.student_id for i in intents}
                if len(distinct_students) == 1:
                    intent = intents[0]
                    suggested_id = intent.student.id
                    suggested_reason = f"Only student who clicked 'Join Class' around then ({intent.created_at.strftime('%H:%M')})"

            unmatched_data.append({
                "id": u.id,
                "zoom_participant_uuid": u.zoom_participant_uuid,
                "participant_name": u.participant_name,
                "participant_email": u.participant_email,
                "join_time": u.join_time.isoformat() if u.join_time else None,
                "leave_time": u.leave_time.isoformat() if u.leave_time else None,
                "duration_seconds": dur,
                "formatted_duration": u_formatted,
                "is_active": u.is_active,
                "suggested_student_id": suggested_id,
                "suggested_reason": suggested_reason
            })

        effective_threshold = live_class.get_effective_min_attendance_percentage()
        from courses.models import AttendanceConfiguration
        global_threshold = AttendanceConfiguration.get_default_percentage()

        from courses.services.conducted_time import get_conducted_time
        try:
            conducted = get_conducted_time(live_class, now=now)
        except Exception as ct_err:  # display-only; never break the attendance view
            logger.warning(f"[LiveAttendance] Could not derive conducted time for LiveClass #{live_class.id}: {ct_err}")
            conducted = None

        return Response({
            "live_class": {
                "id": live_class.id,
                "title": live_class.title,
                "scheduled_start": live_class.scheduled_start.isoformat() if live_class.scheduled_start else None,
                "duration_minutes": live_class.duration_minutes or 60,
                "status": live_class.status,
                "min_attendance_percentage": live_class.min_attendance_percentage,
                "effective_min_attendance_percentage": effective_threshold,
            },
            "class_status": live_class.status,
            "scheduled_duration": live_class.duration_minutes or 60,
            # Actual meeting time from Zoom start/end webhooks (None if unknown).
            "conducted": conducted,
            # Automatic Zoom attendance (join/leave webhooks + participant
            # report) only runs when this server flag is on.
            "zoom_attendance_enabled": bool(getattr(settings, 'ENABLE_ZOOM_ATTENDANCE_V2', False)),
            "effective_threshold": effective_threshold,
            "global_default_threshold": global_threshold,
            "is_threshold_overridden": False,
            "server_timestamp": now.isoformat(),
            "total_enrolled": total_enrolled,
            "currently_connected_count": currently_connected,
            "total_joined_count": total_joined,
            "unmatched_count": len(unmatched_data),
            "students": students_data,
            "unmatched_participants": unmatched_data
        }, status=drf_status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='attendance/link-unmatched')
    def link_unmatched(self, request, pk=None):
        """
        Manually link an UnmatchedZoomParticipant to an enrolled student.
        """
        from courses.services.zoom_attendance import ZoomAttendanceService
        from courses.models import UnmatchedZoomParticipant
        from django.contrib.auth import get_user_model
        User = get_user_model()

        live_class = self.get_object()
        user = request.user
        is_manager = bool(
            user.is_superuser
            or user.is_staff
            or (live_class.batch and live_class.batch.instructor == user)
            or live_class.instructor == user
            or teaches_live_class(user, live_class)
        )
        if not is_manager:
            return Response(
                {"detail": "Only the instructor or admin can link unmatched participants."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        unmatched_id = request.data.get('unmatched_id')
        student_id = request.data.get('student_id')

        if not unmatched_id or not student_id:
            return Response(
                {"error": "Both unmatched_id and student_id are required."},
                status=drf_status.HTTP_400_BAD_REQUEST
            )
        # The queue record must belong to this class (no cross-class linking by id).
        if not UnmatchedZoomParticipant.objects.filter(id=unmatched_id, live_class=live_class).exists():
            return Response({"error": "Unmatched participant not found."}, status=drf_status.HTTP_404_NOT_FOUND)

        try:
            att, unmatched = ZoomAttendanceService.link_unmatched_participant(
                unmatched_id=unmatched_id,
                student_id=student_id,
                admin_user=user
            )
            return Response({
                "status": "success",
                "message": f"Successfully linked {unmatched.participant_name or unmatched.zoom_participant_uuid} to {att.student.username}",
                "attendance_id": att.id,
                "duration_minutes": att.duration_minutes,
                "attendance_status": att.status,
                "learned_identity": getattr(unmatched, "learned_identity", None),
            }, status=drf_status.HTTP_200_OK)
        except UnmatchedZoomParticipant.DoesNotExist:
            return Response({"error": "Unmatched participant not found."}, status=drf_status.HTTP_404_NOT_FOUND)
        except User.DoesNotExist:
            return Response({"error": "Student not found."}, status=drf_status.HTTP_404_NOT_FOUND)
        except ValueError as val_err:
            return Response({"error": str(val_err)}, status=drf_status.HTTP_400_BAD_REQUEST)
        except Exception as e:
            logger.error(f"[LinkUnmatched] Error linking participant #{unmatched_id}: {e}", exc_info=True)
            return Response({"error": "Failed to link participant."}, status=drf_status.HTTP_500_INTERNAL_SERVER_ERROR)

    @action(detail=True, methods=['post'], url_path='attendance/ignore-unmatched')
    def ignore_unmatched(self, request, pk=None):
        """
        Dismiss an unmatched Zoom participant from the review queue (e.g. a
        guest, an observer or a teacher's second device). Never counted.
        """
        from courses.services.zoom_attendance import ZoomAttendanceService
        from courses.models import UnmatchedZoomParticipant

        live_class = self.get_object()
        user = request.user
        is_manager = bool(
            user.is_superuser
            or user.is_staff
            or (live_class.batch and live_class.batch.instructor == user)
            or live_class.instructor == user
            or teaches_live_class(user, live_class)
        )
        if not is_manager:
            return Response(
                {"detail": "Only the instructor or admin can ignore unmatched participants."},
                status=drf_status.HTTP_403_FORBIDDEN
            )
        unmatched_id = request.data.get('unmatched_id')
        if not unmatched_id or not UnmatchedZoomParticipant.objects.filter(id=unmatched_id, live_class=live_class).exists():
            return Response({"error": "Unmatched participant not found."}, status=drf_status.HTTP_404_NOT_FOUND)
        try:
            unmatched = ZoomAttendanceService.ignore_unmatched_participant(unmatched_id=unmatched_id, admin_user=user)
        except ValueError as val_err:
            return Response({"error": str(val_err)}, status=drf_status.HTTP_400_BAD_REQUEST)
        return Response({"status": "ignored", "unmatched_id": unmatched.id}, status=drf_status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='attendance/reconcile')
    def reconcile_attendance(self, request, pk=None):
        """
        Manually trigger Zoom Past Meeting Participants Report reconciliation.
        """
        from courses.services.zoom_attendance import ZoomAttendanceService
        live_class = self.get_object()
        user = request.user
        is_manager = bool(
            user.is_superuser
            or user.is_staff
            or (live_class.batch and live_class.batch.instructor == user)
            or live_class.instructor == user
            or teaches_live_class(user, live_class)
        )
        if not is_manager:
            return Response(
                {"detail": "Only the instructor or admin can trigger attendance reconciliation."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        if not getattr(settings, 'ENABLE_ZOOM_ATTENDANCE_V2', False):
            return Response(
                {"status": "disabled", "message": "Zoom Attendance V2 is currently disabled in production via ENABLE_ZOOM_ATTENDANCE_V2 feature flag."},
                status=drf_status.HTTP_200_OK
            )

        from courses.services.zoom_attendance import ZoomTransientError
        try:
            result = ZoomAttendanceService.reconcile_meeting_participants(live_class)
        except ZoomTransientError as exc:
            return Response(
                {"status": "retry_later", "message": f"Zoom is temporarily unavailable ({exc}). Please try again in a few minutes."},
                status=drf_status.HTTP_200_OK,
            )
        return Response(result, status=drf_status.HTTP_200_OK)

    @action(detail=True, methods=['get', 'post', 'patch'], url_path='attendance-threshold')
    def attendance_threshold(self, request, pk=None):
        """
        GET: Returns the threshold that applies to this live class (always the
        global setting). POST/PATCH: rejected -- per-class overrides are retired.
        Authorized for Admin, SuperUser, or Class Instructor.
        """
        live_class = self.get_object()
        user = request.user
        is_manager = bool(
            user.is_superuser
            or user.is_staff
            or (live_class.batch and live_class.batch.instructor == user)
            or live_class.instructor == user
            or teaches_live_class(user, live_class)
        )
        if not is_manager:
            return Response(
                {"detail": "Only an administrator or the assigned instructor can view or edit attendance thresholds."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        from courses.models import AttendanceConfiguration

        if request.method == 'GET':
            return Response({
                "live_class_id": live_class.id,
                "title": live_class.title,
                "scheduled_duration_minutes": live_class.duration_minutes or 60,
                "global_default_percentage": AttendanceConfiguration.get_default_percentage(),
                "min_attendance_percentage": live_class.min_attendance_percentage,
                "effective_min_attendance_percentage": live_class.get_effective_min_attendance_percentage(),
                "is_override": False
            }, status=drf_status.HTTP_200_OK)

        # POST / PATCH: per-class thresholds are retired -- the global
        # Attendance Settings value applies to every class.
        return Response(
            {"detail": "Per-class attendance thresholds are no longer supported. "
                       "Change the global threshold in Attendance Settings."},
            status=drf_status.HTTP_400_BAD_REQUEST
        )

    @action(detail=True, methods=['post'], url_path='recording')
    def recording(self, request, pk=None):
        """Attach a recording URL -- instructor/admin only. Notifies assigned students, reusing NotificationService."""
        live_class = self.get_object()
        user = request.user
        if not (user.is_superuser or user.is_staff or (live_class.batch and live_class.batch.instructor == user) or teaches_live_class(user, live_class)):
            return Response({"detail": "Only the instructor or admin can attach a recording."}, status=drf_status.HTTP_403_FORBIDDEN)

        recording_url = request.data.get('recording_url')
        if not recording_url:
            return Response({"error": "recording_url is required."}, status=drf_status.HTTP_400_BAD_REQUEST)

        live_class.recording_url = recording_url
        live_class.recording_uploaded_at = timezone.now()
        live_class.save(update_fields=['recording_url', 'recording_uploaded_at'])

        from notifications.services import NotificationService
        from notifications.models import NotificationType
        if live_class.batch:
            for lbs in live_class.batch.students.filter(student__is_active=True).select_related('student'):
                try:
                    NotificationService.create_notification(
                        recipient=lbs.student,
                        title=f"Recording available: {live_class.title}",
                        body=f"The recording for your live class in {live_class.course.title} is now available.",
                        notification_type=NotificationType.LIVE_CLASS,
                        action_url=f"/live-classes",
                        idempotency_key=f"liveclass:{live_class.id}:recording:{lbs.student.id}"
                    )
                except Exception:
                    pass

        return Response(self.get_serializer(live_class).data)

    @action(detail=True, methods=['get'], url_path='recording-access')
    def recording_access(self, request, pk=None):
        """Student-only: a playback URL for this class's recording, or 403.

        Recording permission is checked on its own (batch membership, course not
        paused, recording exists; courses.services.live_recording_access), not
        through the live-class queryset. Teachers/admins keep using recording_url.
        """
        from .services.live_recording_access import (
            NO_RECORDING_ACCESS_CODE, NO_RECORDING_ACCESS_MESSAGE, PLAYBACK_URL_EXPIRES_IN,
            is_recording_manager, recording_playback_url, student_can_play_recording,
        )
        denied = Response(
            {"detail": NO_RECORDING_ACCESS_MESSAGE, "code": NO_RECORDING_ACCESS_CODE},
            status=drf_status.HTTP_403_FORBIDDEN,
        )
        user = request.user
        if is_recording_manager(user):
            return Response(
                {"detail": "This endpoint is for students. Teachers and admins use the class's recording link."},
                status=drf_status.HTTP_403_FORBIDDEN,
            )
        # Same 403 for a missing class and a refused one, so class ids reveal nothing.
        live_class = LiveClass.objects.select_related('batch').filter(pk=pk).first() if str(pk).isdigit() else None
        if live_class is None or not student_can_play_recording(user, live_class):
            return denied
        response = Response({"url": recording_playback_url(live_class), "expires_in": PLAYBACK_URL_EXPIRES_IN})
        response['Cache-Control'] = 'no-store'
        return response

    @action(detail=False, methods=['get'])
    def upcoming(self, request):
        now = timezone.now()
        queryset = self.filter_queryset(self.get_queryset())
        queryset = queryset.filter(
            Q(status=LiveClass.ClassStatus.SCHEDULED, scheduled_start__gte=now) |
            Q(status=LiveClass.ClassStatus.LIVE)
        ).order_by('scheduled_start')

        page = self.paginate_queryset(queryset)
        if page is not None:
            serializer = self.get_serializer(page, many=True)
            return self.get_paginated_response(serializer.data)

        serializer = self.get_serializer(queryset, many=True)
        return Response(serializer.data)

    @action(detail=False, methods=['get'], url_path='upcoming-by-batch')
    def upcoming_by_batch(self, request):
        """
        For the admin Batches tab: every batch's next upcoming class and how
        many upcoming classes it has, in one small response. The tab used to
        page through every upcoming class, 100 at a time and one request after
        another, just to work this out.

        Same classes as `upcoming` (live, or scheduled from now on), scoped by
        get_queryset like every other list. Only display fields: no meeting or
        host links.
        """
        from rest_framework import serializers as drf_serializers
        now = timezone.now()
        queryset = self.filter_queryset(self.get_queryset()).filter(batch__isnull=False).filter(
            Q(status=LiveClass.ClassStatus.SCHEDULED, scheduled_start__gte=now) |
            Q(status=LiveClass.ClassStatus.LIVE)
        )
        # Sorted here, not in SQL: the teacher/student lists use DISTINCT, and
        # Postgres rejects ORDER BY on columns outside a DISTINCT select list.
        rows = sorted(
            queryset.prefetch_related(None).order_by().values_list('batch_id', 'scheduled_start', 'id')
        )
        counts, next_ids = {}, {}
        for batch_id, _start, class_id in rows:
            if batch_id not in counts:
                counts[batch_id] = 0
                next_ids[batch_id] = class_id
            counts[batch_id] += 1

        def person(u):
            return (u.get_full_name() or u.username) if u else ""

        as_datetime = drf_serializers.DateTimeField().to_representation
        results = []
        next_classes = LiveClass.objects.filter(pk__in=next_ids.values()).select_related('instructor', 'batch__instructor')
        for lc in next_classes:
            results.append({
                'batch': lc.batch_id,
                'upcoming_count': counts[lc.batch_id],
                'next': {
                    'id': lc.id,
                    'batch': lc.batch_id,
                    'title': lc.title,
                    'scheduled_start': as_datetime(lc.scheduled_start),
                    'duration_minutes': lc.duration_minutes,
                    'status': lc.status,
                    'instructor_name': person(lc.instructor) or person(lc.batch.instructor),
                },
            })
        results.sort(key=lambda r: r['batch'])
        return Response(results)

    @action(detail=False, methods=['get'])
    def history(self, request):
        """Completed classes, newest first; optional filters in services/class_history_filters.py."""
        from .services.class_history_filters import apply_history_filters
        course = (request.query_params.get('course') or '').strip()
        if course and not course.isdigit():
            return Response({'course': ["Use the course's ID."]}, status=drf_status.HTTP_400_BAD_REQUEST)
        queryset = self.filter_queryset(self.get_queryset())
        queryset = apply_history_filters(queryset.filter(status=LiveClass.ClassStatus.COMPLETED), request.query_params)

        page = self.paginate_queryset(queryset)
        rows = page if page is not None else list(queryset)
        serializer = self.get_serializer(rows, many=True, context=self._history_context(rows))
        if page is not None:
            return self.get_paginated_response(serializer.data)
        return Response(serializer.data)

    def _history_context(self, rows):
        """Adds actual Zoom minutes and pending unmatched-participant counts for a page of classes."""
        context = self.get_serializer_context()
        from courses.models import UnmatchedZoomParticipant
        from courses.services.conducted_time import bulk_conducted_minutes
        try:
            context['conducted_minutes'] = bulk_conducted_minutes(rows)
        except Exception as exc:  # display-only
            logger.warning(f"[LiveClassHistory] Could not derive conducted time: {exc}")
            context['conducted_minutes'] = {}
        context['unmatched_counts'] = dict(
            UnmatchedZoomParticipant.objects
            .filter(live_class_id__in=[lc.id for lc in rows], status=UnmatchedZoomParticipant.Status.PENDING)
            .values('live_class_id').annotate(n=Count('id')).values_list('live_class_id', 'n')
        )
        return context

    @action(detail=True, methods=['post'], url_path='sync-recording')
    def sync_recording(self, request, pk=None):
        try:
            live_class = self.get_object()
            from courses.services.recording import ZoomRecordingService
            success, result = ZoomRecordingService.sync_meeting_recordings(live_class)
            if success:
                live_class.refresh_from_db()
                serializer = self.get_serializer(live_class)
                return Response({
                    "message": "Zoom recording successfully downloaded and saved to AWS S3.",
                    "recording_url": result,
                    "data": serializer.data
                }, status=drf_status.HTTP_200_OK)
            else:
                return Response({"error": result}, status=drf_status.HTTP_400_BAD_REQUEST)
        except Exception as e:
            logger.exception(f"Error syncing Zoom recording for LiveClass #{pk}: {e}")
            return Response({"error": f"Failed to sync recording: {str(e)}"}, status=drf_status.HTTP_400_BAD_REQUEST)

    @action(detail=False, methods=['post'], url_path='auto-sync-pending')
    def auto_sync_pending(self, request):
        from datetime import timedelta
        from django.utils import timezone
        from courses.services.recording import ZoomRecordingService

        cutoff = timezone.now() - timedelta(days=3)
        pending_classes = LiveClass.objects.filter(
            status=LiveClass.ClassStatus.COMPLETED,
            meeting_provider=LiveClass.MeetingProvider.ZOOM,
            recording_url__in=['', None],
            scheduled_start__gte=cutoff
        ).order_by('-scheduled_start')[:10]

        count = 0
        for lc in pending_classes:
            ZoomRecordingService.auto_sync_live_class_recording(lc.id, max_retries=4, delay_seconds=15)
            count += 1

        return Response({
            "queued": count,
            "message": f"Auto-sync initiated for {count} completed class(es)."
        }, status=drf_status.HTTP_200_OK)

    # ---- Manual recording upload (services/manual_recordings.py) ----
    @action(detail=False, methods=['post'], url_path='recording-upload/start')
    def recording_upload_start(self, request):
        """Step 1: {batch | live_class, file_name, file_size} -> presigned S3 PUT link + token."""
        from .services.manual_recordings import UploadError, start_upload
        batch = live_class = None
        try:
            if request.data.get('live_class'):
                live_class = LiveClass.objects.select_related('batch').filter(pk=int(request.data['live_class'])).first()
                if live_class is None:
                    return Response({'detail': 'That class no longer exists.'}, status=drf_status.HTTP_404_NOT_FOUND)
            elif request.data.get('batch'):
                batch = LiveBatch.objects.filter(pk=int(request.data['batch'])).first()
                if batch is None:
                    return Response({'detail': 'That batch no longer exists.'}, status=drf_status.HTTP_404_NOT_FOUND)
        except (TypeError, ValueError):
            return Response({'detail': 'Choose a batch.'}, status=drf_status.HTTP_400_BAD_REQUEST)
        try:
            data = start_upload(
                request.user, batch=batch, live_class=live_class,
                file_name=str(request.data.get('file_name') or ''), file_size=request.data.get('file_size'),
            )
        except UploadError as exc:
            return Response({'detail': exc.message}, status=exc.status)
        return Response(data)

    @action(detail=False, methods=['post'], url_path='recording-upload/finish')
    def recording_upload_finish(self, request):
        """
        Step 2, after the browser's PUT: {upload_token, live_class?, scheduled_start?,
        duration_minutes?, title?} -> the class the recording now belongs to.
        """
        from django.utils.dateparse import parse_datetime
        from .services.manual_recordings import UploadError, finish_upload
        start = None
        raw_start = request.data.get('scheduled_start')
        if raw_start:
            start = parse_datetime(str(raw_start))
            if start is None or timezone.is_naive(start):
                return Response({'detail': 'Choose a valid date and time.'}, status=drf_status.HTTP_400_BAD_REQUEST)
        live_class_id = request.data.get('live_class') or None
        try:
            live_class_id = int(live_class_id) if live_class_id else None
        except (TypeError, ValueError):
            return Response({'detail': 'Choose a valid class.'}, status=drf_status.HTTP_400_BAD_REQUEST)
        try:
            live_class = finish_upload(
                request.user, request.data.get('upload_token'), live_class_id=live_class_id,
                scheduled_start=start, duration_minutes=request.data.get('duration_minutes'),
                title=str(request.data.get('title') or ''),
            )
        except UploadError as exc:
            return Response({'detail': exc.message}, status=exc.status)
        return Response(self.get_serializer(live_class).data, status=drf_status.HTTP_201_CREATED)

    @action(detail=False, methods=['get'], url_path='recording-upload/classes')
    def recording_upload_classes(self, request):
        """The batch's classes between ?start= and ?end= (the chosen day), to attach a recording to."""
        from django.utils.dateparse import parse_datetime
        from .services.manual_recordings import can_upload_for_batch
        try:
            batch = LiveBatch.objects.filter(pk=int(request.query_params.get('batch') or 0)).first()
        except (TypeError, ValueError):
            batch = None
        if batch is None:
            return Response({'detail': 'Choose a batch.'}, status=drf_status.HTTP_400_BAD_REQUEST)
        if not can_upload_for_batch(request.user, batch):
            return Response({'detail': "Only admins and this batch's teachers can upload its recordings."}, status=drf_status.HTTP_403_FORBIDDEN)
        start = parse_datetime(request.query_params.get('start') or '')
        end = parse_datetime(request.query_params.get('end') or '')
        if not start or not end or timezone.is_naive(start) or timezone.is_naive(end) or end <= start:
            return Response({'detail': 'Choose a date.'}, status=drf_status.HTTP_400_BAD_REQUEST)
        rows = (
            LiveClass.objects.filter(batch=batch, scheduled_start__gte=start, scheduled_start__lt=end)
            .exclude(status=LiveClass.ClassStatus.CANCELLED)
            .order_by('scheduled_start')
            .values('id', 'title', 'scheduled_start', 'duration_minutes', 'status', 'recording_url', 'is_recording_only')[:50]
        )
        return Response([
            {
                'id': r['id'], 'title': r['title'], 'scheduled_start': r['scheduled_start'],
                'duration_minutes': r['duration_minutes'], 'status': r['status'],
                'has_recording': bool(r['recording_url']), 'is_recording_only': r['is_recording_only'],
            }
            for r in rows
        ])

    @action(detail=True, methods=['post'], url_path='upload-recording')
    def upload_recording(self, request, pk=None):
        live_class = self.get_object()
        from django.utils import timezone
        import os
        import uuid

        recording_file = request.FILES.get('file')
        direct_url = request.data.get('recording_url')

        if direct_url:
            live_class.recording_url = direct_url.strip()
            live_class.recording_uploaded_at = timezone.now()
            if live_class.status != LiveClass.ClassStatus.COMPLETED:
                live_class.status = LiveClass.ClassStatus.COMPLETED
            live_class.save(update_fields=['recording_url', 'recording_uploaded_at', 'status'])
            serializer = self.get_serializer(live_class)
            return Response(serializer.data, status=drf_status.HTTP_200_OK)

        if not recording_file:
            return Response({"error": "No file or recording_url provided."}, status=drf_status.HTTP_400_BAD_REQUEST)

        from courses.services.recording import ZoomRecordingService
        ext = os.path.splitext(recording_file.name)[1].lower() or '.mp4'
        s3_key = f"recordings/live-classes/{live_class.id}/session_{uuid.uuid4().hex[:8]}{ext}"

        s3_url = ZoomRecordingService.upload_file_to_s3(recording_file, s3_key, content_type='video/mp4')
        live_class.recording_url = s3_url
        live_class.recording_uploaded_at = timezone.now()
        if live_class.status != LiveClass.ClassStatus.COMPLETED:
            live_class.status = LiveClass.ClassStatus.COMPLETED
        live_class.save(update_fields=['recording_url', 'recording_uploaded_at', 'status'])

        serializer = self.get_serializer(live_class)
        return Response(serializer.data, status=drf_status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='join')
    def join_class(self, request, pk=None):
        """
        Invoked when a student clicks 'Join Class' or 'Join Now'.
        Records their presence as PRESENT (or LATE) and records their joined_at timestamp.
        """
        user = request.user
        if not (user.is_superuser or user.is_staff):
            # A student whose access to this class's course is paused is told so
            # (their queryset hides the class, which would otherwise be a 404).
            from .services.course_pause import paused_course_ids, paused_response
            row = LiveClass.objects.filter(pk=pk).values(
                'course_id', 'batch__course_id', 'instructor_id', 'batch__instructor_id',
            ).first()
            if row and user.id not in (row['instructor_id'], row['batch__instructor_id']):
                class_courses = {row['course_id'], row['batch__course_id']} - {None}
                if class_courses & paused_course_ids(user):
                    return paused_response()
        live_class = self.get_object()

        # If user is instructor or staff, allow joining without recording student attendance
        if user.is_superuser or user.is_staff or (live_class.batch and live_class.batch.instructor == user) or live_class.instructor == user or teaches_live_class(user, live_class):
            return Response({
                "status": "host_or_staff",
                "meeting_url": live_class.host_url or live_class.meeting_url
            })

        # Check if student is assigned to batch or enrolled in course
        is_assigned = False
        if live_class.batch and live_class.batch.students.filter(student=user).exists():
            is_assigned = True
        elif live_class.course and live_class.course.enrollments.filter(user=user).exists():
            is_assigned = True
            if live_class.batch:
                try:
                    from courses.models import LiveBatchStudent
                    LiveBatchStudent.objects.get_or_create(batch=live_class.batch, student=user)
                except Exception:
                    pass

        if not is_assigned:
            return Response({"detail": "You are not enrolled in this live class."}, status=drf_status.HTTP_403_FORBIDDEN)

        now = timezone.now()
        from courses.services.zoom_attendance import ZoomAttendanceService

        # Path A: personal Zoom join link (registrant) when personal links are on.
        # Works for phone-only accounts too (an internal registrant email is used).
        registrant = None
        if (
            getattr(settings, 'ENABLE_ZOOM_ATTENDANCE_V2', False)
            and getattr(settings, 'ZOOM_ATTENDANCE_USE_REGISTRATION', False)
        ):
            try:
                registrant = ZoomAttendanceService.register_student_for_meeting(live_class, user)
            except Exception as reg_err:
                logger.warning(f"[JoinClass] Error registering student #{user.id} with Zoom: {reg_err}")

        # Path B: Create secure short-lived JoinIntent
        ip_addr = request.META.get('HTTP_X_FORWARDED_FOR', '').split(',')[0].strip() or request.META.get('REMOTE_ADDR')
        user_agent = request.META.get('HTTP_USER_AGENT', '')
        intent = ZoomAttendanceService.create_join_intent(live_class, user, ip_address=ip_addr, user_agent=user_agent)

        effective_meeting_url = (registrant.join_url if registrant and registrant.join_url else None) or live_class.meeting_url

        instructor = live_class.instructor or (live_class.batch.instructor if live_class.batch else None)

        # Do NOT automatically mark student PRESENT or LATE.
        # Attendance status is strictly an administrative authority decision.
        att, created = Attendance.objects.get_or_create(
            live_class=live_class,
            student=user,
            defaults={
                # Tapping Join is not proof of attendance (and never an absence).
                'status': Attendance.Status.NOT_VERIFIED,
                'joined_at': now,
                'first_joined_at': now,
                'duration_minutes': 1,
                'is_currently_in_class': True,
                'notes': f"Joined session link at {now.strftime('%H:%M')}",
                'marked_by': instructor
            }
        )
        if not created:
            update_fields = ['is_currently_in_class']
            if not att.joined_at:
                att.joined_at = now
                update_fields.append('joined_at')
            if not att.first_joined_at:
                att.first_joined_at = now
                update_fields.append('first_joined_at')
            att.is_currently_in_class = True
            if not getattr(att, 'is_duration_manual_override', False) and not att.is_manual_override and att.duration_minutes == 0:
                att.duration_minutes = 1
                update_fields.append('duration_minutes')
            att.save(update_fields=update_fields)

        return Response({
            "status": "joined",
            "attendance_status": att.status,
            "duration_minutes": att.duration_minutes,
            "joined_at": att.joined_at,
            "meeting_url": effective_meeting_url,
            "join_intent_token": intent.token,
            "registrant_id": registrant.registrant_id if registrant else None
        }, status=drf_status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='heartbeat')
    def heartbeat(self, request, pk=None):
        """
        Called periodically (e.g. every 60s) by student client while attending the live class.
        Increments attended duration_minutes and updates left_at.
        CRITICAL: Never automatically modifies admin-controlled attendance status.
        """
        live_class = self.get_object()
        user = request.user
        try:
            att = Attendance.objects.get(live_class=live_class, student=user)
        except Attendance.DoesNotExist:
            return Response({"status": "not_joined"}, status=drf_status.HTTP_404_NOT_FOUND)

        now = timezone.now()
        att.left_at = now
        att.is_currently_in_class = True
        update_fields = ['left_at', 'is_currently_in_class']

        # Increment duration only if duration is not manually overridden by admin
        if not getattr(att, 'is_duration_manual_override', False) and not att.is_manual_override:
            max_allowed_duration = (live_class.duration_minutes or 60) + 30
            if att.duration_minutes < max_allowed_duration:
                att.duration_minutes += 1
                update_fields.append('duration_minutes')

        # Status is intentionally NEVER altered here to protect admin authority
        att.save(update_fields=update_fields)

        return Response({
            "status": "active",
            "duration_minutes": att.duration_minutes,
            "attendance_status": att.status
        }, status=drf_status.HTTP_200_OK)

    @action(detail=True, methods=['post'], url_path='leave')
    def leave_class(self, request, pk=None):
        live_class = self.get_object()
        user = request.user
        try:
            att = Attendance.objects.get(live_class=live_class, student=user)
            now = timezone.now()
            att.left_at = now
            att.is_currently_in_class = False
            update_fields = ['left_at', 'is_currently_in_class']

            if not getattr(att, 'is_duration_manual_override', False) and not att.is_manual_override and att.joined_at:
                elapsed = int((now - att.joined_at).total_seconds() / 60)
                planned_duration = (live_class.duration_minutes or 60) + 15
                att.duration_minutes = min(max(elapsed, 1), planned_duration)
                update_fields.append('duration_minutes')

            att.save(update_fields=update_fields)
            return Response({"status": "left", "duration_minutes": att.duration_minutes})
        except Attendance.DoesNotExist:
            return Response({"status": "not_joined"}, status=drf_status.HTTP_404_NOT_FOUND)


class IsSuperAdminOrStaffOrReadOnlyBatches(permissions.BasePermission):
    """
    Phase 2: widened so a teacher/mentor can create/manage their OWN
    batches -- "Teacher can create/manage classes assigned to them" /
    "Mentor can create/manage their own mentor sessions". Object-level
    write access for a non-admin is still strictly limited to a batch
    where they are the instructor (LiveBatchSerializer.validate() also
    enforces this at creation time, since has_object_permission never runs
    for a brand-new object on POST).
    """
    def has_permission(self, request, view):
        if not request.user or not request.user.is_authenticated:
            return False
        if request.method in permissions.SAFE_METHODS:
            return True
        return bool(
            request.user.is_superuser or request.user.is_staff
            or getattr(request.user, 'is_teacher', False)
            or getattr(request.user, 'is_mentor', False)
        )

    def has_object_permission(self, request, view, obj):
        if request.user.is_superuser or request.user.is_staff:
            return True
        if getattr(request.user, 'is_teacher', False) or getattr(request.user, 'is_mentor', False):
            if request.method in permissions.SAFE_METHODS:
                from .services.batch_teachers import is_batch_substitute
                return obj.instructor == request.user or obj.mentor == request.user or is_batch_substitute(request.user, obj)
            # Write access to an existing batch: its own instructor or assigned mentor.
            return obj.instructor == request.user or obj.mentor == request.user
        if request.method in permissions.SAFE_METHODS:
            # Student visibility check
            return obj.students.filter(student=request.user).exists()
        return False


class LiveBatchViewSet(viewsets.ModelViewSet):
    serializer_class = LiveBatchSerializer
    permission_classes = [permissions.IsAuthenticated, IsSuperAdminOrStaffOrReadOnlyBatches]

    def get_queryset(self):
        user = self.request.user
        if not user or not user.is_authenticated:
            return LiveBatch.objects.none()

        if user.is_superuser or user.is_staff:
            queryset = LiveBatch.objects.all()
        elif getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False):
            queryset = LiveBatch.objects.filter(
                Q(instructor=user) | Q(mentor=user) | Q(substitute_teachers=user)
            ).distinct()
        else:
            queryset = LiveBatch.objects.filter(students__student=user)

        # Optimize loading with annotations & select_related
        queryset = queryset.annotate(
            student_count=Count('students', distinct=True)
        ).select_related('course', 'instructor', 'mentor').only(
            'id', 'course_id', 'instructor_id', 'mentor_id',
            'batch_type', 'max_participants', 'created_at', 'updated_at',
            'course__id', 'course__title',
            'instructor__id', 'instructor__username', 'instructor__first_name', 'instructor__last_name',
            'mentor__id', 'mentor__username', 'mentor__first_name', 'mentor__last_name',
        ).prefetch_related('substitute_teachers').order_by('-id')

        return queryset

    @action(detail=True, methods=['get', 'post'], url_path='students')
    def students(self, request, pk=None):
        batch = self.get_object()
        if request.method == 'GET':
            students_qs = (
                LiveBatchStudent.objects.filter(batch=batch)
                .select_related('student', 'purchase', 'batch')
                .order_by('student__first_name', 'student__last_name', 'student__username', 'id')
            )
            ctx = self.get_serializer_context()
            page = self.paginate_queryset(students_qs)
            if page is not None:
                serializer = LiveBatchStudentSerializer(page, many=True, context=ctx)
                return self.get_paginated_response(serializer.data)
            serializer = LiveBatchStudentSerializer(students_qs, many=True, context=ctx)
            return Response(serializer.data)

        elif request.method == 'POST':
            # Admin or the batch's own instructor/mentor can assign students.
            is_authorized = (
                batch.instructor_id == request.user.id
                or batch.mentor_id == request.user.id
            )
            if not (request.user.is_superuser or request.user.is_staff or is_authorized):
                return Response({"detail": "You do not have permission to assign students to a batch."}, status=status.HTTP_403_FORBIDDEN)

            student_id = request.data.get('student_id')
            purchase_id = request.data.get('purchase_id')

            if not student_id:
                return Response({"error": "student_id is required"}, status=status.HTTP_400_BAD_REQUEST)

            from courses.services.live_batch_service import LiveBatchService
            from django.core.exceptions import ValidationError
            try:
                assignment, created = LiveBatchService.assign_student(
                    batch_id=batch.id,
                    student_id=student_id,
                    purchase_id=purchase_id,
                    request_user=request.user
                )
                serializer = LiveBatchStudentSerializer(assignment, context=self.get_serializer_context())
                return Response(serializer.data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)
            except ValidationError as e:
                error_msg = e.messages[0] if hasattr(e, 'messages') else str(e)
                return Response({"error": error_msg}, status=status.HTTP_400_BAD_REQUEST)

    @action(detail=True, methods=['delete'], url_path=r'students/(?P<student_id>[^/.]+)')
    def remove_student(self, request, pk=None, student_id=None):
        batch = self.get_object()
        # Admin or the batch's own instructor/mentor can remove students.
        is_authorized = (
            batch.instructor_id == request.user.id
            or batch.mentor_id == request.user.id
        )
        if not (request.user.is_superuser or request.user.is_staff or is_authorized):
            return Response({"detail": "You do not have permission to remove students from a batch."}, status=status.HTTP_403_FORBIDDEN)

        try:
            assignment = LiveBatchStudent.objects.get(batch=batch, student_id=student_id)
            assignment.delete()
            return Response({"message": "Student successfully removed from the batch."}, status=status.HTTP_204_NO_CONTENT)
        except LiveBatchStudent.DoesNotExist:
            return Response({"error": "Student assignment not found in this batch."}, status=status.HTTP_404_NOT_FOUND)


class TeacherAvailabilityViewSet(viewsets.ModelViewSet):
    """
    Phase 2: a teacher/mentor's own weekly availability windows. Self-
    service by default (get_queryset scopes to the caller); admin can view/
    manage anyone's via ?user=<id>. Feeds LiveClassSerializer's opt-in
    availability check. Ownership enforcement lives in
    TeacherAvailabilitySerializer.validate() (mirrors CourseInstructor/
    Mentorship serializer-level validation elsewhere in this codebase).
    """
    serializer_class = TeacherAvailabilitySerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        user = self.request.user
        qs = TeacherAvailability.objects.all()
        if user.is_superuser or user.is_staff:
            user_id = self.request.query_params.get('user')
            return qs.filter(user_id=user_id) if user_id else qs
        return qs.filter(user=user)

    def perform_create(self, serializer):
        target_user = serializer.validated_data.get('user') or self.request.user
        serializer.save(user=target_user)

    def perform_destroy(self, instance):
        request_user = self.request.user
        if not (request_user.is_superuser or request_user.is_staff) and instance.user != request_user:
            raise DRFPermissionDenied("You can only delete your own availability.")
        instance.delete()


# =============================================================================
# Phase 4.6: Course Completion Certificates.
# =============================================================================

from .models import Certificate, CertificateSettings, CertificateTemplate
from .serializers import AdminCertificateSerializer, CertificateSerializer, PublicCertificateVerificationSerializer, CertificateTemplateSerializer
from .services.certificates import get_or_create_certificate
from .throttles import (
    CertificateVerificationThrottle, AssessmentStartRateThrottle,
    AssessmentSubmitRateThrottle, AssignmentSubmitRateThrottle,
)


CERTIFICATE_WITHHELD_MESSAGE = "This certificate is currently not available. Please contact the academy."


class CertificateViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
    Learner-facing certificate access, plus one public/unauthenticated
    verification action. No `create`/`update`/`destroy` -- a certificate
    is only ever produced by services.certificates.get_or_create_certificate
    (called from `by_course` below, or eagerly from
    VideoLessonViewSet.progress/AssessmentAttemptViewSet.submit), never
    directly POSTed by a client.

    list/retrieve are both scoped to `student=request.user` -- the exact
    same ownership convention every other learner-facing viewset in this
    module already uses (a non-owned id 404s, matching the established
    "don't confirm existence" precedent), so this never needs to check
    `request.user` against `instance.student` by hand.
    """
    serializer_class = CertificateSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        # Inactive (admin-withheld) certificates are never listed or retrievable by the student.
        return Certificate.objects.filter(student=self.request.user, is_active=True).select_related('course')

    @action(detail=False, methods=['get'], url_path=r'course/(?P<course_id>[^/.]+)')
    def by_course(self, request, course_id=None):
        """
        GET /api/courses/certificates/course/<course_id>/ -- the lazy-
        generation entry point (Phase 4.6 Section 5's "generated when the
        learner explicitly requests it"), and the self-healing fallback
        for the two eager trigger points. Eligibility is re-checked here
        every time via get_or_create_certificate -- never trusts that a
        certificate row existing means the course is STILL complete
        (it always is, since nothing in this codebase ever un-completes a
        lesson/attempt, but this function still never assumes it).
        """
        course = get_object_or_404(Course, pk=course_id)
        certificate, _created = get_or_create_certificate(course, request.user)
        if certificate is None and not CertificateSettings.issuing_on():
            return Response(
                {"error": "Certificates are not being issued at the moment.", "code": "certificates_paused"},
                status=drf_status.HTTP_404_NOT_FOUND,
            )
        if certificate is None:
            return Response(
                {"error": "This course is not yet complete. Finish all lessons and pass all required assessments to earn a certificate."},
                status=drf_status.HTTP_404_NOT_FOUND,
            )
        if not certificate.is_active:
            return Response(
                {"error": CERTIFICATE_WITHHELD_MESSAGE, "code": "certificate_inactive"},
                status=drf_status.HTTP_403_FORBIDDEN,
            )
        return Response(CertificateSerializer(certificate).data)

    @action(detail=False, methods=['get'], url_path=r'verify/(?P<verification_id>[^/.]+)', permission_classes=[permissions.AllowAny], throttle_classes=[CertificateVerificationThrottle])
    def verify(self, request, verification_id=None):
        """
        GET /api/courses/certificates/verify/<verification_id>/ -- public,
        unauthenticated, throttled. Returns only
        PublicCertificateVerificationSerializer's narrow whitelist (no
        internal id, no student/course FK, no way to reach the owning
        account) -- see that serializer's own docstring. A nonexistent or
        malformed id gets the exact same 404 either way, so this endpoint
        can never be used to distinguish "wrong format" from "right
        format, no such certificate" while probing.
        """
        try:
            certificate = Certificate.objects.get(verification_id=verification_id)
        except Certificate.DoesNotExist:
            return Response({"valid": False, "error": "No certificate found for this verification ID."}, status=drf_status.HTTP_404_NOT_FOUND)
        if not certificate.is_active:
            # Withheld by the academy: not valid, and none of its details are returned.
            return Response({"valid": False, "error": "This certificate is not currently active."}, status=drf_status.HTTP_404_NOT_FOUND)
        data = PublicCertificateVerificationSerializer(certificate).data
        data['valid'] = True
        return Response(data)


from rest_framework import generics


class CertificateResultsSetPagination(PageNumberPagination):
    page_size = 10
    page_size_query_param = 'page_size'
    max_page_size = 100


class AdminCertificateListView(generics.ListAPIView):
    """
    Admin Dashboard Completion gap fix. GET /api/courses/admin/certificates/
    -- admin-only, platform-wide list of every issued certificate.
    CertificateViewSet's own list/retrieve are both hard-scoped to
    student=request.user with no admin bypass (unlike e.g. OrderViewSet,
    which does have an "if staff: return all" branch) -- this genuinely
    did not exist before. Read-only by construction (ListAPIView, no
    create/update/destroy anywhere) -- a certificate is only ever
    produced by get_or_create_certificate, never by an admin action, and
    that is unchanged here. Filterable by student_id/course_id, the same
    explicit query-param whitelisting convention every other admin list
    endpoint in this codebase already uses (AdminLedgerEntryListView,
    AdminInvoiceListView, etc.) -- never a raw filter-string passthrough.
    """
    serializer_class = AdminCertificateSerializer
    permission_classes = [IsSuperAdminOrAdmin]
    pagination_class = CertificateResultsSetPagination

    def get_queryset(self):
        qs = Certificate.objects.select_related('student', 'course').order_by('-issued_at')
        params = self.request.query_params

        student_id = params.get('student_id')
        if student_id:
            qs = qs.filter(student_id=student_id)

        course_id = params.get('course_id')
        if course_id:
            qs = qs.filter(course_id=course_id)

        is_active = (params.get('is_active') or '').strip().lower()
        if is_active in ('true', '1'):
            qs = qs.filter(is_active=True)
        elif is_active in ('false', '0'):
            qs = qs.filter(is_active=False)

        return qs


class AdminCertificateStatusView(generics.GenericAPIView):
    """
    POST /api/courses/admin/certificates/<pk>/status/  {"is_active": true|false}

    Admin on/off switch for one issued certificate. Nothing else about the
    certificate changes (verification_id and snapshots stay as issued), so
    switching it back on restores it exactly. Every real change is written
    to AdminAuditLog; repeating the current state is a no-op.
    """
    permission_classes = [IsSuperAdminOrAdmin]
    serializer_class = AdminCertificateSerializer
    queryset = Certificate.objects.all()

    def post(self, request, pk=None):
        value = request.data.get('is_active')
        if not isinstance(value, bool):
            return Response({"error": "is_active must be true or false."}, status=drf_status.HTTP_400_BAD_REQUEST)

        from django.db import transaction
        from users.models import AdminAuditLog

        with transaction.atomic():
            certificate = get_object_or_404(Certificate.objects.select_for_update(), pk=pk)
            changed = certificate.is_active != value
            if changed:
                certificate.is_active = value
                certificate.status_changed_at = timezone.now()
                certificate.status_changed_by = request.user
                certificate.save(update_fields=['is_active', 'status_changed_at', 'status_changed_by'])

        if changed:
            AdminAuditLog.record(
                actor=request.user,
                action='CERTIFICATE_ACTIVATED' if value else 'CERTIFICATE_DEACTIVATED',
                target_type='Certificate',
                target_id=certificate.pk,
                description=f"Certificate {certificate.verification_id} {'activated' if value else 'deactivated'}.",
                metadata={'verification_id': certificate.verification_id, 'student_id': certificate.student_id,
                          'course_id': certificate.course_id, 'is_active': value},
            )
        certificate = Certificate.objects.select_related('student', 'course').get(pk=certificate.pk)
        return Response(AdminCertificateSerializer(certificate).data)

    patch = post


from rest_framework.views import APIView


class CertificateTemplateView(APIView):
    """
    Endpoint for fetching and updating dynamic certificate designs.
    GET is public / allowed for all, so learner certificate views and verification pages can render the exact design.
    POST / PUT / PATCH is restricted to admins (IsSuperAdminOrAdmin).
    """
    def get_permissions(self):
        if self.request.method == 'GET':
            return [permissions.AllowAny()]
        return [IsSuperAdminOrAdmin()]

    def get(self, request):
        course_id = request.query_params.get('course_id')
        template = None
        if course_id:
            try:
                template = CertificateTemplate.objects.filter(course_id=course_id).first()
            except Exception:
                pass
        
        if not template:
            try:
                template = CertificateTemplate.objects.filter(course__isnull=True).first()
            except Exception:
                pass

        if template:
            return Response(CertificateTemplateSerializer(template).data)

        # No design saved yet: the clean default design.
        from courses.services.certificate_design import CLEAN_DEFAULTS
        return Response({'id': None, 'course': None, 'course_title': None, **CLEAN_DEFAULTS})

    def post(self, request):
        course_id = request.data.get('course')
        course = None
        if course_id:
            try:
                course = Course.objects.get(pk=course_id)
            except Course.DoesNotExist:
                return Response({"error": "Course not found"}, status=drf_status.HTTP_400_BAD_REQUEST)

        # Find existing or start from the clean default design (never the model's
        # old placeholder signatory names).
        from courses.services.certificate_design import CLEAN_DEFAULTS
        template = CertificateTemplate.objects.filter(course=course).first() if course else \
            CertificateTemplate.objects.filter(course__isnull=True).first()
        if not template:
            template = CertificateTemplate(course=course, **CLEAN_DEFAULTS)

        serializer = CertificateTemplateSerializer(template, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=drf_status.HTTP_200_OK)
        return Response(serializer.errors, status=drf_status.HTTP_400_BAD_REQUEST)

    def put(self, request):
        return self.post(request)

    def patch(self, request):
        return self.post(request)


class AdminCertificateSettingsView(APIView):
    """Admin: GET / PUT {"issuing_enabled": bool} -- the switch that allows issuing certificates."""
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request):
        return Response({'issuing_enabled': CertificateSettings.issuing_on()})

    def put(self, request):
        value = request.data.get('issuing_enabled')
        if not isinstance(value, bool):
            return Response({'detail': 'issuing_enabled must be true or false.'}, status=drf_status.HTTP_400_BAD_REQUEST)
        row, _ = CertificateSettings.objects.get_or_create(pk=1)
        if row.issuing_enabled != value:
            row.issuing_enabled = value
            row.updated_by = request.user
            row.save()
            from users.models import AdminAuditLog
            AdminAuditLog.record(
                actor=request.user,
                action='CERTIFICATE_ISSUING_ON' if value else 'CERTIFICATE_ISSUING_OFF',
                target_type='CertificateSettings', target_id=1,
                description=f"Certificate issuing turned {'on' if value else 'off'}",
            )
        return Response({'issuing_enabled': row.issuing_enabled})


class AdminCertificateDesignsView(APIView):
    """
    Admin: which courses have their own certificate design (GET), and removing a
    course's own design so it uses the default design again (DELETE <course_id>/).
    Issued certificates are not touched: they are drawn with whichever design applies.
    """
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request):
        designed = set(CertificateTemplate.objects.filter(course__isnull=False).values_list('course_id', flat=True))
        courses = [
            {'id': c['id'], 'title': c['title'], 'has_design': c['id'] in designed}
            for c in Course.objects.order_by('title').values('id', 'title')
        ]
        return Response({
            'has_default_design': CertificateTemplate.objects.filter(course__isnull=True).exists(),
            'courses': courses,
        })

    def delete(self, request, course_id):
        deleted, _ = CertificateTemplate.objects.filter(course_id=course_id).delete()
        if not deleted:
            return Response({'detail': 'This course has no design of its own.'}, status=drf_status.HTTP_404_NOT_FOUND)
        return Response(status=drf_status.HTTP_204_NO_CONTENT)



# =============================================================================
# Phase 4.7: Assignments & Grading.
#
# Deliberately NOT wired into courses/services/completion.py -- explicit
# product decision, assignments do not affect Phase 4.5 module/course
# completion or Phase 4.6 certificates in this phase.
# =============================================================================

from .models import Assignment, AssignmentSubmission
from .serializers import AdminAssignmentSerializer, AssignmentSerializer, AssignmentSubmissionSerializer
from .services.assignments import GradingValidationError, SubmissionNotAllowedError, create_submission, grade_submission, return_for_revision
from .validators import ALLOWED_SUBMISSION_FILE_EXTENSIONS


class IsSuperAdminOrAssignmentCourseInstructor(permissions.BasePermission):
    """
    Grading/return-for-revision authorization. Mirrors
    IsSuperAdminOrCourseInstructorOrReadOnly's exact WRITE_ROLES check
    (reused directly, not duplicated) -- just resolves the course via
    `submission.assignment.module.course` (one hop further than that
    class's generic obj.course/obj.module.course resolution, since the
    object here is a SUBMISSION, not the Assignment/Course itself).
    """
    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated)

    def has_object_permission(self, request, view, obj):
        user = request.user
        if user.is_superuser or user.is_staff:
            return True
        course = obj.assignment.module.course
        return CourseInstructor.objects.filter(
            course=course, user=user, role__in=IsSuperAdminOrCourseInstructorOrReadOnly.WRITE_ROLES,
        ).exists()


class AssignmentViewSet(mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
    No list/create/update/destroy via API -- authoring an Assignment is a
    Django-admin job (matching Assessment/Question's own Phase 4.1
    precedent: no API existed for creating those either). `retrieve` is
    the student-facing assignment detail/submit screen's data source,
    with the exact same access/published checks AssessmentViewSet.retrieve
    already uses.
    """
    queryset = Assignment.objects.all()
    serializer_class = AssignmentSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_throttles(self):
        # General API rate limiting gap fix -- only `submit` gets the
        # dedicated scope; retrieve/my/grade/return-for-revision (reads,
        # or already separately permission-gated to instructors) stay on
        # the general 'user' baseline.
        if self.action == 'submit':
            return [AssignmentSubmitRateThrottle()]
        return super().get_throttles()

    def _get_accessible_published_assignment(self, request, pk):
        try:
            assignment = Assignment.objects.select_related('module__course').get(pk=pk)
        except Assignment.DoesNotExist:
            return None, Response({"error": "Assignment not found."}, status=drf_status.HTTP_404_NOT_FOUND)

        user = request.user
        if not assignment.is_published and not user.is_superuser:
            return None, Response({"error": "Assignment not found."}, status=drf_status.HTTP_404_NOT_FOUND)

        course = assignment.module.course
        if not user_has_course_access(user, course) and not user.is_superuser:
            from .services.course_pause import is_course_paused, paused_response
            if is_course_paused(user, course.id):
                return None, paused_response(key="error")
            return None, Response({"error": "You do not have access to this course."}, status=drf_status.HTTP_403_FORBIDDEN)

        return assignment, None

    def retrieve(self, request, pk=None):
        assignment, error_response = self._get_accessible_published_assignment(request, pk)
        if error_response:
            return error_response
        return Response(AssignmentSerializer(assignment).data)

    @action(detail=True, methods=['post'], url_path='submit')
    def submit(self, request, pk=None):
        """
        POST /api/courses/assignments/<id>/submit/ -- creates the next
        submission attempt (first submission, or a resubmission after
        RETURNED_FOR_REVISION). Never trusts a client-supplied student
        id -- always request.user. File upload via multipart 'file',
        text via 'content'; at least one is required.
        """
        assignment, error_response = self._get_accessible_published_assignment(request, pk)
        if error_response:
            return error_response

        content = request.data.get('content', '') or ''
        submitted_file = request.FILES.get('file')
        if not content.strip() and not submitted_file:
            return Response({"error": "Provide submission text or a file."}, status=drf_status.HTTP_400_BAD_REQUEST)

        try:
            submission = create_submission(assignment, request.user, content, submitted_file)
        except SubmissionNotAllowedError as e:
            return Response({"error": str(e)}, status=drf_status.HTTP_409_CONFLICT)
        except Exception as e:
            # File validators (FileExtensionValidator/validate_submission_file_size)
            # raise django.core.exceptions.ValidationError on invalid files.
            from django.core.exceptions import ValidationError as DjangoValidationError
            if isinstance(e, DjangoValidationError):
                return Response({"error": "; ".join(e.messages) if hasattr(e, 'messages') else str(e)}, status=drf_status.HTTP_400_BAD_REQUEST)
            raise

        return Response(AssignmentSubmissionSerializer(submission).data, status=drf_status.HTTP_201_CREATED)


class AdminAssignmentResultsSetPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = 'page_size'
    max_page_size = 100


class AdminAssignmentListView(generics.ListAPIView):
    """
    Admin Dashboard Completion gap fix. GET /api/courses/admin/assignments/
    -- admin-only, platform-wide list of every Assignment (across every
    course/module), each annotated with how many of its submissions are
    still SUBMITTED (awaiting grading) -- so an admin/teacher can see
    where grading is backed up without already knowing an assignment_id.
    Authoring (create/update/publish) is unchanged and stays Django-admin
    -only; this is read-only, and the actual grading action remains
    exactly where it already was (AssignmentSubmissionViewSet.grade/
    return-for-revision, still gated by IsSuperAdminOrAssignmentCourseInstructor)
    -- this view only helps an admin FIND which assignment to open next.
    Filterable by course_id, and by needs_grading=true to show only
    assignments with at least one pending submission.
    """
    serializer_class = AdminAssignmentSerializer
    permission_classes = [IsSuperAdminOrAdmin]
    pagination_class = AdminAssignmentResultsSetPagination

    def get_queryset(self):
        from django.db.models import Count, Q
        qs = (
            Assignment.objects.select_related('module', 'module__course')
            .annotate(pending_submission_count=Count(
                'submissions', filter=Q(submissions__status=AssignmentSubmission.Status.SUBMITTED),
            ))
            .order_by('-id')
        )
        params = self.request.query_params

        course_id = params.get('course_id')
        if course_id:
            qs = qs.filter(module__course_id=course_id)

        if params.get('needs_grading') == 'true':
            qs = qs.filter(pending_submission_count__gt=0)

        return qs


class AssignmentSubmissionResultsSetPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = 'page_size'
    max_page_size = 100


class AssignmentSubmissionViewSet(mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
    retrieve: GET /assignment-submissions/<id>/ -- owner (student) or the
    course's own instructor/admin (see get_object override).
    my: GET /assignment-submissions/my/?assignment_id=<id> -- this
    student's own submission history.
    by_assignment: GET /assignment-submissions/assignment/<id>/ -- the
    teacher/admin grading queue for one assignment (every student's
    latest-and-historical submissions).
    grade / return_for_revision: POST actions, instructor/admin only.

    No create/list/update/destroy -- submissions are only ever created
    via AssignmentViewSet.submit and finalized via grade/return_for_revision.
    """
    serializer_class = AssignmentSubmissionSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        return AssignmentSubmission.objects.select_related('student', 'assignment__module__course', 'graded_by')

    def get_object(self):
        """
        Owner-or-instructor object lookup -- a plain get_queryset()
        scoped to student=request.user (like every other learner
        endpoint in this module) would 404 a submission for the
        instructor trying to grade it, so this checks both: the owning
        student, OR IsSuperAdminOrAssignmentCourseInstructor. Either way
        a non-owned, non-gradable-by-this-user submission 404s -- never
        a 403 that would confirm it exists.
        """
        submission = get_object_or_404(self.get_queryset(), pk=self.kwargs['pk'])
        user = self.request.user
        is_owner = submission.student_id == user.id
        is_grader = IsSuperAdminOrAssignmentCourseInstructor().has_object_permission(self.request, self, submission)
        if not (is_owner or is_grader):
            from django.http import Http404
            raise Http404
        return submission

    @action(detail=False, methods=['get'], url_path='my')
    def my(self, request):
        queryset = self.get_queryset().filter(student=request.user).order_by('-submitted_at')
        assignment_id = request.query_params.get('assignment_id')
        if assignment_id is not None:
            try:
                queryset = queryset.filter(assignment_id=int(assignment_id))
            except (TypeError, ValueError):
                return Response({"error": "assignment_id must be an integer."}, status=drf_status.HTTP_400_BAD_REQUEST)

        paginator = AssignmentSubmissionResultsSetPagination()
        page = paginator.paginate_queryset(queryset, request)
        serializer = AssignmentSubmissionSerializer(page, many=True)
        return paginator.get_paginated_response(serializer.data)

    @action(detail=False, methods=['get'], url_path=r'assignment/(?P<assignment_id>[^/.]+)')
    def by_assignment(self, request, assignment_id=None):
        """Teacher/admin grading queue -- every submission (every
        student, every attempt) for one assignment, newest first."""
        assignment = get_object_or_404(Assignment.objects.select_related('module__course'), pk=assignment_id)
        course = assignment.module.course
        user = request.user
        if not (user.is_superuser or user.is_staff or CourseInstructor.objects.filter(
            course=course, user=user, role__in=IsSuperAdminOrCourseInstructorOrReadOnly.WRITE_ROLES,
        ).exists()):
            return Response({"error": "You do not have permission to view submissions for this assignment."}, status=drf_status.HTTP_403_FORBIDDEN)

        queryset = self.get_queryset().filter(assignment=assignment).order_by('-submitted_at')
        paginator = AssignmentSubmissionResultsSetPagination()
        page = paginator.paginate_queryset(queryset, request)
        serializer = AssignmentSubmissionSerializer(page, many=True)
        return paginator.get_paginated_response(serializer.data)

    @action(detail=True, methods=['post'], url_path='grade', permission_classes=[IsSuperAdminOrAssignmentCourseInstructor])
    def grade(self, request, pk=None):
        submission = get_object_or_404(self.get_queryset(), pk=pk)
        self.check_object_permissions(request, submission)

        if submission.status != AssignmentSubmission.Status.SUBMITTED:
            return Response({"error": f"Only a SUBMITTED submission can be graded (current status: {submission.status})."}, status=drf_status.HTTP_409_CONFLICT)

        marks_awarded = request.data.get('marks_awarded')
        feedback = request.data.get('feedback', '')
        try:
            grade_submission(submission, request.user, marks_awarded, feedback)
        except GradingValidationError as e:
            return Response({"error": str(e)}, status=drf_status.HTTP_400_BAD_REQUEST)
        return Response(AssignmentSubmissionSerializer(submission).data)

    @action(detail=True, methods=['post'], url_path='return-for-revision', url_name='return-for-revision', permission_classes=[IsSuperAdminOrAssignmentCourseInstructor])
    def return_for_revision_action(self, request, pk=None):
        submission = get_object_or_404(self.get_queryset(), pk=pk)
        self.check_object_permissions(request, submission)

        if submission.status != AssignmentSubmission.Status.SUBMITTED:
            return Response({"error": f"Only a SUBMITTED submission can be returned for revision (current status: {submission.status})."}, status=drf_status.HTTP_409_CONFLICT)

        feedback = request.data.get('feedback', '')
        return_for_revision(submission, request.user, feedback)
        return Response(AssignmentSubmissionSerializer(submission).data)


class AdminZoomMeetingCreateView(APIView):
    """
    Provisions the Zoom meeting for an EXISTING Zoom live class through the durable
    lifecycle (provision_zoom_meeting): DOP + host-pool reservation, CREATE outside
    locks, fenced finalization. It never creates classes or meetings ad hoc and never
    calls ZoomService directly (a bare create_meeting has no host and no reservation).

    Responses:
      200 ALREADY_PROVISIONED  -- class already has its current meeting; no Zoom call.
      201 SUCCESS              -- meeting created on a reserved pool host and persisted.
      202 OUTCOME_UNKNOWN      -- CREATE outcome ambiguous; host held, the provisioning
                                  watchdog verifies it. Do NOT retry with a new request.
      400                      -- missing live_class_id / not a Zoom class / cancelled.
      403 / 404                -- not permitted for this class / class not found.
      409                      -- no host free, teardown pending, or an operation in flight.
      502                      -- Zoom definitively refused; nothing held, safe to retry.
    """
    permission_classes = [permissions.IsAuthenticated]

    @staticmethod
    def _meeting_payload(live_class, status_text):
        return {
            "meeting_id": live_class.zoom_meeting_id,
            "join_url": live_class.meeting_url,
            "start_url": live_class.host_url,
            "host_url": live_class.host_url,
            "live_class_id": live_class.id,
            "status": status_text,
        }

    def post(self, request):
        user = request.user
        if not (user.is_superuser or user.is_staff or getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False)):
            return Response({"error": "Only admins, teachers, and mentors can generate Zoom meetings."}, status=drf_status.HTTP_403_FORBIDDEN)

        live_class_id = request.data.get('live_class_id')
        if not live_class_id:
            return Response(
                {"error": "live_class_id is required. Create the Zoom live class first; its meeting is "
                          "provisioned automatically on a reserved pool host."},
                status=drf_status.HTTP_400_BAD_REQUEST,
            )
        try:
            live_class = LiveClass.objects.select_related('batch').get(id=int(live_class_id))
        except (TypeError, ValueError):
            return Response({"error": "live_class_id must be an integer."}, status=drf_status.HTTP_400_BAD_REQUEST)
        except LiveClass.DoesNotExist:
            return Response({"error": f"LiveClass {live_class_id} not found."}, status=drf_status.HTTP_404_NOT_FOUND)

        if not IsSuperAdminOrAuthorizedTeacherOrReadOnly().has_object_permission(request, self, live_class):
            return Response({"error": "You do not have permission to manage this class's Zoom meeting."},
                            status=drf_status.HTTP_403_FORBIDDEN)
        if live_class.meeting_provider != LiveClass.MeetingProvider.ZOOM:
            return Response({"error": "This live class does not use Zoom."}, status=drf_status.HTTP_400_BAD_REQUEST)
        if live_class.status == LiveClass.ClassStatus.CANCELLED:
            return Response({"error": "This live class is cancelled."}, status=drf_status.HTTP_400_BAD_REQUEST)

        from courses.models import ZoomMeetingRecord
        from courses.services.zoom_lifecycle import (
            provision_zoom_meeting,
            ConcurrencyConflictError,
            HostCapacityExhaustedError,
            ZeroTeardownInvariantViolation,
            ZoomLifecycleError,
        )

        # Idempotency: an already-provisioned class is returned as-is (no second CREATE).
        if live_class.zoom_meeting_id and ZoomMeetingRecord.objects.filter(live_class=live_class, is_current=True).exists():
            return Response(self._meeting_payload(live_class, "ALREADY_PROVISIONED"), status=drf_status.HTTP_200_OK)

        try:
            result = provision_zoom_meeting(live_class_id=live_class.id)
        except HostCapacityExhaustedError as e:
            return Response({"error": f"Host capacity exhausted: {e}"}, status=drf_status.HTTP_409_CONFLICT)
        except (ZeroTeardownInvariantViolation, ConcurrencyConflictError) as e:
            return Response({"error": f"Scheduling conflict: {e}"}, status=drf_status.HTTP_409_CONFLICT)
        except ZoomLifecycleError as e:
            return Response({"error": f"Zoom meeting could not be created: {e}"}, status=drf_status.HTTP_502_BAD_GATEWAY)
        except Exception:
            logger.exception(f"[AdminZoomMeetingCreate] Unexpected error provisioning LC {live_class.id}")
            return Response({"error": "Unexpected error while creating the Zoom meeting."},
                            status=drf_status.HTTP_500_INTERNAL_SERVER_ERROR)

        live_class.refresh_from_db()
        result_status = result.get("status") if isinstance(result, dict) else None
        if result_status in ("SUCCESS", "ALREADY_COMPLETED"):
            return Response(self._meeting_payload(live_class, "SUCCESS"), status=drf_status.HTTP_201_CREATED)

        # OUTCOME_UNKNOWN: a meeting may or may not exist on Zoom. The host stays held and the
        # provisioning watchdog resolves it; a fresh CREATE now could duplicate the meeting.
        logger.error(f"[AdminZoomMeetingCreate] LC {live_class.id} provisioning outcome {result_status}: {result}")
        return Response({
            "live_class_id": live_class.id,
            "status": result_status or "UNKNOWN",
            "error": "Zoom did not confirm the meeting. The host is held while the outcome is verified; "
                     "do not retry until verification completes.",
        }, status=drf_status.HTTP_202_ACCEPTED)


OTP_MANUAL_RELEASE_PURPOSE = 'MANUAL_RELEASE'


class AdminZoomManualReviewRequestOTPView(APIView):
    """
    Stage 5: Dedicated administrative endpoint for requesting a manual-release MFA challenge.
    Resolves DEF-02:
    - Enforces staff/superuser authorization
    - Issues a cryptographically random 6-digit challenge specifically with purpose='MANUAL_RELEASE'
    - Strictly isolates manual release from ordinary login or account deletion OTPs
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        user = request.user
        if not (user.is_superuser or user.is_staff):
            return Response(
                {"error": "Forbidden: Administrative staff access required."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        from users.models import OTPVerification
        import secrets

        # Invalidate previous unverified manual-release OTPs for this user
        OTPVerification.objects.filter(
            identifier__in=[user.email, getattr(user, 'phone', None)],
            purpose=OTP_MANUAL_RELEASE_PURPOSE,
            is_verified=False
        ).update(attempts=OTPVerification.MAX_VERIFY_ATTEMPTS)

        code = f"{secrets.randbelow(900000) + 100000}"
        OTPVerification.objects.create(
            identifier=user.email,
            otp=code,
            purpose=OTP_MANUAL_RELEASE_PURPOSE
        )

        logger.info(f"[AdminManualRelease] Generated MANUAL_RELEASE challenge for admin {user.username} ({user.email})")
        return Response(
            {
                "message": "Manual release MFA verification challenge generated.",
                "destination": user.email,
                "expires_in_minutes": 5
            },
            status=drf_status.HTTP_200_OK
        )


class AdminZoomManualReviewReleaseView(APIView):
    """
    Stage 5: Authenticated administrative endpoint for manual-review resolution.
    Strict requirements:
    1. Staff/Superuser authentication + permission check
    2. Server-side MFA verification via OTPVerification model (dedicated MANUAL_RELEASE purpose)
    3. Strict ResolutionType validation: CONFIRMED_NEVER_CREATED or CONFIRMED_TERMINATED_EXTERNALLY
    4. Audited reason (min 20 characters)
    5. Phase 1 remote Zoom verification (paginated meetings lookup) OUTSIDE database transaction
       - If Zoom unreachable (429, 5xx, timeout): ABORTS with 503
       - If meeting active on Zoom: ABORTS with 409
    6. Phase 2 atomic database transaction with Level 1-5 locks:
       - Revalidates DOP version & status (MANUAL_REVIEW_REQUIRED, OUTCOME_UNKNOWN, FAILED)
       - Updates DOP, HostReservation, ZoomMeetingRecord
       - Creates immutable ZoomAdminAuditLog entry
    """
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        user = request.user
        if not (user.is_superuser or user.is_staff):
            return Response(
                {"error": "Forbidden: Administrative staff access required."},
                status=drf_status.HTTP_403_FORBIDDEN
            )

        # 1. Server-side MFA Verification (Resolves DEF-02: Isolated purpose, atomic attempt counter)
        mfa_otp = str(request.data.get('mfa_otp', '')).strip()
        if not mfa_otp:
            return Response(
                {"error": "MFA verification code required (mfa_otp parameter)."},
                status=drf_status.HTTP_401_UNAUTHORIZED
            )

        from users.models import OTPVerification
        from django.utils import timezone
        import datetime
        import requests
        from django.db import transaction

        otp_cutoff = timezone.now() - datetime.timedelta(minutes=5)
        with transaction.atomic():
            otp_record = (
                OTPVerification.objects.select_for_update()
                .filter(
                    identifier__in=[user.email, getattr(user, 'phone', None)],
                    purpose=OTP_MANUAL_RELEASE_PURPOSE,
                    is_verified=False,
                    created_at__gte=otp_cutoff
                )
                .order_by('-created_at')
                .first()
            )

            if not otp_record:
                return Response(
                    {"error": "Unauthorized: No active manual-release MFA challenge found. Request a new challenge first."},
                    status=drf_status.HTTP_401_UNAUTHORIZED
                )

            if otp_record.attempts >= OTPVerification.MAX_VERIFY_ATTEMPTS:
                return Response(
                    {"error": "Unauthorized: Maximum verification attempts exceeded. Challenge locked."},
                    status=drf_status.HTTP_401_UNAUTHORIZED
                )

            if otp_record.otp != mfa_otp:
                otp_record.attempts += 1
                otp_record.save(update_fields=['attempts'])
                remaining = max(0, OTPVerification.MAX_VERIFY_ATTEMPTS - otp_record.attempts)
                return Response(
                    {"error": f"Unauthorized: Invalid verification code. {remaining} attempt(s) remaining."},
                    status=drf_status.HTTP_401_UNAUTHORIZED
                )

            # Mark verified and immediately consume to prevent replay
            otp_record.is_verified = True
            otp_record.attempts = OTPVerification.MAX_VERIFY_ATTEMPTS
            otp_record.save(update_fields=['is_verified', 'attempts'])

        # 2. Input Parameter Validation
        dop_id = request.data.get('dop_id')
        resolution_type = str(request.data.get('resolution_type', '')).strip()
        reason = str(request.data.get('reason', '')).strip()

        if not dop_id:
            return Response({"error": "dop_id is required."}, status=drf_status.HTTP_400_BAD_REQUEST)

        from courses.models import (
            LiveClass,
            LiveClassDurableOperation,
            ZoomHostAccount,
            HostReservation,
            ZoomMeetingRecord,
            ZoomAdminAuditLog
        )

        valid_resolutions = [
            ZoomAdminAuditLog.ResolutionType.CONFIRMED_NEVER_CREATED,
            ZoomAdminAuditLog.ResolutionType.CONFIRMED_TERMINATED_EXTERNALLY,
        ]
        if resolution_type not in valid_resolutions:
            return Response(
                {"error": f"Invalid resolution_type. Must be one of: {valid_resolutions}"},
                status=drf_status.HTTP_400_BAD_REQUEST
            )

        if len(reason) < 20:
            return Response(
                {"error": "Administrative reason must be at least 20 characters in length."},
                status=drf_status.HTTP_400_BAD_REQUEST
            )

        from courses.services.zoom import (
            ZoomService,
            ZoomAPIError,
            ZoomNotFoundError,
            ZoomRateLimitError,
            ZoomTransientError
        )

        # Inspect current DB state without mutating
        try:
            dop = LiveClassDurableOperation.objects.get(id=dop_id)
        except LiveClassDurableOperation.DoesNotExist:
            return Response({"error": f"DurableOperation {dop_id} not found."}, status=drf_status.HTTP_404_NOT_FOUND)

        if dop.status not in (
            LiveClassDurableOperation.Status.MANUAL_REVIEW_REQUIRED,
            LiveClassDurableOperation.Status.OUTCOME_UNKNOWN,
            LiveClassDurableOperation.Status.FAILED
        ):
            return Response(
                {"error": f"Operation {dop_id} is in status '{dop.status}'; manual release only permits MANUAL_REVIEW_REQUIRED, OUTCOME_UNKNOWN, or FAILED."},
                status=drf_status.HTTP_409_CONFLICT
            )

        reservation = HostReservation.objects.filter(durable_operation=dop).first()
        zmr = ZoomMeetingRecord.objects.filter(durable_operation=dop).first()
        meeting_id = (zmr.zoom_meeting_id if zmr else dop.payload.get('meeting_id')) or ''
        host_user_id = reservation.host_account.zoom_user_id if (reservation and reservation.host_account) else None
        expected_title = (dop.payload.get('title') or (zmr.topic if zmr else '')).strip()
        expected_start = (dop.payload.get('scheduled_start') or '').strip()

        # 3. Phase 1: Remote Zoom Cloud Verification OUTSIDE Database Transaction
        remote_evidence = {}

        # Direct meeting lookup if meeting_id is known
        if meeting_id:
            try:
                remote_meeting = ZoomService.get_meeting(meeting_id)
                # If get_meeting succeeds (HTTP 200), the meeting is still active!
                return Response(
                    {
                        "error": f"Conflict: Meeting {meeting_id} is ACTIVE on Zoom cloud (topic: '{remote_meeting.get('topic')}'). It must be deleted from Zoom web console first.",
                        "matched_on_zoom": True
                    },
                    status=drf_status.HTTP_409_CONFLICT
                )
            except ZoomNotFoundError:
                # 404 is authoritative proof that the meeting does not exist
                remote_evidence["direct_meeting_lookup_404"] = True
            except (ZoomTransientError, requests.Timeout, requests.ConnectionError) as conn_err:
                logger.error(f"[AdminManualRelease] Zoom API unreachable during meeting check: {conn_err}")
                return Response(
                    {"error": f"Service Unavailable: Zoom API unreachable ({str(conn_err)}). Host release strictly forbidden during network failure."},
                    status=drf_status.HTTP_503_SERVICE_UNAVAILABLE
                )
            except ZoomRateLimitError as rate_err:
                return Response(
                    {"error": f"Service Unavailable: Zoom API rate limit encountered. Retry after {rate_err.retry_after}s. Host release forbidden."},
                    status=drf_status.HTTP_503_SERVICE_UNAVAILABLE
                )
            except ZoomAPIError as api_err:
                logger.error(f"[AdminManualRelease] Zoom API error during meeting check: {api_err}")
                return Response(
                    {"error": f"Zoom API Error during verification: {str(api_err)}. Host release aborted."},
                    status=drf_status.HTTP_502_BAD_GATEWAY
                )

        # Host meetings scan across all pages (Resolves DEF-03)
        if not host_user_id:
            return Response(
                {"error": "Precondition failed: Host account on reservation is missing or unassigned. Cannot verify cloud state."},
                status=drf_status.HTTP_409_CONFLICT
            )

        try:
            active_meetings = ZoomService.list_user_meetings(
                host_id=host_user_id,
                meeting_type="scheduled",
                page_size=300
            )
            remote_evidence["meetings_scanned_count"] = len(active_meetings)
            remote_evidence["host_verified"] = host_user_id
            remote_evidence["pagination_complete"] = True

            if meeting_id:
                matched = any(m["meeting_id"] == str(meeting_id) or m["uuid"] == str(meeting_id) for m in active_meetings)
                if matched:
                    return Response(
                        {
                            "error": f"Conflict: Meeting {meeting_id} was found ACTIVE on Zoom for host {host_user_id}. Terminate meeting on Zoom web console first.",
                            "matched_on_zoom": True
                        },
                        status=drf_status.HTTP_409_CONFLICT
                    )
                remote_evidence["confirmed_absent_from_host_pool"] = True
            else:
                # DEF-03: Correlate using durable operation metadata (title, start_time)
                plausible_matches = []
                for m in active_meetings:
                    m_topic = (m.get("topic") or "").strip().lower()
                    m_start = (m.get("start_time") or "").strip()

                    topic_match = bool(expected_title and (m_topic == expected_title.lower()))
                    time_match = False
                    if expected_start and m_start:
                        time_match = m_start[:13] == expected_start[:13]

                    if topic_match or (expected_title and expected_title.lower() in m_topic and time_match):
                        plausible_matches.append(m)

                if len(plausible_matches) == 1:
                    matched_m = plausible_matches[0]
                    return Response(
                        {
                            "error": f"Conflict: Plausible meeting matching class title '{expected_title}' was found ACTIVE on Zoom for host {host_user_id} (meeting ID: {matched_m['meeting_id']}). It must be terminated on Zoom before host release.",
                            "matched_on_zoom": True,
                            "matched_meeting_id": matched_m['meeting_id']
                        },
                        status=drf_status.HTTP_409_CONFLICT
                    )
                elif len(plausible_matches) > 1:
                    match_ids = [m['meeting_id'] for m in plausible_matches]
                    return Response(
                        {
                            "error": f"Conflict: Multiple plausible meetings ({len(plausible_matches)}) matching class title '{expected_title}' found on host {host_user_id} ({match_ids}). Manual inspection on Zoom web console required.",
                            "ambiguous_matches": True
                        },
                        status=drf_status.HTTP_409_CONFLICT
                    )
                else:
                    # DEF-03 Fail-Closed: When meeting ID is unknown, a zero-match listing
                    # CANNOT conclusively establish remote absence. The meeting could be ongoing
                    # past scheduled_end, delayed by replica lag, or created with title discrepancy.
                    # Host reservation MUST remain quarantined in MANUAL_REVIEW.
                    remote_evidence["confirmed_absent_from_host_pool"] = False
                    remote_evidence["absence_verification_possible"] = False
                    remote_evidence["rejection_reason"] = "Zero-match host listing cannot conclusively prove non-existence for unknown meeting ID."

                    ZoomAdminAuditLog.objects.create(
                        admin_user=user,
                        action="MANUAL_RELEASE_REJECTED",
                        target_live_class=LiveClass.objects.filter(id=dop.live_class_id).first() if dop.live_class_id else None,
                        target_dop=dop,
                        target_meeting_id="",
                        target_host=reservation.host_account if reservation else None,
                        resolution_type=resolution_type,
                        reason=reason,
                        evidence=remote_evidence,
                        before_state={
                            "dop_status": dop.status,
                            "dop_version": dop.version,
                            "reservation_status": reservation.status if reservation else None,
                            "zmr_state": zmr.state if zmr else None,
                        },
                        after_state={
                            "dop_status": dop.status,
                            "dop_version": dop.version,
                            "reservation_status": reservation.status if reservation else None,
                            "zmr_state": zmr.state if zmr else None,
                            "rejection_reason": "DEF-03: Zero-match listing cannot conclusively establish remote absence for unknown meeting ID."
                        },
                        ip_address=request.META.get('REMOTE_ADDR')
                    )

                    return Response(
                        {
                            "error": (
                                "Conflict: Meeting identifier is unknown and zero matching meetings were detected "
                                f"on host {host_user_id}. Remote absence cannot be established automatically; "
                                "a zero-match listing does not prove non-existence. Host reservation remains in "
                                "MANUAL_REVIEW to prevent double-booking."
                            ),
                            "absence_unverifiable": True,
                            "host_retained_in_manual_review": True
                        },
                        status=drf_status.HTTP_409_CONFLICT
                    )

        except (ZoomTransientError, requests.Timeout, requests.ConnectionError) as conn_err:
            logger.error(f"[AdminManualRelease] Zoom API unreachable during host audit: {conn_err}")
            return Response(
                {"error": f"Service Unavailable: Zoom API unreachable ({str(conn_err)}). Host release strictly forbidden during network failure."},
                status=drf_status.HTTP_503_SERVICE_UNAVAILABLE
            )
        except ZoomRateLimitError as rate_err:
            return Response(
                {"error": f"Service Unavailable: Zoom API rate limit encountered. Retry after {rate_err.retry_after}s. Host release forbidden."},
                status=drf_status.HTTP_503_SERVICE_UNAVAILABLE
            )
        except ZoomAPIError as api_err:
            logger.error(f"[AdminManualRelease] Zoom API error during host audit: {api_err}")
            return Response(
                {"error": f"Zoom API Error during verification: {str(api_err)}. Host release aborted."},
                status=drf_status.HTTP_502_BAD_GATEWAY
            )

        # 4. Phase 2: In-Transaction Atomic Cleanup under Strict Level 1-5 Locks
        from django.db import transaction
        with transaction.atomic():
            live_class = None
            if dop.live_class_id:
                live_class = LiveClass.objects.select_for_update().get(id=dop.live_class_id)

            dop = LiveClassDurableOperation.objects.select_for_update().get(id=dop_id)
            if dop.status not in (
                LiveClassDurableOperation.Status.MANUAL_REVIEW_REQUIRED,
                LiveClassDurableOperation.Status.OUTCOME_UNKNOWN,
                LiveClassDurableOperation.Status.FAILED
            ):
                return Response(
                    {"error": "Precondition failed: Operation status changed concurrently."},
                    status=drf_status.HTTP_409_CONFLICT
                )

            before_state = {
                "dop_status": dop.status,
                "dop_version": dop.version,
                "reservation_status": reservation.status if reservation else None,
                "zmr_state": zmr.state if zmr else None,
            }

            dop.status = LiveClassDurableOperation.Status.COMPENSATED
            dop.version += 1
            dop.save(update_fields=['status', 'version', 'updated_at'])

            if reservation:
                res = HostReservation.objects.select_for_update().get(id=reservation.id)
                res.status = HostReservation.Status.RELEASED
                res.release_reason = f"Manual administrative release: {resolution_type} - {reason}"
                res.save(update_fields=['status', 'release_reason', 'updated_at'])

            if zmr:
                record = ZoomMeetingRecord.objects.select_for_update().get(id=zmr.id)
                record.state = ZoomMeetingRecord.State.COMPENSATED
                if record.live_class_id:
                    record.historical_live_class_id = record.live_class_id
                record.live_class = None
                record.is_current = False
                record.save(update_fields=['state', 'historical_live_class_id', 'live_class', 'is_current', 'updated_at'])

            if live_class and live_class.zoom_meeting_id == meeting_id:
                live_class.zoom_meeting_id = ''
                live_class.zoom_uuid = ''
                live_class.save(update_fields=['zoom_meeting_id', 'zoom_uuid'])

            after_state = {
                "dop_status": dop.status,
                "dop_version": dop.version,
                "reservation_status": "RELEASED" if reservation else None,
                "zmr_state": "COMPENSATED" if zmr else None,
            }

            audit_entry = ZoomAdminAuditLog.objects.create(
                admin_user=user,
                action="MANUAL_RELEASE",
                target_live_class=live_class,
                target_dop=dop,
                target_meeting_id=meeting_id,
                target_host=reservation.host_account if reservation else None,
                resolution_type=resolution_type,
                reason=reason,
                evidence=remote_evidence,
                before_state=before_state,
                after_state=after_state,
                ip_address=request.META.get('REMOTE_ADDR')
            )

        return Response(
            {
                "status": "RELEASED",
                "audit_id": audit_entry.id,
                "dop_id": dop.id,
                "resolution_type": resolution_type,
                "message": "Host reservation safely released under verified administrative audit."
            },
            status=drf_status.HTTP_200_OK
        )


@method_decorator(csrf_exempt, name='dispatch')
class ZoomWebhookView(APIView):
    """
    Server-to-server webhook receiver for Zoom events:
    - endpoint.url_validation (HMAC SHA-256 challenge response)
    - recording.completed (authenticates signature, persists event, and queues Celery transfer)
    - meeting.participant_joined / meeting.participant_left (attendance logging)
    """
    authentication_classes = []
    permission_classes = [permissions.AllowAny]

    def post(self, request):
        import os
        import json
        from django.conf import settings
        from courses.services.recording import ZoomRecordingService
        from courses.models import ZoomWebhookEvent
        from django.db import transaction, IntegrityError, OperationalError, connection
        from django.utils import timezone

        # Access raw_body FIRST before reading any data streams
        raw_body = request.body
        try:
            body_data = json.loads(raw_body.decode('utf-8')) if raw_body else {}
        except Exception:
            body_data = {}

        event = body_data.get('event')

        # 1. URL validation challenge from Zoom (during initial webhook endpoint verification)
        if event == 'endpoint.url_validation':
            from django.core.exceptions import ImproperlyConfigured
            plain_token = body_data.get('payload', {}).get('plainToken', '')
            try:
                response_data = ZoomRecordingService.validate_zoom_webhook_challenge(plain_token)
            except ImproperlyConfigured as e:
                return Response({"error": str(e)}, status=drf_status.HTTP_503_SERVICE_UNAVAILABLE)
            return Response(response_data, status=drf_status.HTTP_200_OK)

        # 2. Signature verification on all actual webhook deliveries
        signature_header = (
            request.headers.get('x-zm-signature')
            or request.META.get('HTTP_X_ZM_SIGNATURE', '')
        )
        timestamp_header = (
            request.headers.get('x-zm-request-timestamp')
            or request.META.get('HTTP_X_ZM_REQUEST_TIMESTAMP', '')
        )

        is_valid = ZoomRecordingService.verify_webhook_signature(
            raw_body_bytes=raw_body,
            signature_header=signature_header,
            timestamp_header=timestamp_header
        )
        if not is_valid:
            logger.warning("[ZoomWebhook] Signature verification failed or timestamp expired.")
            return Response({"error": "Invalid signature or expired timestamp"}, status=drf_status.HTTP_401_UNAUTHORIZED)

        # 3. Account ID validation & schema validation
        configured_account_id = getattr(settings, 'ZOOM_ACCOUNT_ID', None) or os.environ.get('ZOOM_ACCOUNT_ID', '')
        payload = body_data.get('payload', {})
        if not isinstance(payload, dict):
            payload = {}
        if configured_account_id:
            payload_acc_id = str(payload.get('account_id') or body_data.get('account_id') or '').strip()
            if payload_acc_id and payload_acc_id != str(configured_account_id).strip():
                logger.warning(f"[ZoomWebhook] account_id mismatch: received={payload_acc_id}, expected={configured_account_id}")
                return Response({"error": "Unauthorized account_id"}, status=drf_status.HTTP_403_FORBIDDEN)

        object_data = payload.get('object', {})
        if not isinstance(object_data, dict):
            object_data = {}

        if not event or not isinstance(body_data, dict):
            return Response({"error": "Invalid payload format"}, status=drf_status.HTTP_400_BAD_REQUEST)

        if str(event).startswith('user.') and not (object_data.get('id') or object_data.get('email') or payload.get('id') or payload.get('email')):
            return Response({"error": "Malformed user event payload: missing user identifier"}, status=drf_status.HTTP_400_BAD_REQUEST)

        if str(event).startswith('meeting.') and not (object_data.get('id') or object_data.get('uuid')):
            return Response({"error": "Malformed meeting event payload: missing meeting id or uuid"}, status=drf_status.HTTP_400_BAD_REQUEST)

        meeting_uuid = object_data.get('uuid', '')
        meeting_id = str(object_data.get('id') or '')
        event_ts = body_data.get('event_ts', '')

        # Extract participant identifier for participant events to prevent deduplication collisions
        participant_data = {}
        if isinstance(object_data, dict) and 'participant' in object_data:
            participant_data = object_data.get('participant', {})
        elif isinstance(payload, dict) and 'participant' in payload:
            participant_data = payload.get('participant', {})
        if not isinstance(participant_data, dict):
            participant_data = {}

        p_id = str(
            participant_data.get('participant_uuid')
            or participant_data.get('user_id')
            or participant_data.get('id')
            or participant_data.get('registrant_id')
            or ''
        ).strip()

        if not p_id and participant_data:
            uname = str(participant_data.get('user_name') or '').strip()
            if uname:
                p_id = uname
            else:
                import hashlib
                p_id = hashlib.md5(json.dumps(participant_data, sort_keys=True).encode('utf-8')).hexdigest()[:12]

        # Canonical idempotency key
        if event in ('meeting.participant_joined', 'meeting.participant_left'):
            event_id = f"zoom:{event}:{meeting_uuid or meeting_id}:{p_id}:{event_ts}"
        elif str(event).startswith('user.'):
            u_ident = str(object_data.get('id') or object_data.get('email') or payload.get('id') or payload.get('email') or 'user')
            event_id = f"zoom:{event}:{u_ident}:{event_ts}"
        else:
            event_id = f"zoom:{event}:{meeting_uuid or meeting_id}:{event_ts}"

        # Find matching LiveClass if present. Meeting, participant and recording
        # events carry a time, so a meeting ID shared by several classes (a series)
        # resolves to the occurrence the event belongs to -- never the latest
        # scheduled one, which may be next week's class.
        event_at = None
        if str(event).startswith(('meeting.', 'recording.')):
            from courses.services.zoom_attendance import event_time
            event_at = event_time(
                participant_data.get('join_time') or participant_data.get('leave_time')
                or object_data.get('start_time'),
                fallback=str(event_ts) if event_ts else None,
            )
        live_class = ZoomRecordingService.find_live_class_for_zoom_meeting(meeting_id, meeting_uuid, at=event_at)

        # 4. Durable persistence via trusted SECURITY DEFINER function or ORM create
        is_redelivery = False
        try:
            with transaction.atomic():
                if connection.vendor == 'postgresql':
                    with connection.cursor() as cursor:
                        cursor.execute(
                            """
                            SELECT id, is_existing FROM fn_record_authenticated_webhook(
                                %s, %s, %s::jsonb, %s, %s, %s, %s
                            )
                            """,
                            [
                                event_id,
                                event or 'unknown',
                                json.dumps(body_data),
                                live_class.id if live_class else None,
                                meeting_uuid,
                                str(p_id),
                                int(event_ts) if str(event_ts).isdigit() else None
                            ]
                        )
                        rec_row = cursor.fetchone()
                        ev_id, is_redelivery = rec_row[0], bool(rec_row[1])
                    webhook_event = ZoomWebhookEvent.objects.get(id=ev_id)
                else:
                    webhook_event = ZoomWebhookEvent.objects.create(
                        event_id=event_id,
                        event_type=event or 'unknown',
                        payload=body_data,
                        live_class=live_class,
                        meeting_uuid=meeting_uuid,
                        participant_uuid=str(p_id),
                        event_ts=int(event_ts) if str(event_ts).isdigit() else None,
                        status=ZoomWebhookEvent.Status.RECEIVED
                    )
        except (IntegrityError, OperationalError):
            is_redelivery = True
            webhook_event = ZoomWebhookEvent.objects.filter(event_id=event_id).first()
            if not webhook_event:
                import time
                time.sleep(0.05)
                webhook_event = ZoomWebhookEvent.objects.filter(event_id=event_id).first()

            if not webhook_event:
                logger.error(f"[ZoomWebhook] Database conflict or table lock; event not found: {event_id}")
                return Response({"error": "Database concurrency conflict"}, status=drf_status.HTTP_500_INTERNAL_SERVER_ERROR)

        # Check for duplicates across both Postgres function and ORM create paths
        if webhook_event and (is_redelivery or webhook_event.status in (ZoomWebhookEvent.Status.PROCESSED, ZoomWebhookEvent.Status.PROCESSING)):
            # If already processed or actively processing, safely ignore duplicate
            if webhook_event.status in (ZoomWebhookEvent.Status.PROCESSED, ZoomWebhookEvent.Status.PROCESSING):
                logger.info(f"[ZoomWebhook] Duplicate webhook event already {webhook_event.status}: {event_id}")
                return Response(
                    {"status": "duplicate_ignored", "event_id": event_id},
                    status=drf_status.HTTP_200_OK
                )

            # If terminal failure, safely ignore duplicate redelivery (do NOT reopen)
            ev_payload = dict(webhook_event.payload) if isinstance(webhook_event.payload, dict) else {}
            if webhook_event.status == ZoomWebhookEvent.Status.FAILED and ev_payload.get('_terminal_failure') is True:
                logger.info(
                    f"[ZoomWebhook] Redelivery duplicate for terminal failed event: {event_id} "
                    f"({ev_payload.get('_failure_reason', webhook_event.error_message)}). Skipping dispatch."
                )
                return Response(
                    {
                        "status": "terminal_failure_ignored",
                        "event_id": event_id,
                        "reason": ev_payload.get('_failure_reason', '')
                    },
                    status=drf_status.HTTP_200_OK
                )

            # Recoverable event (status=RECEIVED or FAILED with _retryable): retry task dispatch on redelivery
            logger.info(f"[ZoomWebhook] Recoverable webhook redelivery for event {event_id} (status={webhook_event.status}). Retrying dispatch.")

        # 5. Handle recording.completed: atomic claim and dispatch Celery task
        if event == 'recording.completed':
            from courses.tasks import process_zoom_recording_completed

            # Concurrency-safe event claim:
            # Only one request/thread may transition the event from RECEIVED (or retryable FAILED on redelivery)
            # to PROCESSING. The transaction is committed and closed BEFORE the network call (.delay()).
            claimed = False
            current_status = ''
            try:
                import datetime
                now_time = timezone.now()
                initial_lease = (now_time + datetime.timedelta(seconds=900)).isoformat()

                if connection.vendor != 'sqlite':
                    # Engine supports true row-level locking (PostgreSQL in production/RDS)
                    with transaction.atomic():
                        locked_event = ZoomWebhookEvent.objects.select_for_update().filter(id=webhook_event.id).first()
                        if not locked_event:
                            return Response({"error": "Event not found"}, status=drf_status.HTTP_500_INTERNAL_SERVER_ERROR)

                        payload_meta = dict(locked_event.payload) if isinstance(locked_event.payload, dict) else {}

                        # Guard: Never reopen terminal failures on redelivery
                        if locked_event.status == ZoomWebhookEvent.Status.FAILED and payload_meta.get('_terminal_failure') is True:
                            logger.info(
                                f"[ZoomWebhook] Locked event #{locked_event.id} ({event_id}) is marked terminal failure "
                                f"({payload_meta.get('_failure_reason', locked_event.error_message)}). Skipping dispatch."
                            )
                            return Response(
                                {
                                    "status": "terminal_failure_ignored",
                                    "event_id": event_id,
                                    "reason": payload_meta.get('_failure_reason', '')
                                },
                                status=drf_status.HTTP_200_OK
                            )

                        can_claim = (
                            locked_event.status == ZoomWebhookEvent.Status.RECEIVED
                            or (
                                is_redelivery
                                and locked_event.status == ZoomWebhookEvent.Status.FAILED
                                and payload_meta.get('_terminal_failure') is not True
                                and payload_meta.get('_retryable') is True
                            )
                        )

                        if can_claim:
                            payload_meta['_dispatched_at'] = now_time.isoformat()
                            payload_meta['_last_heartbeat_at'] = now_time.isoformat()
                            payload_meta['_worker_lease_expires_at'] = initial_lease
                            payload_meta['_heartbeat_stage'] = 'dispatched_to_broker'
                            locked_event.payload = payload_meta
                            locked_event.status = ZoomWebhookEvent.Status.PROCESSING
                            locked_event.error_message = ''
                            locked_event.save(update_fields=['status', 'error_message', 'payload'])
                            claimed = True
                        else:
                            claimed = False
                            current_status = locked_event.status
                else:
                    # SQLite (local dev/tests) lacks row locks; single-statement atomic UPDATE
                    # guarantees safe concurrency without table-level upgrade deadlocks.
                    refreshed = ZoomWebhookEvent.objects.filter(id=webhook_event.id).first()
                    payload_meta = dict(refreshed.payload) if (refreshed and isinstance(refreshed.payload, dict)) else {}

                    # Guard: Never reopen terminal failures on redelivery
                    if refreshed and refreshed.status == ZoomWebhookEvent.Status.FAILED and payload_meta.get('_terminal_failure') is True:
                        logger.info(
                            f"[ZoomWebhook] Refreshed event #{refreshed.id} ({event_id}) is marked terminal failure "
                            f"({payload_meta.get('_failure_reason', refreshed.error_message)}). Skipping dispatch."
                        )
                        return Response(
                            {
                                "status": "terminal_failure_ignored",
                                "event_id": event_id,
                                "reason": payload_meta.get('_failure_reason', '')
                            },
                            status=drf_status.HTTP_200_OK
                        )

                    payload_meta['_dispatched_at'] = now_time.isoformat()
                    payload_meta['_last_heartbeat_at'] = now_time.isoformat()
                    payload_meta['_worker_lease_expires_at'] = initial_lease
                    payload_meta['_heartbeat_stage'] = 'dispatched_to_broker'

                    allowed_statuses = [ZoomWebhookEvent.Status.RECEIVED]
                    if is_redelivery and payload_meta.get('_terminal_failure') is not True and payload_meta.get('_retryable') is True:
                        allowed_statuses.append(ZoomWebhookEvent.Status.FAILED)
                    rows_updated = ZoomWebhookEvent.objects.filter(
                        id=webhook_event.id,
                        status__in=allowed_statuses
                    ).update(status=ZoomWebhookEvent.Status.PROCESSING, error_message='', payload=payload_meta)
                    claimed = (rows_updated > 0)
                    if not claimed:
                        refreshed = ZoomWebhookEvent.objects.filter(id=webhook_event.id).first()
                        current_status = refreshed.status if refreshed else ''
            except OperationalError as op_err:
                logger.warning(f"[ZoomWebhook] DB lock contention on {event_id}: {op_err}. Another thread claimed event.")
                claimed = False
                current_status = 'claimed_by_concurrent_worker'

            if not claimed:
                logger.info(
                    f"[ZoomWebhook] Concurrent/duplicate webhook delivery for event {event_id} "
                    f"already claimed with status={current_status}. Skipping dispatch."
                )
                return Response(
                    {"status": "duplicate_ignored", "event_id": event_id},
                    status=drf_status.HTTP_200_OK
                )

            # Network dispatch occurs OUTSIDE the database transaction
            try:
                process_zoom_recording_completed.delay(webhook_event.id)
            except Exception as dispatch_err:
                logger.error(
                    f"[ZoomWebhook] Celery task dispatch failed for event {event_id}: {dispatch_err}",
                    exc_info=True
                )
                # Revert status back to RECEIVED so Zoom can retry delivery
                try:
                    with transaction.atomic():
                        revert_event = ZoomWebhookEvent.objects.select_for_update().filter(id=webhook_event.id).first()
                        if revert_event and revert_event.status == ZoomWebhookEvent.Status.PROCESSING:
                            revert_payload = dict(revert_event.payload) if isinstance(revert_event.payload, dict) else {}
                            revert_payload['_worker_lease_expires_at'] = None
                            revert_payload['_heartbeat_stage'] = 'dispatch_failed'
                            revert_event.payload = revert_payload
                            revert_event.status = ZoomWebhookEvent.Status.RECEIVED
                            revert_event.error_message = f"Task dispatch failed: {str(dispatch_err)}"
                            revert_event.save(update_fields=['status', 'error_message', 'payload'])
                except Exception as revert_err:
                    logger.error(f"[ZoomWebhook] Failed to revert event {event_id} status: {revert_err}")

                return Response(
                    {"error": "Task queue temporarily unavailable. Please retry.", "event_id": event_id},
                    status=drf_status.HTTP_503_SERVICE_UNAVAILABLE
                )

            return Response(
                {"status": "queued", "event_id": event_id, "is_redelivery": is_redelivery},
                status=drf_status.HTTP_200_OK
            )

        # 6. Participant joined / left events
        if event in ('meeting.participant_joined', 'meeting.participant_left'):
            from django.conf import settings
            if not getattr(settings, 'ENABLE_ZOOM_ATTENDANCE_V2', False):
                logger.info(f"[ZoomWebhook] Zoom Attendance V2 is disabled by feature flag. Recording {event} as IGNORED.")
                webhook_event.status = ZoomWebhookEvent.Status.IGNORED
                webhook_event.save(update_fields=['status'])
                return Response({"status": "disabled", "event_id": event_id}, status=drf_status.HTTP_200_OK)

            from courses.tasks import process_zoom_participant_webhook_task
            webhook_event.status = ZoomWebhookEvent.Status.PROCESSING
            webhook_event.save(update_fields=['status'])
            try:
                process_zoom_participant_webhook_task.delay(webhook_event.id)
            except Exception as dispatch_err:
                logger.error(f"[ZoomWebhook] Failed to dispatch participant webhook {event_id}: {dispatch_err}")
                webhook_event.status = ZoomWebhookEvent.Status.RECEIVED
                webhook_event.error_message = f"Participant task dispatch failed: {str(dispatch_err)}"
                webhook_event.save(update_fields=['status', 'error_message'])
                return Response(
                    {"error": "Task queue temporarily unavailable. Please retry.", "event_id": event_id},
                    status=drf_status.HTTP_503_SERVICE_UNAVAILABLE,
                )

            return Response(
                {"status": "queued", "event_id": event_id},
                status=drf_status.HTTP_200_OK
            )

        # 6b. Meeting ended event -> safely complete host reservation + trigger report reconciliation
        if event == 'meeting.ended':
            from django.conf import settings
            if live_class:
                try:
                    from courses.services.zoom_lifecycle import complete_zoom_meeting_reservation
                    complete_zoom_meeting_reservation(
                        live_class_id=live_class.id,
                        meeting_id=meeting_id,
                        meeting_uuid=meeting_uuid,
                        source="webhook_meeting_ended",
                    )
                except Exception as comp_err:
                    logger.warning(f"[ZoomWebhook] Failed to complete reservation for LiveClass #{live_class.id} on meeting.ended: {comp_err}")

            from courses.services.attendance_automation import automatic_reconciliation_allowed
            if live_class and getattr(settings, 'ENABLE_ZOOM_ATTENDANCE_V2', False) and not automatic_reconciliation_allowed(live_class):
                logger.info(f"[ZoomWebhook] LiveClass #{live_class.id} is before ZOOM_ATTENDANCE_AUTOMATION_START (or it is not set); no automatic reconciliation.")
            elif live_class and getattr(settings, 'ENABLE_ZOOM_ATTENDANCE_V2', False):
                from courses.tasks import reconcile_zoom_attendance_task
                try:
                    reconcile_zoom_attendance_task.apply_async(args=[live_class.id], countdown=900)
                    logger.info(f"[ZoomWebhook] Scheduled reconciliation for LiveClass #{live_class.id} on meeting.ended.")
                except Exception as task_err:
                    logger.warning(f"[ZoomWebhook] Failed to dispatch reconcile task on meeting.ended: {task_err}")

            webhook_event.status = ZoomWebhookEvent.Status.PROCESSED
            webhook_event.processed_at = timezone.now()
            webhook_event.save(update_fields=['status', 'processed_at'])
            return Response({"status": "received", "event_id": event_id}, status=drf_status.HTTP_200_OK)

        # 6c. User events (user.updated, user.created, user.disassociated, user.deleted)
        if event in ('user.created', 'user.updated', 'user.disassociated', 'user.deleted'):
            from courses.models import ZoomHostAccount
            u_obj = object_data or payload
            z_uid = str(u_obj.get('id') or '').strip()
            z_email = str(u_obj.get('email') or '').strip().lower()

            if z_uid or z_email:
                host_acct = None
                if z_uid:
                    host_acct = ZoomHostAccount.objects.filter(zoom_user_id=z_uid).first()
                if not host_acct and z_email:
                    host_acct = ZoomHostAccount.objects.filter(email__iexact=z_email).first()

                if host_acct:
                    if event in ('user.deleted', 'user.disassociated'):
                        host_acct.status = ZoomHostAccount.Status.INACTIVE
                        host_acct.save(update_fields=['status', 'updated_at'])
                        logger.info(f"[ZoomWebhook] Host account #{host_acct.id} deactivated on {event}.")
                    elif event == 'user.updated':
                        new_email = u_obj.get('email')
                        first_name = u_obj.get('first_name', '')
                        last_name = u_obj.get('last_name', '')
                        display_name = f"{first_name} {last_name}".strip()
                        updates = []
                        if new_email and new_email != host_acct.email:
                            host_acct.email = new_email
                            updates.append('email')
                        if display_name and display_name != host_acct.display_name:
                            host_acct.display_name = display_name
                            updates.append('display_name')
                        if updates:
                            updates.append('updated_at')
                            host_acct.save(update_fields=updates)

            webhook_event.status = ZoomWebhookEvent.Status.PROCESSED
            webhook_event.processed_at = timezone.now()
            webhook_event.save(update_fields=['status', 'processed_at'])
            return Response({"status": "received", "event_id": event_id}, status=drf_status.HTTP_200_OK)

        # 7. Unhandled/ignored events
        webhook_event.status = ZoomWebhookEvent.Status.IGNORED
        webhook_event.save(update_fields=['status'])
        return Response({"status": "ignored", "event_id": event_id}, status=drf_status.HTTP_200_OK)


class VideoProtectionSettingView(APIView):
    """
    API for global video protection configuration:
    - GET: Any authenticated user can read the active protection settings (needed by web/mobile player to configure watermark, screen capture deterrence, etc.).
    - PATCH / PUT: Staff only (is_staff or is_superuser) can update settings.
    """
    def get_permissions(self):
        if self.request.method == 'GET':
            return [permissions.IsAuthenticated()]
        from users.permissions import IsSuperAdminOrAdmin
        return [IsSuperAdminOrAdmin()]

    def get(self, request):
        settings_obj = VideoProtectionSetting.get_settings()
        serializer = VideoProtectionSettingSerializer(settings_obj)
        return Response(serializer.data, status=drf_status.HTTP_200_OK)

    def patch(self, request):
        settings_obj = VideoProtectionSetting.get_settings()
        serializer = VideoProtectionSettingSerializer(settings_obj, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save(updated_by=request.user)
        return Response(serializer.data, status=drf_status.HTTP_200_OK)

    def put(self, request):
        return self.patch(request)




class AttendanceConfigurationView(APIView):
    """
    Authenticated Admin-only API to manage the global attendance percentage configuration.
    """
    permission_classes = [permissions.IsAuthenticated, IsSuperAdminOrAdmin]

    def get(self, request):
        from courses.models import AttendanceConfiguration
        config = AttendanceConfiguration.get_solo()
        serializer = AttendanceConfigurationSerializer(config)
        return Response(serializer.data, status=drf_status.HTTP_200_OK)

    def patch(self, request):
        from courses.models import AttendanceConfiguration
        config = AttendanceConfiguration.get_solo()
        serializer = AttendanceConfigurationSerializer(config, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save(updated_by=request.user)
        return Response(serializer.data, status=drf_status.HTTP_200_OK)

    def put(self, request):
        return self.patch(request)

    def post(self, request):
        return self.patch(request)


class AdminMigrateRentedLmsView(APIView):
    """
    Superadmin-only API to audit (dry-run) and execute 100% idempotent migration
    from the rented LMS master Excel export.
    """
    permission_classes = [permissions.IsAuthenticated, IsSuperAdminOrAdmin]

    def get(self, request):
        return self._handle_migration(request, is_commit=False)

    def post(self, request):
        is_commit = bool(request.data.get('commit', False)) if hasattr(request, 'data') and isinstance(request.data, dict) else False
        return self._handle_migration(request, is_commit=is_commit)

    def _handle_migration(self, request, is_commit=False):
        from courses.rented_lms_service import execute_rented_lms_migration
        file_arg = request.data.get('file') if hasattr(request, 'data') and isinstance(request.data, dict) else None
        try:
            stats = execute_rented_lms_migration(file_path=file_arg, is_commit=is_commit)
            return Response({
                'status': 'success',
                'mode': 'commit' if is_commit else 'dry_run',
                'summary': stats,
                'message': (
                    '100% Migration committed successfully.' if is_commit
                    else 'Dry-run audit successful. No changes made to database. Send POST with {"commit": true} to apply.'
                )
            }, status=drf_status.HTTP_200_OK)
        except Exception as e:
            logger.exception("Rented LMS migration API error: %s", e)
            return Response({
                'status': 'error',
                'message': str(e)
            }, status=drf_status.HTTP_400_BAD_REQUEST)

