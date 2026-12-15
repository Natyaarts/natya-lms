"""
Admin "Live class history" filters on GET /api/courses/live-classes/history/
(courses/services/class_history_filters.py): date range as calendar days in
the admin's time zone, course, batch, teacher, mentor, provider (incl. hand
uploads), recording, class report, attendance, series / one-off, batch type,
search and sort -- with the normal page / page_size paging.
"""
import datetime

from django.contrib.auth import get_user_model
from django.test import TestCase
from rest_framework.test import APIClient

from courses.models import (
    Attendance, Course, LiveBatch, LiveClass, LiveClassReport, RecurrenceRule, UnmatchedZoomParticipant,
)

User = get_user_model()
UTC = datetime.timezone.utc


class HistoryFilterTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="hf_admin", password="x", is_staff=True, is_superuser=True)
        self.t1 = User.objects.create_user(username="hf_t1", password="x", is_teacher=True,
                                           first_name="Anaswara", last_name="Syam")
        self.t2 = User.objects.create_user(username="hf_t2", password="x", is_teacher=True,
                                           first_name="Reshma", last_name="Nair")
        self.mentor = User.objects.create_user(username="hf_m1", password="x", is_mentor=True,
                                               first_name="Meera", last_name="Menon")
        self.student = User.objects.create_user(username="hf_s1", password="x")
        self.course = Course.objects.create(title="Carnatic Vocal", course_type=Course.CourseType.LIVE,
                                            is_published=True, price=0)
        self.course2 = Course.objects.create(title="G 182 CMS", course_type=Course.CourseType.LIVE,
                                             is_published=True, price=0)
        # Fixed ids, so a batch number never also appears in a title or course ("G 182").
        self.batch = LiveBatch.objects.create(id=9701, course=self.course, instructor=self.t1, mentor=self.mentor,
                                              batch_type=LiveBatch.BatchType.GROUP)
        self.batch2 = LiveBatch.objects.create(id=9702, course=self.course, instructor=self.t2,
                                               batch_type=LiveBatch.BatchType.GROUP)
        self.batch3 = LiveBatch.objects.create(id=9703, course=self.course2, instructor=self.t1,
                                               batch_type=LiveBatch.BatchType.ONE_TO_ONE)
        series = RecurrenceRule.objects.create(frequency=RecurrenceRule.Frequency.WEEKLY, weekdays=[1])

        # 27 Oct 2026 20:00 UTC = 28 Oct 01:30 in India
        self.late_night = self.cls("Carnatic Basic class", datetime.datetime(2026, 10, 27, 20, 0, tzinfo=UTC),
                                   recording_url="https://cdn.example/a.mp4", recurrence_rule=series)
        self.oct_15 = self.cls("Varnam practice", datetime.datetime(2026, 10, 15, 12, 30, tzinfo=UTC),
                               batch=self.batch2)
        self.sub = self.cls("Adavu drills", datetime.datetime(2026, 10, 10, 6, 0, tzinfo=UTC),
                            substitute_instructor=self.t2, provider=LiveClass.MeetingProvider.GOOGLE_MEET,
                            meeting_url="https://meet.example/abc")
        self.upload = self.cls("Unit-2 revision", datetime.datetime(2026, 10, 5, 6, 0, tzinfo=UTC),
                               batch=self.batch3, provider=LiveClass.MeetingProvider.OTHER, meeting_url="",
                               is_recording_only=True, recording_url="https://cdn.example/u.mp4")
        # Cancelled classes are never history (past SCHEDULED ones are auto-completed on read).
        self.cancelled = self.cls("Cancelled class", datetime.datetime(2026, 10, 12, 6, 0, tzinfo=UTC),
                                  status=LiveClass.ClassStatus.CANCELLED)

        LiveClassReport.objects.create(live_class=self.oct_15, teacher=self.t2, topics_covered="Varnam",
                                       is_visible_to_students=True)
        LiveClassReport.objects.create(live_class=self.sub, teacher=self.t2, topics_covered="Adavu")
        Attendance.objects.create(live_class=self.oct_15, student=self.student, status=Attendance.Status.PRESENT)
        Attendance.objects.create(live_class=self.late_night, student=self.student, status=Attendance.Status.ABSENT)
        UnmatchedZoomParticipant.objects.create(live_class=self.sub, participant_name="Guest phone")

    def cls(self, title, start, status=LiveClass.ClassStatus.COMPLETED, batch=None,
            provider=LiveClass.MeetingProvider.ZOOM, meeting_url="https://zoom.example/j/1", **extra):
        return LiveClass.objects.create(
            title=title, batch=batch or self.batch, meeting_url=meeting_url, meeting_provider=provider,
            scheduled_start=start, duration_minutes=60, status=status, **extra,
        )

    def get(self, query="", user=None, expect=200):
        client = APIClient()
        client.force_authenticate(user or self.admin)
        res = client.get(f"/api/courses/live-classes/history/?page_size=100&{query}")
        self.assertEqual(res.status_code, expect, res.content)
        return res.data

    def ids(self, query=""):
        return [r["id"] for r in self.get(query)["results"]]

    def test_no_filters_lists_completed_classes_newest_first(self):
        self.assertEqual(self.ids(), [self.late_night.id, self.oct_15.id, self.sub.id, self.upload.id])
        self.assertEqual(self.ids("sort=oldest"), [self.upload.id, self.sub.id, self.oct_15.id, self.late_night.id])

    def test_dates_are_calendar_days_in_the_admins_time_zone(self):
        q = "date_from=2026-10-28&date_to=2026-10-28"
        self.assertEqual(self.ids(q), [self.late_night.id])                         # default Asia/Kolkata
        self.assertEqual(self.ids(q + "&tz=Asia/Kolkata"), [self.late_night.id])
        self.assertEqual(self.ids(q + "&tz=UTC"), [])                               # 27 Oct in UTC
        self.assertEqual(self.ids(q + "&tz=Mars/Base"), [self.late_night.id])        # unknown -> India time
        self.assertEqual(self.ids("date_from=2026-10-11&date_to=2026-10-20"), [self.oct_15.id])
        self.assertEqual(self.ids("date_to=2026-10-10"), [self.sub.id, self.upload.id])
        self.assertEqual(self.ids("date_from=2026-10-16"), [self.late_night.id])

    def test_course_batch_teacher_and_mentor(self):
        self.assertEqual(self.ids(f"course={self.course2.id}"), [self.upload.id])
        self.assertEqual(self.ids(f"batch={self.batch2.id}"), [self.oct_15.id])
        # Teacher: the class's teacher or its substitute.
        self.assertEqual(self.ids(f"teacher={self.t1.id}"), [self.late_night.id, self.sub.id, self.upload.id])
        self.assertEqual(self.ids(f"teacher={self.t2.id}"), [self.oct_15.id, self.sub.id])
        self.assertEqual(self.ids(f"mentor={self.mentor.id}"), [self.late_night.id, self.sub.id])

    def test_provider_and_recording(self):
        self.assertEqual(self.ids("provider=GOOGLE_MEET"), [self.sub.id])
        self.assertEqual(self.ids("provider=zoom"), [self.late_night.id, self.oct_15.id])
        self.assertEqual(self.ids("provider=OTHER"), [])                            # hand uploads are "UPLOADED"
        self.assertEqual(self.ids("provider=UPLOADED"), [self.upload.id])
        self.assertEqual(self.ids("has_recording=true"), [self.late_night.id, self.upload.id])
        self.assertEqual(self.ids("has_recording=false"), [self.oct_15.id, self.sub.id])

    def test_report_attendance_series_and_batch_type(self):
        self.assertEqual(self.ids("report=shared"), [self.oct_15.id])
        self.assertEqual(self.ids("report=in_review"), [self.sub.id])
        self.assertEqual(self.ids("report=missing"), [self.late_night.id, self.upload.id])
        self.assertEqual(self.ids("attendance=attended"), [self.oct_15.id])
        # Absent-only and empty classes count as "nobody attended"; an uploaded video does not.
        self.assertEqual(self.ids("attendance=none"), [self.late_night.id, self.sub.id])
        self.assertEqual(self.ids("attendance=to_identify"), [self.sub.id])
        self.assertEqual(self.ids("class_type=series"), [self.late_night.id])
        self.assertEqual(self.ids("class_type=single"), [self.oct_15.id, self.sub.id, self.upload.id])
        self.assertEqual(self.ids("batch_type=ONE_TO_ONE"), [self.upload.id])
        self.assertEqual(self.ids("batch_type=group"), [self.late_night.id, self.oct_15.id, self.sub.id])

    def test_search_words(self):
        self.assertEqual(self.ids("q=carnatic basic"), [self.late_night.id])
        self.assertEqual(self.ids("q=anaswara syam"), [self.late_night.id, self.sub.id, self.upload.id])
        self.assertEqual(self.ids("q=reshma"), [self.oct_15.id, self.sub.id])        # teacher or substitute
        self.assertEqual(self.ids("q=meera"), [self.late_night.id, self.sub.id])     # mentor
        self.assertEqual(self.ids(f"q=%23{self.batch2.id}"), [self.oct_15.id])       # "#<batch>"
        self.assertEqual(self.ids(f"q=batch {self.batch2.id}"), [self.oct_15.id])    # as shown: "Group Batch #<id>"
        self.assertEqual(self.ids("q=vocal varnam"), [self.oct_15.id])               # course + title
        # Spacing and punctuation are ignored.
        self.assertEqual(self.ids("q=g182"), [self.upload.id])
        self.assertEqual(self.ids("q=G-182 cms"), [self.upload.id])
        self.assertEqual(self.ids("q=unit2"), [self.upload.id])
        self.assertEqual(self.ids("q=one to one"), [self.upload.id])
        self.assertEqual(self.ids("q=nothing like this"), [])

    def test_filters_combine_and_page(self):
        data = self.get(f"teacher={self.t1.id}&has_recording=false&date_from=2026-10-01&page_size=1")
        self.assertEqual((data["count"], [r["id"] for r in data["results"]]), (1, [self.sub.id]))
        data = self.get("page_size=2&page=2")
        self.assertEqual((data["count"], [r["id"] for r in data["results"]]), (4, [self.sub.id, self.upload.id]))

    def test_invalid_values_are_rejected(self):
        for q in ("date_from=28-10-2026", "date_to=2026-13-01", "teacher=abc", "mentor=x1", "provider=SKYPE",
                  "has_recording=maybe", "report=late", "attendance=most", "class_type=weekly",
                  "batch_type=SOLO", "sort=random", "course=abc"):
            self.get(q, expect=400)

    def test_teachers_still_see_only_their_own_classes(self):
        rows = self.get("", user=self.t2)["results"]
        self.assertEqual([r["id"] for r in rows], [self.oct_15.id, self.sub.id])
        self.assertEqual([r["id"] for r in self.get("q=adavu", user=self.t2)["results"]], [self.sub.id])
