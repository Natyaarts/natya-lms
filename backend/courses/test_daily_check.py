"""Admin Daily Check: missing teacher attendance / class reports per India day."""
import datetime
from zoneinfo import ZoneInfo

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from courses.models import (
    Attendance, ClassCloseout, Course, LiveBatch, LiveBatchStudent, LiveClass, LiveClassReport,
)

User = get_user_model()
IST = ZoneInfo("Asia/Kolkata")
URL = "/api/courses/admin/daily-check/"


class DailyCheckTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="dc_admin", password="x", is_staff=True)
        self.teacher = User.objects.create_user(
            username="dc_teacher", password="x", first_name="Thara", last_name="K", is_teacher=True, is_student=False,
        )
        self.mentor = User.objects.create_user(username="dc_mentor", password="x", first_name="Mina", is_mentor=True, is_student=False)
        self.s1 = User.objects.create_user(username="dc_s1", password="x", first_name="Anu", phone_number="+919800000001")
        self.s2 = User.objects.create_user(username="dc_s2", password="x", first_name="Bala")
        self.gone = User.objects.create_user(username="dc_gone", password="x", first_name="Gone", is_active=False)
        self.course = Course.objects.create(title="Bharatanatyam L1", course_type=Course.CourseType.LIVE, is_published=True, price=0)
        self.batch = LiveBatch.objects.create(
            course=self.course, instructor=self.teacher, mentor=self.mentor, batch_type=LiveBatch.BatchType.GROUP,
        )
        for s in (self.s1, self.s2, self.gone, self.teacher):
            LiveBatchStudent.objects.create(batch=self.batch, student=s)
        # The students joined the batch before the classes in these tests.
        LiveBatchStudent.objects.filter(batch=self.batch).update(created_at=timezone.now() - datetime.timedelta(days=30))
        self.day = (timezone.now().astimezone(IST) - datetime.timedelta(days=2)).date()

    def at(self, hour, minute=0, day=None):
        return datetime.datetime.combine(day or self.day, datetime.time(hour, minute), tzinfo=IST)

    def make_class(self, start, status=LiveClass.ClassStatus.COMPLETED, title="Class"):
        return LiveClass.objects.create(
            batch=self.batch, course=self.course, instructor=self.teacher, title=title,
            meeting_url="https://us06web.zoom.us/j/1?pwd=x", meeting_provider=LiveClass.MeetingProvider.ZOOM,
            scheduled_start=start, duration_minutes=60, status=status,
        )

    def get(self, user=None, **params):
        client = APIClient()
        client.force_authenticate(user or self.admin)
        return client.get(URL, params)

    def check(self, day=None):
        res = self.get(date=(day or self.day).isoformat())
        self.assertEqual(res.status_code, 200, res.content)
        return res.data

    def test_admins_only(self):
        self.assertEqual(self.get(self.teacher).status_code, 403)
        self.assertEqual(self.get(self.s1).status_code, 403)
        self.assertEqual(APIClient().get(URL).status_code, 401)
        self.assertEqual(self.get().status_code, 200)

    def test_bad_date(self):
        self.assertEqual(self.get(date="01-01-2027").status_code, 400)

    def test_finished_class_missing_attendance_and_report(self):
        lc = self.make_class(self.at(10))
        data = self.check()
        s = data["summary"]
        self.assertEqual((s["classes"], s["finished"], s["attendance_missing"], s["report_missing"]), (1, 1, 1, 1))
        self.assertEqual(s["students_not_verified"], 2)
        row = data["classes"][0]
        self.assertEqual(row["id"], lc.id)
        self.assertEqual(row["teacher_name"], "Thara K")
        self.assertEqual(row["mentor_name"], "Mina")
        self.assertEqual(row["batch_label"], f"Group Batch #{self.batch.id}")
        self.assertFalse(row["attendance_added"])
        self.assertFalse(row["report_added"])
        # The teacher and an inactive account are not students of the class.
        self.assertEqual([(st["name"], st["status"]) for st in row["students"]], [("Anu", "NOT_VERIFIED"), ("Bala", "NOT_VERIFIED")])
        self.assertEqual(row["students"][0]["phone"], "+919800000001")
        self.assertEqual(data["teachers"][0]["name"], "Thara K")
        self.assertEqual((data["teachers"][0]["attendance_missing"], data["teachers"][0]["report_missing"]), (1, 1))
        self.assertEqual(Attendance.objects.count(), 0)  # read-only

    def test_teacher_attendance_and_report_clear_the_gaps(self):
        lc = self.make_class(self.at(10))
        client = APIClient()
        client.force_authenticate(self.teacher)
        res = client.post(
            f"/api/courses/live-classes/{lc.id}/attendance/",
            [{"student": self.s1.id, "status": "PRESENT"}, {"student": self.s2.id, "status": "ABSENT"}],
            format="json",
        )
        self.assertEqual(res.status_code, 200, res.content)
        LiveClassReport.objects.create(live_class=lc, teacher=self.teacher, topics_covered="Adavus")
        data = self.check()
        s = data["summary"]
        self.assertEqual((s["attendance_missing"], s["report_missing"], s["complete"]), (0, 0, 1))
        self.assertEqual((s["students_present"], s["students_absent"], s["students_not_verified"]), (1, 1, 0))
        row = data["classes"][0]
        self.assertTrue(row["attendance_added"])
        self.assertEqual(row["attendance_by"], "Thara K")
        self.assertTrue(row["report_added"])
        self.assertEqual(row["report_by"], "Thara K")
        self.assertTrue(all(st["by_teacher"] for st in row["students"]))

    def test_cancelled_not_held_and_upcoming_are_not_missing(self):
        self.make_class(self.at(8), status=LiveClass.ClassStatus.CANCELLED)
        not_held = self.make_class(self.at(9))
        ClassCloseout.objects.create(live_class=not_held, teacher=self.teacher, closed_at=self.at(10),
                                     not_held=True, not_held_reason="Teacher unwell")
        later_start = timezone.now() + datetime.timedelta(hours=2)
        LiveClass.objects.create(
            batch=self.batch, course=self.course, instructor=self.teacher, title="Later",
            meeting_url="https://us06web.zoom.us/j/1?pwd=x", meeting_provider=LiveClass.MeetingProvider.ZOOM,
            scheduled_start=later_start, duration_minutes=60,
        )
        s = self.check()["summary"]
        self.assertEqual((s["classes"], s["cancelled"], s["not_held"], s["finished"]), (2, 1, 1, 0))
        self.assertEqual((s["attendance_missing"], s["report_missing"]), (0, 0))
        later = self.check(later_start.astimezone(IST).date())
        self.assertEqual(later["summary"]["upcoming"], 1)
        self.assertEqual(later["summary"]["attendance_missing"], 0)

    def test_days_follow_india_time(self):
        late = self.make_class(self.at(23, 30))                                  # 18:00 UTC same day
        early_next = self.make_class(self.at(0, 30, self.day + datetime.timedelta(days=1)))  # 19:00 UTC previous UTC day
        self.assertEqual([c["id"] for c in self.check()["classes"]], [late.id])
        next_day = self.check(self.day + datetime.timedelta(days=1))
        self.assertEqual([c["id"] for c in next_day["classes"]], [early_next.id])

    def test_week_strip(self):
        self.make_class(self.at(10))
        LiveClassReport.objects.create(
            live_class=self.make_class(self.at(11, day=self.day - datetime.timedelta(days=1))), topics_covered="x",
        )
        week = self.check()["week"]
        self.assertEqual(len(week), 7)
        self.assertEqual(week[-1]["date"], self.day.isoformat())
        self.assertEqual((week[-1]["finished"], week[-1]["attendance_missing"], week[-1]["report_missing"]), (1, 1, 1))
        self.assertEqual((week[-2]["finished"], week[-2]["attendance_missing"], week[-2]["report_missing"]), (1, 1, 0))
        self.assertEqual((week[-1]["complete"], week[-2]["complete"]), (0, 0))

    def test_student_who_joined_after_the_class_is_not_listed(self):
        lc = self.make_class(self.at(10))
        late = User.objects.create_user(username="dc_late", password="x", first_name="Late")
        m = LiveBatchStudent.objects.create(batch=self.batch, student=late)
        # Added three days after the class: not on its list.
        LiveBatchStudent.objects.filter(pk=m.pk).update(created_at=self.at(11) + datetime.timedelta(days=3))
        names = [st["name"] for st in self.check()["classes"][0]["students"]]
        self.assertEqual(names, ["Anu", "Bala"])
        # Added a few hours after the class (inside the one-day grace): still listed.
        LiveBatchStudent.objects.filter(pk=m.pk).update(created_at=self.at(14))
        names = [st["name"] for st in self.check()["classes"][0]["students"]]
        self.assertEqual(names, ["Anu", "Bala", "Late"])
        # Added later but with an attendance row: still shown.
        LiveBatchStudent.objects.filter(pk=m.pk).update(created_at=self.at(11) + datetime.timedelta(days=3))
        Attendance.objects.create(live_class=lc, student=late, status=Attendance.Status.PRESENT, duration_minutes=50, is_manual_override=True)
        names = [st["name"] for st in self.check()["classes"][0]["students"]]
        self.assertIn("Late", names)

