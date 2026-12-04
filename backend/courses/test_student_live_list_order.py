"""
The installed Android app (1.0.6) reads only the first page (10) of
GET /api/courses/live-classes/. Students must find their live and upcoming
classes -- with the Join link -- on that first page, not buried behind
older finished classes. Staff/teacher lists and status-filtered requests keep
their scheduled-start order.
"""
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase

from courses.models import Course, LiveBatch, LiveBatchStudent, LiveClass

User = get_user_model()


class StudentLiveListOrderTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(username="ord_admin", email="ord_admin@example.com", password="pw")
        self.teacher = User.objects.create_user(username="ord_teacher", password="pw", is_teacher=True)
        self.student = User.objects.create_user(username="ord_student", password="pw")

        course = Course.objects.create(title="Live", course_type=Course.CourseType.LIVE, is_published=True, price=100)
        self.batch = LiveBatch.objects.create(course=course, instructor=self.teacher, batch_type=LiveBatch.BatchType.GROUP)
        LiveBatchStudent.objects.create(batch=self.batch, student=self.student)

        now = timezone.now()
        # More than a page of finished classes.
        self.past = [
            self._make(f"Past {i}", now - timedelta(days=30 - i), LiveClass.ClassStatus.COMPLETED)
            for i in range(12)
        ]
        self.live = self._make("Live now", now - timedelta(minutes=10), LiveClass.ClassStatus.LIVE)
        self.soon = self._make("Soon", now + timedelta(minutes=30), LiveClass.ClassStatus.SCHEDULED)
        self.later = self._make("Later", now + timedelta(days=2), LiveClass.ClassStatus.SCHEDULED)

    def _make(self, title, start, status_value):
        return LiveClass.objects.create(
            course=self.batch.course, batch=self.batch, instructor=self.teacher, title=title,
            scheduled_start=start, duration_minutes=60, status=status_value,
            meeting_provider=LiveClass.MeetingProvider.OTHER, meeting_url=f"https://example.com/m/{title.replace(' ', '-')}",
        )

    def _first_page(self, user, query=""):
        self.client.force_authenticate(user=user)
        res = self.client.get(f"/api/courses/live-classes/{query}")
        self.assertEqual(res.status_code, 200)
        return res.data["results"] if isinstance(res.data, dict) else res.data

    def test_student_first_page_starts_with_live_then_upcoming_with_join_links(self):
        rows = self._first_page(self.student)
        self.assertEqual([r["id"] for r in rows[:3]], [self.live.id, self.soon.id, self.later.id])
        # The live class carries its Join link; classes not yet open show as
        # scheduled ("Upcoming") with no join option.
        self.assertEqual((rows[0]["status"], rows[0]["meeting_url"]), ("LIVE", "https://example.com/m/Live-now"))
        for row in rows[1:3]:
            self.assertEqual((row["status"], row["meeting_url"]), ("SCHEDULED", None))
        # Finished classes follow, most recent first.
        self.assertEqual(rows[3]["id"], self.past[-1].id)

    def test_staff_list_keeps_scheduled_start_order(self):
        rows = self._first_page(self.admin)
        self.assertEqual(rows[0]["id"], self.past[0].id)

    def test_status_filtered_student_list_keeps_scheduled_start_order(self):
        rows = self._first_page(self.student, "?status=COMPLETED")
        self.assertEqual(rows[0]["id"], self.past[0].id)
