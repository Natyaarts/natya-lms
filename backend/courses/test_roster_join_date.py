"""A class's attendance lists only show students who had joined its batch by the class (plus one day)."""
import datetime

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone

from courses.models import Attendance, Course, LiveBatch, LiveBatchStudent, LiveClass
from courses.services import class_closeout
from courses.services.attendance_identity import class_roster
from courses.services.attendance_outcome import display_roster, roster_without_records

User = get_user_model()


class RosterJoinDateTests(TestCase):
    def setUp(self):
        self.teacher = User.objects.create_user(username="rj_teacher", password="x", is_teacher=True, is_student=False)
        self.course = Course.objects.create(title="G 1 BNS", course_type=Course.CourseType.LIVE, is_published=True, price=0)
        self.batch = LiveBatch.objects.create(course=self.course, instructor=self.teacher, batch_type=LiveBatch.BatchType.GROUP)
        self.start = timezone.now() - datetime.timedelta(days=10)
        self.lc = LiveClass.objects.create(
            batch=self.batch, course=self.course, instructor=self.teacher, title="Class",
            meeting_url="https://us06web.zoom.us/j/1?pwd=x", meeting_provider=LiveClass.MeetingProvider.ZOOM,
            scheduled_start=self.start, duration_minutes=60, status=LiveClass.ClassStatus.COMPLETED,
        )
        self.early = self._member("rj_early", self.start - datetime.timedelta(days=5))
        self.grace = self._member("rj_grace", self.start + datetime.timedelta(hours=5))
        self.late = self._member("rj_late", self.start + datetime.timedelta(days=4))

    def _member(self, username, joined):
        user = User.objects.create_user(username=username, password="x")
        m = LiveBatchStudent.objects.create(batch=self.batch, student=user)
        LiveBatchStudent.objects.filter(pk=m.pk).update(created_at=joined)
        return user

    def test_attendance_screen_list(self):
        self.assertEqual({u.pk for u in display_roster(self.lc)}, {self.early.pk, self.grace.pk})
        self.assertEqual([u.pk for u in roster_without_records(self.lc, [self.early.pk])], [self.grace.pk])

    def test_closeout_list_keeps_students_with_a_record(self):
        Attendance.objects.create(live_class=self.lc, student=self.late, status=Attendance.Status.PRESENT, duration_minutes=50)
        ids = {row["student"] for row in class_closeout.roster(self.lc)}
        self.assertEqual(ids, {self.early.pk, self.grace.pk, self.late.pk})

    def test_automatic_absent_list_stays_strict(self):
        self.assertEqual({u.pk for u in class_roster(self.lc)}, {self.early.pk})

    def test_upcoming_class_lists_everyone(self):
        self.lc.scheduled_start = timezone.now() + datetime.timedelta(days=1)
        self.lc.status = LiveClass.ClassStatus.SCHEDULED
        self.assertEqual({u.pk for u in display_roster(self.lc)}, {self.early.pk, self.grace.pk, self.late.pk})
