"""
What a student sees for a live class (website and every app version):
- before it opens: SCHEDULED ("Upcoming") and no meeting link -> no join option;
- from LIVE_CLASS_JOIN_EARLY_MINUTES before the start until the scheduled end,
  or whenever the teacher started it from the LMS: LIVE with the link ->
  "Join Now" -- also when the teacher started the meeting directly in Zoom,
  which leaves the stored status SCHEDULED.
Teachers and admins keep the stored status and their links.
"""
from datetime import timedelta

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework.test import APITestCase

from courses.models import Course, LiveBatch, LiveBatchStudent, LiveClass

User = get_user_model()


class StudentJoinWindowTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(username="jw_admin", email="jw_admin@example.com", password="pw")
        self.teacher = User.objects.create_user(username="jw_teacher", password="pw", is_teacher=True)
        self.student = User.objects.create_user(username="jw_student", password="pw")

        course = Course.objects.create(title="Live", course_type=Course.CourseType.LIVE, is_published=True, price=100)
        self.batch = LiveBatch.objects.create(course=course, instructor=self.teacher, batch_type=LiveBatch.BatchType.GROUP)
        LiveBatchStudent.objects.create(batch=self.batch, student=self.student)

        now = timezone.now()
        # Started in Zoom 5 minutes ago: stored status is still SCHEDULED.
        self.started_in_zoom = self._make("Started in Zoom", now - timedelta(minutes=5), LiveClass.ClassStatus.SCHEDULED)
        # Started from the LMS a little early.
        self.started_in_lms = self._make("Started in LMS", now + timedelta(minutes=20), LiveClass.ClassStatus.LIVE)
        # Opens soon: inside the 10-minute early window.
        self.opening = self._make("Opening", now + timedelta(minutes=5), LiveClass.ClassStatus.SCHEDULED)
        # Later today / later on: not open yet.
        self.upcoming = self._make("Upcoming", now + timedelta(minutes=45), LiveClass.ClassStatus.SCHEDULED)

    def _make(self, title, start, status_value):
        return LiveClass.objects.create(
            course=self.batch.course, batch=self.batch, instructor=self.teacher, title=title,
            scheduled_start=start, duration_minutes=60, status=status_value,
            meeting_provider=LiveClass.MeetingProvider.OTHER, meeting_url=f"https://example.com/m/{title.replace(' ', '-')}",
        )

    def _rows(self, user, path="/api/courses/live-classes/?page_size=100"):
        self.client.force_authenticate(user=user)
        res = self.client.get(path)
        self.assertEqual(res.status_code, 200)
        data = res.data["results"] if isinstance(res.data, dict) else res.data
        return {r["id"]: (r["status"], r["meeting_url"]) for r in data}

    def test_student_sees_join_once_open_and_upcoming_before(self):
        rows = self._rows(self.student)
        self.assertEqual(rows[self.started_in_zoom.id], ("LIVE", "https://example.com/m/Started-in-Zoom"))
        self.assertEqual(rows[self.started_in_lms.id], ("LIVE", "https://example.com/m/Started-in-LMS"))
        self.assertEqual(rows[self.opening.id], ("LIVE", "https://example.com/m/Opening"))
        self.assertEqual(rows[self.upcoming.id], ("SCHEDULED", None))

    def test_website_today_and_upcoming_endpoints_follow_the_same_rule(self):
        today = self._rows(self.student, "/api/courses/live-classes/today/?page_size=100")
        upcoming = self._rows(self.student, "/api/courses/live-classes/upcoming/?page_size=100")
        merged = {**today, **upcoming}
        self.assertEqual(merged[self.started_in_zoom.id][0], "LIVE")
        self.assertEqual(merged[self.upcoming.id], ("SCHEDULED", None))

    def test_teacher_and_admin_keep_the_stored_status_and_links(self):
        for user in (self.teacher, self.admin):
            rows = self._rows(user)
            self.assertEqual(rows[self.started_in_zoom.id], ("SCHEDULED", "https://example.com/m/Started-in-Zoom"), user.username)
            self.assertEqual(rows[self.upcoming.id], ("SCHEDULED", "https://example.com/m/Upcoming"), user.username)

    def test_stored_status_is_not_changed(self):
        self._rows(self.student)
        self.started_in_zoom.refresh_from_db()
        self.assertEqual(self.started_in_zoom.status, LiveClass.ClassStatus.SCHEDULED)
