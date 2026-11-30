"""
Temporary per-course access pause (admin "Access" switch on a student's course).

One student + one course. While a CourseAccessPause row is active (resumed_at is
null) that student:
  - cannot open the course's lessons, videos, progress, assessments or assignments
    (courses.services.access.user_has_course_access / accessible_course_ids_for_user);
  - does not see or join its live classes (LiveClassViewSet) or old recordings
    (historical_recording_access.visible_sessions);
  - gets no live-class notifications or reminders for it.
Attendance is deliberately unchanged (a paused student who cannot join is marked
Absent exactly as any absent student). Nothing here creates, edits or deletes
enrolments, batch places, purchases, attendance or Zoom records.
"""
from rest_framework import status
from rest_framework.response import Response

PAUSED_MESSAGE = "Your access to this course is paused, please contact the academy."
PAUSED_CODE = "course_access_paused"


def paused_course_ids(user):
    """Ids of the courses this user's access is currently paused for."""
    if not user or not getattr(user, "is_authenticated", False):
        return set()
    from courses.models import CourseAccessPause

    return set(
        CourseAccessPause.objects.filter(student=user, resumed_at__isnull=True).values_list("course_id", flat=True)
    )


def is_course_paused(user, course_id):
    if not course_id or not user or not getattr(user, "is_authenticated", False):
        return False
    from courses.models import CourseAccessPause

    return CourseAccessPause.objects.filter(student=user, course_id=course_id, resumed_at__isnull=True).exists()


def paused_student_ids(course_id):
    """Students whose access to this course is currently paused."""
    if not course_id:
        return set()
    from courses.models import CourseAccessPause

    return set(
        CourseAccessPause.objects.filter(course_id=course_id, resumed_at__isnull=True).values_list("student_id", flat=True)
    )


def live_class_course_id(live_class):
    """The course a live class belongs to (its own, or its batch's)."""
    if getattr(live_class, "course_id", None):
        return live_class.course_id
    batch = getattr(live_class, "batch", None)
    return getattr(batch, "course_id", None) if batch else None


def without_paused_students(students, live_class):
    """`students` minus those whose access to this class's course is paused (order kept)."""
    paused = paused_student_ids(live_class_course_id(live_class))
    if not paused:
        return list(students)
    return [s for s in students if getattr(s, "id", None) not in paused]


def paused_response(key="detail"):
    """403 telling the student their access to this course is paused."""
    return Response({key: PAUSED_MESSAGE, "code": PAUSED_CODE}, status=status.HTTP_403_FORBIDDEN)
