"""
The live-class pages (list / today / upcoming / history) run a clean-up step
first that marks finished classes COMPLETED and fills in attendance. That step
must never stop the page from loading: a failure in one class is logged and
skipped, a failure of the whole step is logged and skipped, and the step stops
starting new classes after a short time budget.
"""
from datetime import timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from courses.models import Course, LiveBatch, LiveBatchStudent, LiveClass
from courses.views import LiveClassViewSet

User = get_user_model()


class LiveClassListResilienceTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(username="lr_admin", email="lr_admin@example.com", password="pw")
        self.teacher = User.objects.create_user(username="lr_teacher", password="pw", is_teacher=True)
        self.student = User.objects.create_user(username="lr_student", password="pw")

        self.course = Course.objects.create(
            title="Live Course", course_type=Course.CourseType.LIVE, is_published=True, price=100,
        )
        self.batch = LiveBatch.objects.create(course=self.course, instructor=self.teacher, batch_type=LiveBatch.BatchType.GROUP)
        LiveBatchStudent.objects.create(batch=self.batch, student=self.student)

        now = timezone.now()
        # Two classes that have already finished (still marked LIVE / SCHEDULED).
        self.finished_a = self._make_class("Finished A", now - timedelta(hours=3), LiveClass.ClassStatus.LIVE)
        self.finished_b = self._make_class("Finished B", now - timedelta(hours=2), LiveClass.ClassStatus.SCHEDULED)
        # One class still to come -- must always appear in Upcoming.
        self.upcoming = self._make_class("Tomorrow", now + timedelta(days=1), LiveClass.ClassStatus.SCHEDULED)

    def _make_class(self, title, start, status_value):
        return LiveClass.objects.create(
            course=self.course, batch=self.batch, instructor=self.teacher, title=title,
            scheduled_start=start, duration_minutes=60, status=status_value,
            meeting_provider=LiveClass.MeetingProvider.OTHER, meeting_url="https://example.com/m",
        )

    def _ids(self, res):
        data = res.data.get("results", res.data) if isinstance(res.data, dict) else res.data
        return {row["id"] for row in data}

    def test_page_loads_and_classes_complete_when_attendance_fill_fails(self):
        self.client.force_authenticate(user=self.admin)
        with patch.object(LiveClassViewSet, "_refresh_open_attendance_durations", side_effect=RuntimeError("boom")):
            with self.assertLogs("courses.views", level="ERROR"):
                res = self.client.get("/api/courses/live-classes/upcoming/")

        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIn(self.upcoming.id, self._ids(res))
        # The status change is saved on its own, so both finished classes are COMPLETED.
        self.finished_a.refresh_from_db()
        self.finished_b.refresh_from_db()
        self.assertEqual(self.finished_a.status, LiveClass.ClassStatus.COMPLETED)
        self.assertEqual(self.finished_b.status, LiveClass.ClassStatus.COMPLETED)

    def test_page_loads_when_the_whole_clean_up_crashes(self):
        with patch.object(LiveClassViewSet, "_auto_complete_expired_classes", side_effect=RuntimeError("boom")):
            for user in (self.admin, self.student):
                self.client.force_authenticate(user=user)
                for path in ("/api/courses/live-classes/today/", "/api/courses/live-classes/upcoming/"):
                    with self.assertLogs("courses.views", level="ERROR"):
                        res = self.client.get(path)
                    self.assertEqual(res.status_code, status.HTTP_200_OK, f"{user.username} {path}")
                res = self.client.get("/api/courses/live-classes/upcoming/")
                self.assertIn(self.upcoming.id, self._ids(res))

    def test_clean_up_stops_starting_classes_once_the_time_budget_is_used(self):
        self.client.force_authenticate(user=self.admin)
        with patch.object(LiveClassViewSet, "auto_complete_time_budget_seconds", -1):
            res = self.client.get("/api/courses/live-classes/upcoming/")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.finished_a.refresh_from_db()
        self.assertEqual(self.finished_a.status, LiveClass.ClassStatus.LIVE)  # left for a later load

        # With the normal budget, the next load finishes it.
        self.client.get("/api/courses/live-classes/upcoming/")
        self.finished_a.refresh_from_db()
        self.assertEqual(self.finished_a.status, LiveClass.ClassStatus.COMPLETED)

    def test_page_loads_when_a_finished_class_fails_model_validation(self):
        """
        The production 500: a finished class whose teacher no longer matches its
        batch's teacher can't be saved (LiveClass.save() runs full_clean), so the
        clean-up crashed on it on every load. It must still be completed, and the
        pages must load.
        """
        other_teacher = User.objects.create_user(username="lr_other_teacher", password="pw", is_teacher=True)
        # Create the inconsistent state directly, the way it exists in the data.
        LiveClass.objects.filter(pk=self.finished_a.pk).update(instructor=other_teacher)

        for user in (self.admin, self.student):
            self.client.force_authenticate(user=user)
            for path in ("/api/courses/live-classes/today/", "/api/courses/live-classes/upcoming/"):
                res = self.client.get(path)
                self.assertEqual(res.status_code, status.HTTP_200_OK, f"{user.username} {path}")

        self.finished_a.refresh_from_db()
        self.assertEqual(self.finished_a.status, LiveClass.ClassStatus.COMPLETED)

    def test_normal_clean_up_completes_classes_without_writing_absences(self):
        # Finishing a class must not create ABSENT placeholders: a student without
        # Zoom evidence is NOT_VERIFIED (shown, never stored as an absence).
        self.client.force_authenticate(user=self.admin)
        res = self.client.get("/api/courses/live-classes/today/")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.finished_a.refresh_from_db()
        self.assertEqual(self.finished_a.status, LiveClass.ClassStatus.COMPLETED)
        self.assertFalse(self.finished_a.attendance_records.filter(student=self.student, status="ABSENT").exists())
