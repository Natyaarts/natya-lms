from django.contrib.auth import get_user_model
from django.utils import timezone
from datetime import timedelta
from rest_framework import status
from rest_framework.test import APITestCase
from courses.models import Course, LiveBatch, LiveBatchStudent, LiveClass, Enrollment

User = get_user_model()


class StudentBatchlessJoinTests(APITestCase):
    """
    A student enrolled in a live course must receive the meeting link (what the
    "Join"/"Join Now" button depends on, on both web and app) for that course's
    classes -- including a course-level class that has no batch.

    LiveClassViewSet.get_queryset already shows a batchless class to any student
    enrolled in its course, so hiding meeting_url for those classes left the
    class visible in the student's list with no way to join it.
    """
    def setUp(self):
        self.teacher = User.objects.create_user(username="t_join", password="pw", is_teacher=True)
        self.student = User.objects.create_user(username="s_join", password="pw")

        self.course = Course.objects.create(
            title="Live Abhinaya", course_type=Course.CourseType.LIVE, is_published=True, price=1000,
        )
        Enrollment.objects.create(user=self.student, course=self.course)

        now = timezone.now()
        # A course-level (batchless) class that is live right now.
        self.batchless = LiveClass.objects.create(
            course=self.course, batch=None, instructor=self.teacher,
            title="Live now (no batch)", scheduled_start=now - timedelta(minutes=5),
            duration_minutes=60, status=LiveClass.ClassStatus.LIVE,
            meeting_url="https://zoom.us/j/111222333",
        )

        # Control: a batched class the student is assigned to -- already works.
        self.batch = LiveBatch.objects.create(
            course=self.course, instructor=self.teacher, batch_type=LiveBatch.BatchType.GROUP,
        )
        LiveBatchStudent.objects.create(batch=self.batch, student=self.student)
        self.batched = LiveClass.objects.create(
            course=self.course, batch=self.batch, instructor=self.teacher,
            title="Live now (batched)", scheduled_start=now - timedelta(minutes=5),
            duration_minutes=60, status=LiveClass.ClassStatus.LIVE,
            meeting_url="https://zoom.us/j/444555666",
        )

    def _meeting_urls(self):
        self.client.force_authenticate(user=self.student)
        res = self.client.get("/api/courses/live-classes/")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        data = res.data.get("results", res.data) if isinstance(res.data, dict) else res.data
        return {c["id"]: c.get("meeting_url") for c in data}

    def test_enrolled_student_gets_join_link_for_batchless_class(self):
        urls = self._meeting_urls()
        # The class is shown to the student in their list...
        self.assertIn(self.batchless.id, urls)
        # ...so it must carry a join link (the Join Now button depends on it).
        self.assertEqual(urls[self.batchless.id], "https://zoom.us/j/111222333")

    def test_assigned_student_gets_join_link_for_batched_class(self):
        urls = self._meeting_urls()
        self.assertEqual(urls.get(self.batched.id), "https://zoom.us/j/444555666")

    def test_unenrolled_student_does_not_get_the_link(self):
        other = User.objects.create_user(username="s_other", password="pw")
        self.client.force_authenticate(user=other)
        res = self.client.get("/api/courses/live-classes/")
        data = res.data.get("results", res.data) if isinstance(res.data, dict) else res.data
        # A student with no enrollment and no batch sees neither class.
        ids = {c["id"] for c in data}
        self.assertNotIn(self.batchless.id, ids)
        self.assertNotIn(self.batched.id, ids)
