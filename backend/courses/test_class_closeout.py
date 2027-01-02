"""Closing a class: attendance + class report required from the go-live time onward."""
import datetime
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from courses.models import Attendance, ClassCloseout, Course, LiveBatch, LiveBatchStudent, LiveClass, LiveClassReport
from courses.services import class_closeout as svc
from courses.tasks import remind_class_closeouts
from notifications.models import Notification
from users.models import AdminAuditLog

User = get_user_model()
NOW = timezone.now()
GO_LIVE = (NOW - datetime.timedelta(days=3)).isoformat()
REPORT = {"topics_covered": "Alarippu, first half", "student_engagement": "GOOD", "homework_instructions": "Practise 10 min"}


@override_settings(CLASS_CLOSEOUT_REQUIRED_FROM=GO_LIVE)
class CloseoutTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="co_admin", password="pw", is_staff=True)
        self.teacher = User.objects.create_user(username="co_teacher", password="pw", is_teacher=True, first_name="Sita")
        self.sub = User.objects.create_user(username="co_sub", password="pw", is_teacher=True)
        self.other = User.objects.create_user(username="co_other", password="pw", is_teacher=True)
        self.s1 = User.objects.create_user(username="co_s1", password="pw", first_name="Anu")
        self.s2 = User.objects.create_user(username="co_s2", password="pw", first_name="Bala")
        self.course = Course.objects.create(title="Bharatanatyam", description="", course_type=Course.CourseType.LIVE)
        self.batch = LiveBatch.objects.create(course=self.course, instructor=self.teacher, batch_type=LiveBatch.BatchType.GROUP, max_participants=10)
        for s in (self.s1, self.s2):
            LiveBatchStudent.objects.create(batch=self.batch, student=s)
        # The students joined the batch before the classes below.
        LiveBatchStudent.objects.filter(batch=self.batch).update(created_at=timezone.now() - datetime.timedelta(days=30))
        self.lc = self._class(hours_ago=3)

    def _class(self, hours_ago, teacher=None, **kw):
        return LiveClass.objects.create(
            batch=self.batch, course=self.course, instructor=teacher or self.teacher, title=f"Class {hours_ago}",
            meeting_url="https://zoom.us/j/1", scheduled_start=NOW - datetime.timedelta(hours=hours_ago),
            duration_minutes=60, **{"status": LiveClass.ClassStatus.COMPLETED, **kw},
        )

    def _att(self, *marks):
        return [{"student": s.id, "status": st} for s, st in marks]

    def _submit(self, user, lc=None, attendance=None, report=REPORT):
        self.client.force_authenticate(user)
        lc = lc or self.lc
        return self.client.post(
            f"/api/courses/class-closeouts/{lc.id}/",
            {"attendance": attendance if attendance is not None else self._att((self.s1, "PRESENT"), (self.s2, "ABSENT")), "report": report},
            format="json",
        )

    # ---- who has to close what ----------------------------------------------

    def test_pending_lists_only_ended_classes_after_go_live(self):
        self._class(hours_ago=24 * 5)  # before go-live
        self._class(hours_ago=-2)  # not started yet
        self._class(hours_ago=0.5)  # still running
        cancelled = self._class(hours_ago=10, status=LiveClass.ClassStatus.CANCELLED)
        self.client.force_authenticate(self.teacher)
        res = self.client.get("/api/courses/class-closeouts/pending/")
        self.assertEqual([r["id"] for r in res.data["results"]], [self.lc.id])
        self.assertNotIn(cancelled.id, [r["id"] for r in res.data["results"]])

    @override_settings(CLASS_CLOSEOUT_REQUIRED_FROM="")
    def test_nothing_required_without_start(self):
        self.client.force_authenticate(self.teacher)
        self.assertEqual(self.client.get("/api/courses/class-closeouts/pending/").data["results"], [])

    def test_substitute_closes_instead_of_teacher(self):
        lc = self._class(hours_ago=6, substitute_instructor=self.sub)
        self.assertEqual([c.id for c in svc.pending_for(self.sub)], [lc.id])
        self.assertNotIn(lc.id, [c.id for c in svc.pending_for(self.teacher)])

    def test_deadline_is_midnight_india_time_and_at_least_two_hours(self):
        start = datetime.datetime(2026, 12, 22, 18, 0, tzinfo=svc.DEADLINE_TZ)
        lc = LiveClass(scheduled_start=start, duration_minutes=60)
        self.assertEqual(svc.deadline(lc), datetime.datetime(2026, 12, 23, 0, 0, tzinfo=svc.DEADLINE_TZ))
        late = LiveClass(scheduled_start=datetime.datetime(2026, 12, 22, 23, 0, tzinfo=svc.DEADLINE_TZ), duration_minutes=45)
        self.assertEqual(svc.deadline(late), datetime.datetime(2026, 12, 23, 1, 45, tzinfo=svc.DEADLINE_TZ))

    # ---- closing ------------------------------------------------------------

    def test_teacher_closes_with_attendance_and_report(self):
        Attendance.objects.create(live_class=self.lc, student=self.s1, status="PRESENT", duration_minutes=50)
        res = self._submit(self.teacher)
        self.assertEqual(res.status_code, 200, res.data)
        co = ClassCloseout.objects.get(live_class=self.lc)
        self.assertTrue(co.is_done)
        self.assertEqual(co.attendance_changes, 0)
        self.assertEqual(LiveClassReport.objects.get(live_class=self.lc).topics_covered, REPORT["topics_covered"])
        self.assertEqual(Attendance.objects.get(live_class=self.lc, student=self.s2).status, "ABSENT")
        self.assertTrue(Attendance.objects.get(live_class=self.lc, student=self.s1).is_manual_override)
        self.client.force_authenticate(self.teacher)
        self.assertEqual(self.client.get("/api/courses/class-closeouts/pending/").data["results"], [])

    def test_changes_from_zoom_are_counted(self):
        Attendance.objects.create(live_class=self.lc, student=self.s1, status="ABSENT", reconciliation_status="RECONCILED")
        self._submit(self.teacher, attendance=self._att((self.s1, "PRESENT"), (self.s2, "PRESENT")))
        self.assertEqual(ClassCloseout.objects.get(live_class=self.lc).attendance_changes, 2)

    def test_every_student_must_be_marked(self):
        res = self._submit(self.teacher, attendance=self._att((self.s1, "PRESENT")))
        self.assertEqual(res.status_code, 400)
        self.assertIn("1 not marked", res.data["detail"])
        self.assertFalse(ClassCloseout.objects.filter(closed_at__isnull=False).exists())
        self.assertFalse(LiveClassReport.objects.exists(), "nothing is saved when anything is missing")

    def test_report_topics_and_engagement_required(self):
        self.assertEqual(self._submit(self.teacher, report={"student_engagement": "GOOD"}).status_code, 400)
        self.assertEqual(self._submit(self.teacher, report={"topics_covered": "x"}).status_code, 400)
        self.assertFalse(Attendance.objects.filter(is_manual_override=True).exists())

    def test_rejects_unknown_student_and_status(self):
        stranger = User.objects.create_user(username="co_stranger", password="pw")
        self.assertEqual(self._submit(self.teacher, attendance=self._att((self.s1, "PRESENT"), (self.s2, "ABSENT"), (stranger, "PRESENT"))).status_code, 400)
        self.assertEqual(self._submit(self.teacher, attendance=self._att((self.s1, "MAYBE"), (self.s2, "ABSENT"))).status_code, 400)

    def test_other_teacher_cannot_close(self):
        self.assertEqual(self._submit(self.other).status_code, 403)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"/api/courses/class-closeouts/{self.lc.id}/").status_code, 403)

    def test_cannot_close_before_class_ends(self):
        running = self._class(hours_ago=0.5)
        self.assertEqual(self._submit(self.teacher, lc=running).status_code, 400)

    def test_roster_prefills_only_real_evidence(self):
        Attendance.objects.create(live_class=self.lc, student=self.s1, status="PRESENT", duration_minutes=40)
        Attendance.objects.create(live_class=self.lc, student=self.s2, status="ABSENT", notes="Did not attend the session")
        self.client.force_authenticate(self.teacher)
        rows = {r["student"]: r for r in self.client.get(f"/api/courses/class-closeouts/{self.lc.id}/").data["students"]}
        self.assertEqual(rows[self.s1.id]["status"], "PRESENT")
        self.assertTrue(rows[self.s1.id]["from_zoom"])
        self.assertIsNone(rows[self.s2.id]["status"], "a placeholder row is not Zoom evidence")

    def test_late_close_is_marked_late(self):
        old = self._class(hours_ago=48)
        self._submit(self.teacher, lc=old)
        self.assertTrue(ClassCloseout.objects.get(live_class=old).was_late)

    def test_not_held_needs_reason(self):
        self.client.force_authenticate(self.teacher)
        url = f"/api/courses/class-closeouts/{self.lc.id}/not-held/"
        self.assertEqual(self.client.post(url, {"reason": ""}, format="json").status_code, 400)
        self.assertEqual(self.client.post(url, {"reason": "Zoom link failed, no students"}, format="json").status_code, 200)
        co = ClassCloseout.objects.get(live_class=self.lc)
        self.assertTrue(co.not_held and co.is_done)

    def test_not_held_links_a_future_makeup_class(self):
        makeup = self._class(hours_ago=-26)
        self.client.force_authenticate(self.teacher)
        url = f"/api/courses/class-closeouts/{self.lc.id}/not-held/"
        res = self.client.post(url, {"reason": "Power cut, no class", "makeup_class": makeup.id}, format="json")
        self.assertEqual(res.status_code, 200, res.data)
        self.assertEqual(ClassCloseout.objects.get(live_class=self.lc).makeup_class_id, makeup.id)
        self.client.force_authenticate(self.admin)
        row = self.client.get("/api/courses/admin/class-closeouts/?show=not_held").data["results"][0]
        self.assertIsNotNone(row["makeup_start"])

    def test_makeup_must_be_future_and_same_batch(self):
        past = self._class(hours_ago=30)
        other_batch = LiveBatch.objects.create(course=self.course, instructor=self.teacher, batch_type=LiveBatch.BatchType.GROUP, max_participants=10)
        elsewhere = LiveClass.objects.create(
            batch=other_batch, course=self.course, instructor=self.teacher, title="Other", meeting_url="https://zoom.us/j/2",
            scheduled_start=NOW + datetime.timedelta(days=3), duration_minutes=60,
        )
        self.client.force_authenticate(self.teacher)
        url = f"/api/courses/class-closeouts/{self.lc.id}/not-held/"
        for bad in (past.id, elsewhere.id, 999999):
            res = self.client.post(url, {"reason": "Power cut, no class", "makeup_class": bad}, format="json")
            self.assertEqual(res.status_code, 400, bad)
        self.assertFalse(ClassCloseout.objects.filter(closed_at__isnull=False).exists())

    def test_detail_gives_what_a_makeup_class_copies(self):
        self.client.force_authenticate(self.teacher)
        data = self.client.get(f"/api/courses/class-closeouts/{self.lc.id}/").data
        self.assertEqual(data["batch_id"], self.batch.id)
        self.assertEqual(data["duration_minutes"], 60)

    def test_teacher_creates_makeup_through_normal_scheduling(self):
        """Exactly what the close-class form sends to the normal scheduling endpoint."""
        lc = self._class(hours_ago=5, meeting_provider=LiveClass.MeetingProvider.GOOGLE_MEET)
        self.client.force_authenticate(self.teacher)
        detail = self.client.get(f"/api/courses/class-closeouts/{lc.id}/").data
        res = self.client.post("/api/courses/live-classes/", {
            "title": f"Make-up: {detail['title']}", "description": detail["description"], "batch": detail["batch_id"],
            "scheduled_start": (NOW + datetime.timedelta(days=2)).isoformat(), "duration_minutes": detail["duration_minutes"],
            "meeting_provider": detail["meeting_provider"], "meeting_url": detail["meeting_url"], "host_url": "",
        }, format="json")
        self.assertEqual(res.status_code, 201, res.data)
        made = LiveClass.objects.get(pk=res.data["id"])
        self.assertEqual((made.batch_id, made.course_id), (self.batch.id, self.course.id))
        res = self.client.post(f"/api/courses/class-closeouts/{lc.id}/not-held/", {"reason": "Teacher unwell", "makeup_class": made.id}, format="json")
        self.assertEqual(res.status_code, 200, res.data)

    # ---- admin --------------------------------------------------------------

    def test_admin_lists_overdue_and_excuses(self):
        old = self._class(hours_ago=48)
        self.client.force_authenticate(self.admin)
        res = self.client.get("/api/courses/admin/class-closeouts/?show=overdue")
        self.assertEqual([r["id"] for r in res.data["results"]], [old.id])
        self.assertEqual(res.data["results"][0]["teacher_name"], "Sita")
        self.assertEqual(self.client.post(f"/api/courses/admin/class-closeouts/{old.id}/excuse/", {"reason": ""}, format="json").status_code, 400)
        self.client.post(f"/api/courses/admin/class-closeouts/{old.id}/excuse/", {"reason": "Teacher was ill"}, format="json")
        self.assertNotIn(old.id, [c.id for c in svc.pending_for(self.teacher)])
        self.assertTrue(AdminAuditLog.objects.filter(action="CLASS_CLOSEOUT_EXCUSED").exists())
        self.client.post(f"/api/courses/admin/class-closeouts/{old.id}/reopen/")
        self.assertIn(old.id, [c.id for c in svc.pending_for(self.teacher)])

    def test_admin_list_is_admin_only(self):
        self.client.force_authenticate(self.teacher)
        self.assertEqual(self.client.get("/api/courses/admin/class-closeouts/").status_code, 403)

    # ---- reminders ------------------------------------------------------------

    def test_reminders_once_when_ended_and_once_when_overdue(self):
        old = self._class(hours_ago=48)
        remind_class_closeouts()
        remind_class_closeouts()
        notes = Notification.objects.filter(recipient=self.teacher)
        self.assertEqual(notes.count(), 2, "one for the new class, one overdue for the old class")
        self.assertTrue(notes.filter(title__startswith="Class overdue", action_url__endswith=f"close={old.id}").exists())
        self.assertTrue(notes.filter(title__startswith="Close your class").exists())

    # ---- pay ----------------------------------------------------------------

    def test_pay_waits_for_closed_class(self):
        from finance import teacher_payroll as pay
        from finance.models import TeacherPayrollLine, TeacherRateCard

        self.assertFalse(pay.counts_as_closed_for_pay(self.lc))
        before = LiveClass(scheduled_start=NOW - datetime.timedelta(days=10), duration_minutes=60, status="COMPLETED")
        self.assertTrue(pay.counts_as_closed_for_pay(before), "classes before go-live are not held back")

        line = TeacherPayrollLine(
            class_title="x", scheduled_start=NOW, scheduled_minutes=60, zoom_minutes=60, attendee_count=1,
            attendance_finalized=True, class_closed=False, rate_card=TeacherRateCard(pk=1),
            rate_tiers_snapshot=[{"min_students": 0, "max_students": None, "hourly_rate": "100"}],
            per_class_amount=Decimal("0"), per_student_amount=Decimal("0"),
        )
        line.rate_card_id = 1
        pay.compute_line(line)
        self.assertIn(pay.CLASS_NOT_CLOSED, line.flags)
        self.assertEqual(line.amount, Decimal("0.00"))
        self.assertTrue(pay.line_is_blocking(line))

        self._submit(self.teacher)
        self.assertTrue(pay.counts_as_closed_for_pay(self.lc))
        self.client.force_authenticate(self.teacher)
        self.client.post(f"/api/courses/class-closeouts/{self.lc.id}/not-held/", {"reason": "Nobody joined at all"}, format="json")
        self.assertFalse(pay.counts_as_closed_for_pay(self.lc), "a class that did not happen is not paid")
