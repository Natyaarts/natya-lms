from .historical_recording_views import (
    HistoricalRecordingSessionListView,
    HistoricalRecordingListView,
    HistoricalRecordingFiltersView,
    HistoricalRecordingPlaybackView,
    HistoricalRecordingSubtitleView,
)
from .lesson_question_views import LessonAnswerView, LessonCompleteView, LessonQuestionViewSet, LessonQuestionsView
from .daily_check_views import AdminDailyCheckView
from .closeout_views import (
    AdminCloseoutActionView,
    AdminCloseoutListView,
    ClassCloseoutView,
    ClassNotHeldView,
    MyPendingCloseoutsView,
)
from django.urls import path, include
from rest_framework.routers import DefaultRouter
from .views import (
    CourseViewSet, ModuleViewSet, ModuleMaterialViewSet, VideoLessonViewSet, AdminEnrollmentViewSet, LiveClassViewSet, LiveBatchViewSet,
    TeacherAvailabilityViewSet, AssessmentViewSet, AssessmentAttemptViewSet, CertificateViewSet, AssignmentViewSet,
    AssignmentSubmissionViewSet, AdminCertificateListView, AdminCertificateStatusView, AdminAssignmentListView,
    CertificateTemplateView,
    AdminCertificateDesignsView,
    AdminCertificateSettingsView,
    AdminZoomMeetingCreateView,
    AdminZoomManualReviewRequestOTPView,
    AdminZoomManualReviewReleaseView,
    ZoomWebhookView,
    VideoProtectionSettingView,
    AttendanceConfigurationView,
    AdminMigrateRentedLmsView,
)

router = DefaultRouter()
router.register(r'modules', ModuleViewSet, basename='module')
router.register(r'lessons', VideoLessonViewSet, basename='lesson')
router.register(r'enrollments-admin', AdminEnrollmentViewSet, basename='enrollments-admin')
router.register(r'live-classes', LiveClassViewSet, basename='live-class')
router.register(r'live-batches', LiveBatchViewSet, basename='live-batch')
router.register(r'availability', TeacherAvailabilityViewSet, basename='availability')
# Phase 4.2: no list/retrieve on AssessmentViewSet (only `start`); only
# `retrieve`/`submit`/`my` on AssessmentAttemptViewSet -- see each
# viewset's own docstring in courses/views.py for why.
router.register(r'assessments', AssessmentViewSet, basename='assessment')
router.register(r'assessment-attempts', AssessmentAttemptViewSet, basename='assessment-attempt')
# Phase 4.6: list/retrieve (owner-scoped) + `course/<id>` (lazy generate)
# + `verify/<verification_id>` (public) -- see CertificateViewSet's own
# docstring in courses/views.py.
router.register(r'certificates', CertificateViewSet, basename='certificate')
# Phase 4.7: no list/create/update/destroy on AssignmentViewSet (only
# `retrieve`/`submit`); `retrieve`/`my`/`assignment/<id>`/`grade`/
# `return-for-revision` on AssignmentSubmissionViewSet -- see each
# viewset's own docstring in courses/views.py for why.
router.register(r'assignments', AssignmentViewSet, basename='assignment')
router.register(r'assignment-submissions', AssignmentSubmissionViewSet, basename='assignment-submission')
# Study materials inside modules -- see ModuleMaterialViewSet.
router.register(r'materials', ModuleMaterialViewSet, basename='module-material')
# Questions on recorded-course videos -- see lesson_question_views.
router.register(r'lesson-questions', LessonQuestionViewSet, basename='lesson-question')
router.register(r'', CourseViewSet, basename='course')

urlpatterns = [
    # Admin Dashboard Completion gap fix -- MUST come before the router
    # include below: CourseViewSet is registered at the router's root
    # (r''), so its own detail lookup (/<pk>/) would otherwise greedily
    # match "admin" as a course pk first (the exact same URL-shadowing
    # pitfall already hit and fixed elsewhere in this codebase, e.g.
    # notifications/urls.py's device-token/ override).
    path('admin/zoom/create-meeting/', AdminZoomMeetingCreateView.as_view(), name='admin-zoom-create-meeting'),
    path('admin/zoom/manual-review/request-otp/', AdminZoomManualReviewRequestOTPView.as_view(), name='admin-zoom-manual-review-request-otp'),
    path('admin/zoom/manual-review/release/', AdminZoomManualReviewReleaseView.as_view(), name='admin-zoom-manual-review-release'),
    path('zoom/webhook/', ZoomWebhookView.as_view(), name='zoom-webhook'),
    path('certificate-template/', CertificateTemplateView.as_view(), name='certificate-template'),
    path('admin/certificate-template/', CertificateTemplateView.as_view(), name='admin-certificate-template'),
    path('admin/certificate-designs/', AdminCertificateDesignsView.as_view(), name='admin-certificate-designs'),
    path('admin/certificate-settings/', AdminCertificateSettingsView.as_view(), name='admin-certificate-settings'),
    path('class-closeouts/pending/', MyPendingCloseoutsView.as_view(), name='class-closeouts-pending'),
    path('class-closeouts/<int:class_id>/', ClassCloseoutView.as_view(), name='class-closeout'),
    path('class-closeouts/<int:class_id>/not-held/', ClassNotHeldView.as_view(), name='class-closeout-not-held'),
    path('admin/class-closeouts/', AdminCloseoutListView.as_view(), name='admin-class-closeouts'),
    path('admin/daily-check/', AdminDailyCheckView.as_view(), name='admin-daily-check'),
    path('admin/class-closeouts/<int:class_id>/<str:action>/', AdminCloseoutActionView.as_view(), name='admin-class-closeout-action'),
    path('admin/certificate-designs/<int:course_id>/', AdminCertificateDesignsView.as_view(), name='admin-certificate-design-delete'),
    path('admin/certificates/', AdminCertificateListView.as_view(), name='admin-certificates'),
    path('admin/certificates/<int:pk>/status/', AdminCertificateStatusView.as_view(), name='admin-certificate-status'),
    path('admin/assignments/', AdminAssignmentListView.as_view(), name='admin-assignments'),
    path('video-protection-settings/', VideoProtectionSettingView.as_view(), name='video-protection-settings'),
    path('attendance-settings/', AttendanceConfigurationView.as_view(), name='attendance-settings'),
    path('admin/attendance-settings/', AttendanceConfigurationView.as_view(), name='admin-attendance-settings'),
    path('admin/migrate-rented-lms/', AdminMigrateRentedLmsView.as_view(), name='admin-migrate-rented-lms'),
    # Global historical recordings (must precede the router: CourseViewSet sits at r'')
    path('historical-recordings/', HistoricalRecordingListView.as_view(), name='historical-recordings-all'),
    path('historical-recordings/filters/', HistoricalRecordingFiltersView.as_view(), name='historical-recordings-filters'),
    path('historical-recordings/files/<int:file_id>/playback/', HistoricalRecordingPlaybackView.as_view(), name='historical-recordings-playback'),
    path('historical-recordings/files/<int:file_id>/subtitles/', HistoricalRecordingSubtitleView.as_view(), name='historical-recordings-subtitles'),
    path('<int:course_id>/historical-recordings/', HistoricalRecordingSessionListView.as_view(), name='historical-recordings'),
    path('lessons/<int:pk>/questions/', LessonQuestionsView.as_view(), name='lesson-questions'),
    path('lessons/<int:pk>/questions/<int:question_id>/answer/', LessonAnswerView.as_view(), name='lesson-question-answer'),
    path('lessons/<int:pk>/complete/', LessonCompleteView.as_view(), name='lesson-complete'),
    path('', include(router.urls)),
]
