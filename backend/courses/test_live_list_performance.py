"""
The admin Live Classes tabs (Today & Upcoming, History, Cancelled, Batches)
must not slow down as the number of classes grows:

- a class list costs the same number of database queries for 5 classes or 25
  (it used to run one extra query per class, and two per class for students);
- History signs recording links with one reused S3 client, not a new client
  per recording;
- the Batches tab gets each batch's next class and upcoming count from one
  small request (upcoming-by-batch) instead of paging through every upcoming
  class.
"""
from datetime import timedelta
from unittest import mock

from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext, override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from courses.models import Attendance, Course, LiveBatch, LiveBatchStudent, LiveClass, LiveClassReport
from courses.services import recording as recording_service
from courses.services.recording import ZoomRecordingService

User = get_user_model()

S3_SETTINGS = dict(
    AWS_STORAGE_BUCKET_NAME="perf-test-bucket",
    AWS_ACCESS_KEY_ID="AKIAPERFTEST",
    AWS_SECRET_ACCESS_KEY="perf-test-secret",
)


class LiveListQueryCountTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(username="perf_admin", email="perf_admin@example.com", password="pw")
        self.teacher = User.objects.create_user(username="perf_teacher", password="pw", is_teacher=True)
        self.students = [User.objects.create_user(username=f"perf_s{i}", password="pw") for i in range(2)]
        self.course = Course.objects.create(title="Perf", course_type=Course.CourseType.LIVE, is_published=True, price=1)
        self.made = 0

    def _add_batches(self, count):
        now = timezone.now()
        for _ in range(count):
            self.made += 1
            n = self.made
            batch = LiveBatch.objects.create(course=self.course, instructor=self.teacher, batch_type=LiveBatch.BatchType.GROUP)
            for s in self.students:
                LiveBatchStudent.objects.create(batch=batch, student=s)

            def make(start, status_value, **extra):
                return LiveClass.objects.create(
                    course=self.course, batch=batch, instructor=self.teacher, title=f"Class {n}",
                    scheduled_start=start, duration_minutes=60, status=status_value,
                    meeting_provider=LiveClass.MeetingProvider.OTHER, meeting_url="https://example.com/m", **extra,
                )

            make(now + timedelta(hours=2, minutes=n), LiveClass.ClassStatus.SCHEDULED)
            make(now + timedelta(days=3, minutes=n), LiveClass.ClassStatus.SCHEDULED)
            make(now + timedelta(days=4, minutes=n), LiveClass.ClassStatus.CANCELLED)
            past = make(now - timedelta(days=2, minutes=n), LiveClass.ClassStatus.COMPLETED,
                        recording_url=f"https://perf-test-bucket.s3.ap-south-1.amazonaws.com/recordings/{n}.mp4")
            for s in self.students:
                Attendance.objects.create(live_class=past, student=s, status="PRESENT")
            LiveClassReport.objects.create(live_class=past, teacher=self.teacher)

    def _queries(self, user, path):
        self.client.force_authenticate(user=user)
        with CaptureQueriesContext(connection) as ctx:
            res = self.client.get(path)
        self.assertEqual(res.status_code, 200, res.content[:300])
        return len(ctx.captured_queries)

    def test_query_count_does_not_grow_with_the_number_of_classes(self):
        cases = [
            (self.admin, "/api/courses/live-classes/today/?page_size=100"),
            (self.admin, "/api/courses/live-classes/upcoming/?page_size=100"),
            (self.admin, "/api/courses/live-classes/history/?page_size=100"),
            (self.admin, "/api/courses/live-classes/?status=CANCELLED&page_size=100"),
            (self.admin, "/api/courses/live-classes/upcoming-by-batch/"),
            (self.teacher, "/api/courses/live-classes/upcoming/?page_size=100"),
            (self.students[0], "/api/courses/live-classes/upcoming/?page_size=100"),
            (self.students[0], "/api/courses/live-classes/?page_size=100"),
        ]
        self._add_batches(5)
        small = [self._queries(user, path) for user, path in cases]
        self._add_batches(20)
        large = [self._queries(user, path) for user, path in cases]
        for (user, path), few, many in zip(cases, small, large):
            self.assertEqual(few, many, f"{user.username} {path}: {few} queries for 5 batches, {many} for 25")


@override_settings(**S3_SETTINGS)
class RecordingLinkSigningTests(APITestCase):
    def setUp(self):
        recording_service._PRESIGN_CLIENTS.clear()
        self.admin = User.objects.create_superuser(username="sign_admin", email="sign_admin@example.com", password="pw")
        teacher = User.objects.create_user(username="sign_teacher", password="pw", is_teacher=True)
        course = Course.objects.create(title="Sign", course_type=Course.CourseType.LIVE, is_published=True, price=1)
        batch = LiveBatch.objects.create(course=course, instructor=teacher, batch_type=LiveBatch.BatchType.GROUP)
        for i in range(4):
            LiveClass.objects.create(
                course=course, batch=batch, instructor=teacher, title=f"Rec {i}",
                scheduled_start=timezone.now() - timedelta(days=i + 1), duration_minutes=60,
                status=LiveClass.ClassStatus.COMPLETED, meeting_provider=LiveClass.MeetingProvider.OTHER,
                meeting_url="https://example.com/m",
                recording_url=f"https://perf-test-bucket.s3.ap-south-1.amazonaws.com/recordings/{i}.mp4",
            )

    def tearDown(self):
        recording_service._PRESIGN_CLIENTS.clear()

    def test_history_signs_every_recording_with_one_reused_client(self):
        signer = mock.MagicMock()
        signer.generate_presigned_url.side_effect = lambda op, Params, ExpiresIn: f"https://signed.example.com/{Params['Key']}"
        self.client.force_authenticate(user=self.admin)
        with mock.patch.object(ZoomRecordingService, "get_s3_client", return_value=signer) as make_client:
            for _ in range(2):
                res = self.client.get("/api/courses/live-classes/history/?page_size=100")
                self.assertEqual(res.status_code, 200)
                urls = sorted(r["recording_url"] for r in res.data["results"])
                self.assertEqual(urls, [f"https://signed.example.com/recordings/{i}.mp4" for i in range(4)])
        self.assertEqual(make_client.call_count, 1)
        self.assertEqual(signer.generate_presigned_url.call_count, 8)


class UpcomingByBatchTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(username="ubb_admin", email="ubb_admin@example.com", password="pw")
        self.teacher_a = User.objects.create_user(username="ubb_ta", password="pw", is_teacher=True, first_name="Asha", last_name="T")
        self.teacher_b = User.objects.create_user(username="ubb_tb", password="pw", is_teacher=True)
        self.student = User.objects.create_user(username="ubb_student", password="pw")
        course = Course.objects.create(title="UBB", course_type=Course.CourseType.LIVE, is_published=True, price=1)
        self.course = course
        self.batch_a = LiveBatch.objects.create(course=course, instructor=self.teacher_a, batch_type=LiveBatch.BatchType.GROUP)
        self.batch_b = LiveBatch.objects.create(course=course, instructor=self.teacher_b, batch_type=LiveBatch.BatchType.GROUP)
        self.batch_empty = LiveBatch.objects.create(course=course, instructor=self.teacher_b, batch_type=LiveBatch.BatchType.GROUP)
        LiveBatchStudent.objects.create(batch=self.batch_a, student=self.student)

        now = timezone.now()
        self.live_a = self._make(self.batch_a, self.teacher_a, now - timedelta(minutes=10), LiveClass.ClassStatus.LIVE)
        self._make(self.batch_a, self.teacher_a, now + timedelta(days=1), LiveClass.ClassStatus.SCHEDULED)
        self._make(self.batch_a, self.teacher_a, now + timedelta(days=2), LiveClass.ClassStatus.CANCELLED)
        self._make(self.batch_a, self.teacher_a, now - timedelta(days=1), LiveClass.ClassStatus.COMPLETED)
        self.next_b = self._make(self.batch_b, self.teacher_b, now + timedelta(days=3), LiveClass.ClassStatus.SCHEDULED)
        self._make(self.batch_b, self.teacher_b, now + timedelta(days=5), LiveClass.ClassStatus.SCHEDULED)
        self._make(self.batch_b, self.teacher_b, now + timedelta(days=4), LiveClass.ClassStatus.SCHEDULED)
        # Course-level class (no batch): not part of any batch's summary.
        LiveClass.objects.create(
            course=course, instructor=self.teacher_a, title="Course-wide", scheduled_start=now + timedelta(hours=5),
            duration_minutes=60, status=LiveClass.ClassStatus.SCHEDULED,
            meeting_provider=LiveClass.MeetingProvider.OTHER, meeting_url="https://example.com/m",
        )

    def _make(self, batch, teacher, start, status_value):
        return LiveClass.objects.create(
            course=self.course, batch=batch, instructor=teacher, title=f"B{batch.id} {status_value}",
            scheduled_start=start, duration_minutes=45, status=status_value,
            meeting_provider=LiveClass.MeetingProvider.OTHER, meeting_url="https://example.com/m",
        )

    def _summary(self, user):
        self.client.force_authenticate(user=user)
        res = self.client.get("/api/courses/live-classes/upcoming-by-batch/")
        self.assertEqual(res.status_code, 200)
        return {row["batch"]: row for row in res.data}

    def test_next_class_and_count_per_batch(self):
        rows = self._summary(self.admin)
        self.assertEqual(set(rows), {self.batch_a.id, self.batch_b.id})
        self.assertEqual(rows[self.batch_a.id]["upcoming_count"], 2)  # live + scheduled; not cancelled/past
        self.assertEqual(rows[self.batch_a.id]["next"]["id"], self.live_a.id)
        self.assertEqual(rows[self.batch_a.id]["next"]["status"], "LIVE")
        self.assertEqual(rows[self.batch_a.id]["next"]["instructor_name"], "Asha T")
        self.assertEqual(rows[self.batch_a.id]["next"]["duration_minutes"], 45)
        self.assertEqual(rows[self.batch_b.id]["upcoming_count"], 3)
        self.assertEqual(rows[self.batch_b.id]["next"]["id"], self.next_b.id)
        self.assertEqual(rows[self.batch_b.id]["next"]["instructor_name"], "ubb_tb")

    def test_no_meeting_links_in_the_summary(self):
        for row in self._summary(self.admin).values():
            for key in ("meeting_url", "host_url"):
                self.assertNotIn(key, row)
                self.assertNotIn(key, row["next"])

    def test_scoped_like_the_other_class_lists(self):
        self.assertEqual(set(self._summary(self.teacher_a)), {self.batch_a.id})
        self.assertEqual(set(self._summary(self.student)), {self.batch_a.id})

    def test_requires_login(self):
        res = self.client.get("/api/courses/live-classes/upcoming-by-batch/")
        self.assertIn(res.status_code, (401, 403))
