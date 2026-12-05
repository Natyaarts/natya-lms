"""Student access to live-class recordings: the recording-access endpoint (its own
permission check) and HIDE_STUDENT_RECORDING_URLS (students get has_recording only)."""
from datetime import timedelta
from unittest import mock

from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from courses.models import Course, CourseAccessPause, Enrollment, LiveBatch, LiveBatchStudent, LiveClass
from courses.services.live_recording_access import (
    NO_RECORDING_ACCESS_CODE,
    NO_RECORDING_ACCESS_MESSAGE,
    PLAYBACK_URL_EXPIRES_IN,
)
from users.models import User

# Synthetic accounts only (ids far from any real/protected account).
REC = "https://example.com/recordings/class-1.mp4"


def _user(uid, username, **extra):
    defaults = {"is_student": True}
    defaults.update(extra)
    return User.objects.create_user(id=uid, username=username, password="x", **defaults)


class LiveRecordingAccessTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(id=5101, username="rec_admin", email="ra@example.test", password="x")
        self.teacher = _user(5102, "rec_teacher", is_teacher=True, is_student=False)
        self.mentor = _user(5103, "rec_mentor", is_mentor=True, is_student=False)
        self.student = _user(5104, "rec_student")  # in the class's batch
        self.other_batch_student = _user(5105, "rec_other")  # same course, different batch
        self.outsider = _user(5106, "rec_outsider")  # not in the course at all

        self.course = Course.objects.create(title="Live A", description="", price=0, course_type="LIVE", is_published=True)
        for s in (self.student, self.other_batch_student):
            Enrollment.objects.create(user=s, course=self.course)
        self.batch = LiveBatch.objects.create(course=self.course, instructor=self.teacher, mentor=self.mentor, batch_type="GROUP")
        self.other_batch = LiveBatch.objects.create(course=self.course, instructor=self.teacher, batch_type="GROUP")
        LiveBatchStudent.objects.create(batch=self.batch, student=self.student)
        LiveBatchStudent.objects.create(batch=self.other_batch, student=self.other_batch_student)

        past = timezone.now() - timedelta(days=1)
        self.recorded = self._class(self.batch, "Adavu 1", past, REC)
        self.no_recording = self._class(self.batch, "Adavu 2", past, "")
        self.other_batch_class = self._class(self.other_batch, "Adavu 3", past, REC)

    def _class(self, batch, title, start, recording_url, course=None):
        return LiveClass.objects.create(
            course=course or self.course, instructor=self.teacher, batch=batch, title=title,
            scheduled_start=start, duration_minutes=60, meeting_url="https://example.com/meeting/1",
            status=LiveClass.ClassStatus.COMPLETED, recording_url=recording_url,
        )

    def _access(self, user, live_class_id):
        if user is not None:
            self.client.force_authenticate(user)
        return self.client.get(f"/api/courses/live-classes/{live_class_id}/recording-access/")

    def _denied(self, resp):
        self.assertEqual(resp.status_code, 403, resp.content)
        self.assertEqual(resp.json()["detail"], NO_RECORDING_ACCESS_MESSAGE)
        self.assertEqual(resp.json()["code"], NO_RECORDING_ACCESS_CODE)
        self.assertNotIn("url", resp.json())

    @staticmethod
    def _rows(resp):
        data = resp.json()
        return data.get("results", data) if isinstance(data, dict) else data

    # ---- recording-access endpoint ----
    def test_student_in_batch_gets_the_recording(self):
        resp = self._access(self.student, self.recorded.id)
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["url"], REC)
        self.assertEqual(resp.json()["expires_in"], PLAYBACK_URL_EXPIRES_IN)
        self.assertEqual(resp["Cache-Control"], "no-store")

    def test_message_is_exact(self):
        self.assertEqual(NO_RECORDING_ACCESS_MESSAGE, "You don't have access to this recorded class.")

    def test_student_of_another_batch_is_refused(self):
        self._denied(self._access(self.other_batch_student, self.recorded.id))

    def test_student_outside_the_course_is_refused(self):
        self._denied(self._access(self.outsider, self.recorded.id))

    def test_paused_course_is_refused_and_resuming_restores_access(self):
        pause = CourseAccessPause.objects.create(student=self.student, course=self.course, paused_by=self.admin)
        self._denied(self._access(self.student, self.recorded.id))
        pause.resumed_at = timezone.now()
        pause.save(update_fields=["resumed_at"])
        self.assertEqual(self._access(self.student, self.recorded.id).status_code, 200)

    def test_pause_of_another_course_does_not_matter(self):
        other = Course.objects.create(title="Other", description="", price=0, course_type="LIVE", is_published=True)
        CourseAccessPause.objects.create(student=self.student, course=other, paused_by=self.admin)
        self.assertEqual(self._access(self.student, self.recorded.id).status_code, 200)

    def test_class_without_recording_is_refused(self):
        self._denied(self._access(self.student, self.no_recording.id))

    def test_missing_class_gives_the_same_refusal(self):
        self._denied(self._access(self.student, 999999))

    def test_batchless_class_is_refused_even_though_the_student_can_see_it(self):
        # A class with no batch is visible to enrolled students (live-class permission),
        # but recording permission needs batch membership: the two checks are separate.
        lc = self._class(None, "Course-wide", timezone.now() - timedelta(days=1), REC)
        self.client.force_authenticate(self.student)
        visible = [r["id"] for r in self._rows(self.client.get("/api/courses/live-classes/history/"))]
        self.assertIn(lc.id, visible)
        self._denied(self._access(self.student, lc.id))

    def test_teacher_mentor_and_admin_are_pointed_to_their_own_access(self):
        for user in (self.teacher, self.mentor, self.admin):
            resp = self._access(user, self.recorded.id)
            self.assertEqual(resp.status_code, 403)
            self.assertNotIn("url", resp.json())

    def test_signed_in_is_required(self):
        self.client.force_authenticate(None)
        self.assertIn(self._access(None, self.recorded.id).status_code, (401, 403))

    def test_private_s3_recordings_are_signed(self):
        s3 = "https://bucket.s3.ap-south-1.amazonaws.com/recordings/x.mp4"
        lc = self._class(self.batch, "S3", timezone.now() - timedelta(days=1), s3)
        with mock.patch(
            "courses.services.recording.ZoomRecordingService.generate_presigned_download_url",
            return_value=s3 + "?X-Amz-Signature=abc",
        ) as sign:
            resp = self._access(self.student, lc.id)
        self.assertEqual(resp.json()["url"], s3 + "?X-Amz-Signature=abc")
        sign.assert_called_once_with(s3, expires_in=PLAYBACK_URL_EXPIRES_IN)

    # ---- class responses: has_recording, and the switch ----
    def test_switch_off_students_still_get_recording_url(self):
        self.client.force_authenticate(self.student)
        rows = {r["id"]: r for r in self._rows(self.client.get("/api/courses/live-classes/history/"))}
        self.assertEqual(rows[self.recorded.id]["recording_url"], REC)
        self.assertTrue(rows[self.recorded.id]["has_recording"])
        self.assertFalse(rows[self.no_recording.id]["has_recording"])

    @override_settings(HIDE_STUDENT_RECORDING_URLS=True)
    def test_switch_on_students_get_only_has_recording(self):
        self.client.force_authenticate(self.student)
        for path in (
            "/api/courses/live-classes/history/",
            "/api/courses/live-classes/",
            f"/api/courses/live-classes/history/?course={self.course.id}",
            f"/api/courses/live-classes/history/?batch={self.batch.id}",
        ):
            rows = {r["id"]: r for r in self._rows(self.client.get(path))}
            self.assertIn(self.recorded.id, rows, path)
            self.assertIsNone(rows[self.recorded.id]["recording_url"], path)
            self.assertTrue(rows[self.recorded.id]["has_recording"], path)
            self.assertFalse(rows[self.no_recording.id]["has_recording"], path)
        detail = self.client.get(f"/api/courses/live-classes/{self.recorded.id}/").json()
        self.assertIsNone(detail["recording_url"])
        self.assertTrue(detail["has_recording"])
        self.assertNotIn(REC, self.client.get("/api/courses/live-classes/history/").content.decode())
        # ...and the endpoint still plays it for them.
        self.assertEqual(self._access(self.student, self.recorded.id).json()["url"], REC)

    @override_settings(HIDE_STUDENT_RECORDING_URLS=True)
    def test_switch_on_teacher_mentor_admin_unchanged(self):
        for user in (self.teacher, self.mentor, self.admin):
            self.client.force_authenticate(user)
            rows = {r["id"]: r for r in self._rows(self.client.get("/api/courses/live-classes/history/"))}
            self.assertEqual(rows[self.recorded.id]["recording_url"], REC, user.username)
            self.assertTrue(rows[self.recorded.id]["has_recording"])
