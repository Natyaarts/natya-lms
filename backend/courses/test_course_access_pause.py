"""Per-course access pause (admin "Access" switch): admin API and every student access route."""
from datetime import timedelta

from django.db import IntegrityError, transaction
from django.utils import timezone
from rest_framework.test import APITestCase

from courses.historical_recording_access import visible_sessions
from courses.models import (
    Course,
    CourseAccessPause,
    Enrollment,
    HistoricalRecordingClassMapping,
    HistoricalRecordingSession,
    LiveBatch,
    LiveBatchStudent,
    LiveClass,
    Module,
    VideoLesson,
)
from courses.services.access import accessible_course_ids_for_user, user_has_course_access
from courses.services.course_pause import PAUSED_CODE, PAUSED_MESSAGE
from users.models import AdminAuditLog, User

# Synthetic accounts only (ids far from any real/protected account).


def _user(uid, username, **extra):
    defaults = {"is_student": True}
    defaults.update(extra)
    return User.objects.create_user(id=uid, username=username, password="x", **defaults)


class CourseAccessPauseTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(id=5001, username="pause_admin", email="pa@example.test", password="x")
        self.teacher = _user(5002, "pause_teacher", is_teacher=True, is_student=False)
        self.student = _user(5003, "pause_student")  # gets paused
        self.other = _user(5004, "other_student")  # same course, never paused

        self.live = Course.objects.create(title="Live A", description="", price=0, course_type="LIVE", is_published=True)
        self.recorded = Course.objects.create(title="Rec B", description="", price=0, course_type="RECORDED", is_published=True)
        self.module = Module.objects.create(course=self.live, title="M", order=1)
        self.lesson = VideoLesson.objects.create(module=self.module, title="L", order=1)
        rec_module = Module.objects.create(course=self.recorded, title="M2", order=1)
        self.rec_lesson = VideoLesson.objects.create(module=rec_module, title="L2", order=1)

        for s in (self.student, self.other):
            Enrollment.objects.create(user=s, course=self.live)
        Enrollment.objects.create(user=self.student, course=self.recorded)

        self.batch = LiveBatch.objects.create(course=self.live, instructor=self.teacher, batch_type="GROUP")
        for s in (self.student, self.other):
            LiveBatchStudent.objects.create(batch=self.batch, student=s)
        self.live_class = LiveClass.objects.create(
            course=self.live, instructor=self.teacher, batch=self.batch, title="Adavu",
            scheduled_start=timezone.now() + timedelta(hours=2), duration_minutes=60,
            meeting_url="https://example.com/meeting/1",
        )

    # ---- helpers ----
    def _set(self, paused, course=None, reason=""):
        self.client.force_authenticate(self.admin)
        return self.client.post(
            f"/api/users/admin-users/{self.student.id}/course-access/",
            {"course_id": (course or self.live).id, "paused": paused, "reason": reason},
            format="json",
        )

    def _as(self, user):
        self.client.force_authenticate(user)
        return self.client

    @staticmethod
    def _ids(resp):
        data = resp.json()
        rows = data.get("results", data) if isinstance(data, dict) else data
        return [r["id"] for r in rows]

    # ---- admin API ----
    def test_admin_pause_and_resume_are_recorded_idempotent_and_audited(self):
        r = self._set(True, reason="Fees pending")
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["access_paused"])
        self.assertEqual(r.json()["pause_reason"], "Fees pending")
        self.assertEqual(r.json()["paused_by_name"], "pause_admin")
        self.assertEqual(self._set(True).status_code, 200)  # again: no second pause
        self.assertEqual(CourseAccessPause.objects.filter(student=self.student, course=self.live).count(), 1)

        r = self._set(False)
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.json()["access_paused"])
        pause = CourseAccessPause.objects.get(student=self.student, course=self.live)
        self.assertIsNotNone(pause.resumed_at)
        self.assertEqual(pause.resumed_by, self.admin)
        self.assertEqual(self._set(False).status_code, 200)  # resuming again changes nothing

        actions = list(AdminAuditLog.objects.filter(target_id=str(self.student.id)).values_list("action", flat=True))
        self.assertCountEqual(actions, ["COURSE_ACCESS_PAUSED", "COURSE_ACCESS_RESUMED"])

        # Pausing again later starts a new pause; history is kept.
        self._set(True)
        self.assertEqual(CourseAccessPause.objects.filter(student=self.student, course=self.live).count(), 2)

    def test_only_one_active_pause_per_student_and_course(self):
        CourseAccessPause.objects.create(student=self.student, course=self.live)
        with self.assertRaises(IntegrityError), transaction.atomic():
            CourseAccessPause.objects.create(student=self.student, course=self.live)

    def test_admin_api_validation_and_permissions(self):
        self.client.force_authenticate(self.admin)
        url = f"/api/users/admin-users/{self.student.id}/course-access/"
        self.assertEqual(self.client.post(url, {"course_id": self.live.id}, format="json").status_code, 400)
        self.assertEqual(self.client.post(url, {"course_id": self.live.id, "paused": "yes"}, format="json").status_code, 400)
        self.assertEqual(self.client.post(url, {"course_id": 999999, "paused": True}, format="json").status_code, 404)
        self._as(self.student)
        self.assertEqual(self.client.post(url, {"course_id": self.live.id, "paused": True}, format="json").status_code, 403)
        self.assertFalse(CourseAccessPause.objects.exists())

    def test_admin_course_list_shows_switch_state(self):
        self._set(True, reason="Break")
        rows = {c["course_id"]: c for c in self.client.get(f"/api/users/admin-users/{self.student.id}/courses/").json()}
        self.assertTrue(rows[self.live.id]["access_paused"])
        self.assertEqual(rows[self.live.id]["pause_reason"], "Break")
        self.assertIsNotNone(rows[self.live.id]["paused_at"])
        self.assertFalse(rows[self.recorded.id]["access_paused"])

    # ---- student: courses, content ----
    def test_paused_course_leaves_my_courses_and_is_listed_as_paused(self):
        self._set(True)
        self._as(self.student)
        my = [c["id"] for c in self.client.get("/api/courses/my_courses/").json()]
        self.assertNotIn(self.live.id, my)
        self.assertIn(self.recorded.id, my)  # other courses untouched
        paused = self.client.get("/api/courses/paused/").json()
        self.assertEqual([p["course_id"] for p in paused], [self.live.id])
        self.assertEqual(paused[0]["message"], PAUSED_MESSAGE)
        self.assertEqual(paused[0]["course_title"], "Live A")

        self.assertFalse(user_has_course_access(self.student, self.live))
        self.assertTrue(user_has_course_access(self.student, self.recorded))
        self.assertNotIn(self.live.id, accessible_course_ids_for_user(self.student))
        self.assertIn(self.live.id, accessible_course_ids_for_user(self.other))

    def test_lessons_and_videos_answer_with_the_paused_message(self):
        self._set(True)
        self._as(self.student)
        for url in (f"/api/courses/lessons/{self.lesson.id}/progress/", f"/api/courses/lessons/{self.lesson.id}/playback-auth/"):
            r = self.client.get(url)
            self.assertEqual(r.status_code, 403, url)
            self.assertEqual(r.json(), {"detail": PAUSED_MESSAGE, "code": PAUSED_CODE})
        # The other student, and the paused student's other course, are not affected.
        self._as(self.other)
        self.assertEqual(self.client.get(f"/api/courses/lessons/{self.lesson.id}/progress/").status_code, 200)
        self._as(self.student)
        self.assertEqual(self.client.get(f"/api/courses/lessons/{self.rec_lesson.id}/progress/").status_code, 200)

    # ---- student: live classes ----
    def test_paused_student_does_not_see_or_join_the_courses_live_classes(self):
        self._set(True)
        self._as(self.student)
        for path in ("/api/courses/live-classes/", "/api/courses/live-classes/upcoming/"):
            self.assertNotIn(self.live_class.id, self._ids(self.client.get(path)), path)
        self.assertEqual(self.client.get(f"/api/courses/live-classes/{self.live_class.id}/").status_code, 404)
        r = self.client.post(f"/api/courses/live-classes/{self.live_class.id}/join/", {}, format="json")
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json(), {"detail": PAUSED_MESSAGE, "code": PAUSED_CODE})

        # Same class: the other student, the teacher and the admin are unaffected.
        self._as(self.other)
        self.assertIn(self.live_class.id, self._ids(self.client.get("/api/courses/live-classes/upcoming/")))
        self.assertEqual(self.client.post(f"/api/courses/live-classes/{self.live_class.id}/join/", {}, format="json").status_code, 200)
        self._as(self.teacher)
        self.assertIn(self.live_class.id, self._ids(self.client.get("/api/courses/live-classes/upcoming/")))
        self._as(self.admin)
        self.assertIn(self.live_class.id, self._ids(self.client.get("/api/courses/live-classes/upcoming/")))

    def test_resume_restores_everything(self):
        self._set(True)
        self._set(False)
        self._as(self.student)
        self.assertIn(self.live.id, [c["id"] for c in self.client.get("/api/courses/my_courses/").json()])
        self.assertEqual(self.client.get("/api/courses/paused/").json(), [])
        self.assertIn(self.live_class.id, self._ids(self.client.get("/api/courses/live-classes/upcoming/")))
        self.assertEqual(self.client.post(f"/api/courses/live-classes/{self.live_class.id}/join/", {}, format="json").status_code, 200)
        self.assertEqual(self.client.get(f"/api/courses/lessons/{self.lesson.id}/progress/").status_code, 200)

    def test_pause_does_not_touch_enrolment_batch_or_class_records(self):
        before = (
            Enrollment.objects.filter(user=self.student).count(),
            LiveBatchStudent.objects.filter(student=self.student).count(),
            LiveClass.objects.count(),
        )
        self._set(True)
        self._set(False)
        after = (
            Enrollment.objects.filter(user=self.student).count(),
            LiveBatchStudent.objects.filter(student=self.student).count(),
            LiveClass.objects.count(),
        )
        self.assertEqual(before, after)

    # ---- old-LMS recordings ----
    def test_old_recordings_of_a_paused_course_are_hidden_from_that_student(self):
        session = HistoricalRecordingSession.objects.create(
            course=self.live, source_session_id="S1", source_class_id="CLS1", teacher_name="T",
        )
        HistoricalRecordingClassMapping.objects.create(
            source_class_id="CLS1", batch=self.batch, status=HistoricalRecordingClassMapping.Status.CONFIRMED,
        )
        self.assertIn(session, visible_sessions(self.student))
        self._set(True)
        self.assertNotIn(session, visible_sessions(self.student))
        self.assertIn(session, visible_sessions(self.other))
        self._set(False)
        self.assertIn(session, visible_sessions(self.student))

    # ---- notifications ----
    def test_paused_student_gets_no_class_notifications_or_reminders(self):
        from courses.tasks import send_class_reminder
        from notifications.models import Notification
        from notifications.services import LiveClassNotificationService

        self._set(True)
        recipients = LiveClassNotificationService._get_assigned_students(self.live_class)
        self.assertEqual([u.id for u in recipients], [self.other.id])

        send_class_reminder(self.live_class.id, int(self.live_class.scheduled_start.timestamp()), "1h")
        reminded = set(Notification.objects.filter(title__startswith="Reminder:").values_list("recipient_id", flat=True))
        self.assertEqual(reminded, {self.other.id})

        self._set(False)
        recipients = LiveClassNotificationService._get_assigned_students(self.live_class)
        self.assertCountEqual([u.id for u in recipients], [self.student.id, self.other.id])

    # ---- course page: Assigned Students cards ----
    def _course_students(self, user):
        resp = self._as(user).get(f"/api/courses/{self.live.id}/students/")
        self.assertEqual(resp.status_code, 200, resp.content[:200])
        return {s["id"]: s for s in resp.data["students"]}

    def test_course_page_students_show_each_students_pause_for_admins(self):
        rows = self._course_students(self.admin)
        self.assertFalse(rows[self.student.id]["access_paused"])
        self.assertFalse(rows[self.other.id]["access_paused"])

        self._set(True, reason="Fees pending")
        rows = self._course_students(self.admin)
        self.assertTrue(rows[self.student.id]["access_paused"])
        self.assertEqual(rows[self.student.id]["pause_reason"], "Fees pending")
        self.assertEqual(rows[self.student.id]["paused_by_name"], "pause_admin")
        self.assertIsNotNone(rows[self.student.id]["paused_at"])
        self.assertFalse(rows[self.other.id]["access_paused"])

        # A pause for another course doesn't show on this course's page.
        self._set(False)
        self._set(True, course=self.recorded)
        self.assertFalse(self._course_students(self.admin)[self.student.id]["access_paused"])

    def test_course_page_students_hide_pause_details_from_teachers(self):
        self._set(True, reason="Fees pending")
        rows = self._course_students(self.teacher)
        self.assertIn(self.student.id, rows)
        for key in ("access_paused", "pause_reason", "paused_by_name", "paused_at"):
            self.assertNotIn(key, rows[self.student.id])

    def test_course_page_students_pause_lookup_is_one_query(self):
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        self._set(True)
        self.client.force_authenticate(self.admin)
        url = f"/api/courses/{self.live.id}/students/"
        with CaptureQueriesContext(connection) as before:
            self.client.get(url)
        for i in range(6):
            extra = _user(5100 + i, f"pause_extra_{i}")
            Enrollment.objects.create(user=extra, course=self.live)
            CourseAccessPause.objects.create(student=extra, course=self.live, paused_by=self.admin)
        with CaptureQueriesContext(connection) as after:
            resp = self.client.get(url)
        self.assertEqual(resp.data["count"], 8)
        self.assertEqual(len(before.captured_queries), len(after.captured_queries))
