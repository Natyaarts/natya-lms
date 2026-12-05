"""Manual recording upload: batch/date, attach to a class or add a recording-only class, students see it."""
from datetime import timedelta
from unittest import mock

from django.core import signing
from django.utils import timezone
from rest_framework.test import APITestCase

from courses.models import Course, LiveBatch, LiveBatchStudent, LiveClass
from courses.services import manual_recordings
from notifications.models import Notification
from users.models import User

# Synthetic accounts only (ids far from any real/protected account).
BUCKET = "test-bucket"


def _user(uid, username, **extra):
    defaults = {"is_student": True}
    defaults.update(extra)
    return User.objects.create_user(id=uid, username=username, password="x", **defaults)


class FakeS3:
    def __init__(self):
        self.objects = {}
        self.presigned = []

    def generate_presigned_url(self, op, Params, ExpiresIn):
        self.presigned.append((op, Params, ExpiresIn))
        return f"https://{Params['Bucket']}.s3.amazonaws.com/{Params['Key']}?X-Amz-Signature=abc"

    def head_object(self, Bucket, Key):
        if Key not in self.objects:
            raise Exception("404 Not Found")
        return {"ContentLength": self.objects[Key]}


class ManualRecordingTests(APITestCase):
    def setUp(self):
        self.s3 = FakeS3()
        patches = [
            mock.patch.object(manual_recordings, "_client", return_value=self.s3),
            mock.patch.object(manual_recordings, "_bucket", return_value=BUCKET),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

        self.admin = User.objects.create_superuser(id=6201, username="rec_admin", email="ra@example.test", password="x")
        self.teacher = _user(6202, "rec_teacher", is_teacher=True, is_student=False)
        self.substitute = _user(6203, "rec_sub", is_teacher=True, is_student=False)
        self.other_teacher = _user(6204, "rec_other_teacher", is_teacher=True, is_student=False)
        self.student = _user(6205, "rec_student")
        self.outsider = _user(6206, "rec_outsider")

        self.course = Course.objects.create(title="Grade 2 Live", description="", price=0, course_type="LIVE", is_published=True)
        self.batch = LiveBatch.objects.create(course=self.course, instructor=self.teacher, batch_type="GROUP")
        self.batch.substitute_teachers.add(self.substitute)
        LiveBatchStudent.objects.create(batch=self.batch, student=self.student)
        self.other_batch = LiveBatch.objects.create(course=self.course, instructor=self.other_teacher, batch_type="GROUP")

        self.day = timezone.now().replace(microsecond=0) - timedelta(days=2)
        self.past_class = LiveClass.objects.create(
            course=self.course, batch=self.batch, title="Week 3", scheduled_start=self.day,
            duration_minutes=60, meeting_url="https://zoom.us/j/1", status=LiveClass.ClassStatus.SCHEDULED,
        )

    # ---- helpers ----
    def _as(self, user):
        self.client.force_authenticate(user)
        return self.client

    def _start(self, user, size=1000, name="class.mp4", **target):
        target = target or {"batch": self.batch.id}
        return self._as(user).post(
            "/api/courses/live-classes/recording-upload/start/",
            {"file_name": name, "file_size": size, **target}, format="json",
        )

    def _uploaded(self, resp):
        """Pretend the browser's PUT succeeded."""
        key = self.s3.presigned[-1][1]["Key"]
        self.s3.objects[key] = 1000
        return resp.json()["upload_token"], key

    def _finish(self, user, token, **extra):
        return self._as(user).post(
            "/api/courses/live-classes/recording-upload/finish/", {"upload_token": token, **extra}, format="json",
        )

    # ---- start ----
    def test_start_gives_a_signed_s3_link_for_the_batch(self):
        resp = self._start(self.admin, name="Week 3 class.MOV")
        self.assertEqual(resp.status_code, 200, resp.content)
        body = resp.json()
        op, params, expires = self.s3.presigned[-1]
        self.assertEqual(op, "put_object")
        self.assertEqual(params["Bucket"], BUCKET)
        self.assertTrue(params["Key"].startswith(f"recordings/manual/batch_{self.batch.id}/"))
        self.assertTrue(params["Key"].endswith(".mov"))
        self.assertEqual(params["ContentType"], "video/quicktime")
        self.assertEqual(body["content_type"], "video/quicktime")
        self.assertEqual(expires, manual_recordings.UPLOAD_LINK_SECONDS)
        self.assertIn("X-Amz-Signature", body["upload_url"])

    def test_who_may_upload(self):
        for user in (self.admin, self.teacher, self.substitute):
            self.assertEqual(self._start(user).status_code, 200, user.username)
        self.assertEqual(self._start(self.other_teacher).status_code, 403)
        self.assertEqual(self._start(self.student).status_code, 403)
        self.assertEqual(self._start(self.outsider).status_code, 403)

    def test_start_rejects_bad_files(self):
        self.assertEqual(self._start(self.admin, name="notes.pdf").status_code, 400)
        self.assertEqual(self._start(self.admin, size=0).status_code, 400)
        resp = self._start(self.admin, size=manual_recordings.MAX_VIDEO_BYTES + 1)
        self.assertEqual(resp.status_code, 400)
        self.assertIn("5 GB", resp.json()["detail"])
        self.assertEqual(self._start(self.admin, batch=999999).status_code, 404)

    def test_cancelled_class_refused(self):
        LiveClass.objects.filter(pk=self.past_class.pk).update(status=LiveClass.ClassStatus.CANCELLED)
        self.assertEqual(self._start(self.admin, live_class=self.past_class.id).status_code, 400)

    # ---- finish: recording only ----
    def test_recording_only_class_for_batch_and_date(self):
        token, key = self._uploaded(self._start(self.teacher))
        when = (self.day - timedelta(days=1)).isoformat()
        resp = self._finish(self.teacher, token, scheduled_start=when, duration_minutes=75, title="Missed Zoom recording")
        self.assertEqual(resp.status_code, 201, resp.content)
        lc = LiveClass.objects.get(pk=resp.json()["id"])
        self.assertTrue(lc.is_recording_only)
        self.assertEqual(lc.batch, self.batch)
        self.assertEqual(lc.course, self.course)
        self.assertEqual(lc.instructor, self.teacher)
        self.assertEqual(lc.title, "Missed Zoom recording")
        self.assertEqual(lc.duration_minutes, 75)
        self.assertEqual(lc.status, LiveClass.ClassStatus.COMPLETED)
        self.assertEqual(lc.meeting_url, "")
        self.assertEqual(lc.recording_url, f"https://{BUCKET}.s3.ap-south-1.amazonaws.com/{key}")
        self.assertEqual(lc.recording_status, LiveClass.RecordingStatus.COMPLETED)
        self.assertTrue(resp.json()["is_recording_only"])
        self.assertTrue(Notification.objects.filter(recipient=self.student, title="Recording available: Missed Zoom recording").exists())

        # The batch's student sees it, with its recording, in class history.
        rows = self._as(self.student).get("/api/courses/live-classes/history/?page_size=50").json()
        rows = rows.get("results", rows)
        mine = [r for r in rows if r["id"] == lc.id]
        self.assertEqual(len(mine), 1)
        self.assertTrue(mine[0]["recording_url"])
        # Someone outside the batch does not.
        rows = self._as(self.outsider).get("/api/courses/live-classes/history/?page_size=50").json()
        rows = rows.get("results", rows)
        self.assertFalse([r for r in rows if r["id"] == lc.id])

    def test_default_title_and_needs_a_past_date(self):
        token, _ = self._uploaded(self._start(self.admin))
        self.assertEqual(self._finish(self.admin, token).status_code, 400)
        future = (timezone.now() + timedelta(days=1)).isoformat()
        self.assertEqual(self._finish(self.admin, token, scheduled_start=future).status_code, 400)
        resp = self._finish(self.admin, token, scheduled_start=self.day.isoformat())
        self.assertEqual(resp.status_code, 201, resp.content)
        self.assertEqual(resp.json()["title"], "Grade 2 Live - class recording")

    # ---- finish: attach ----
    def test_attach_to_the_class_chosen_at_start(self):
        token, key = self._uploaded(self._start(self.substitute, live_class=self.past_class.id))
        self.assertTrue(key.startswith(f"recordings/live-classes/{self.past_class.id}/manual_"))
        resp = self._finish(self.substitute, token)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.past_class.refresh_from_db()
        self.assertEqual(self.past_class.recording_url, f"https://{BUCKET}.s3.ap-south-1.amazonaws.com/{key}")
        self.assertEqual(self.past_class.status, LiveClass.ClassStatus.COMPLETED)
        self.assertFalse(self.past_class.is_recording_only)
        self.assertEqual(LiveClass.objects.filter(batch=self.batch).count(), 1)

    def test_attach_works_for_a_class_whose_teacher_no_longer_matches_its_batch(self):
        LiveClass.objects.filter(pk=self.past_class.pk).update(instructor=self.other_teacher)
        token, _ = self._uploaded(self._start(self.admin))
        resp = self._finish(self.admin, token, live_class=self.past_class.id)
        self.assertEqual(resp.status_code, 201, resp.content)
        self.past_class.refresh_from_db()
        self.assertTrue(self.past_class.recording_url)

    def test_attach_only_within_the_batch(self):
        foreign = LiveClass.objects.create(
            course=self.course, batch=self.other_batch, title="Other", scheduled_start=self.day,
            duration_minutes=60, meeting_url="https://zoom.us/j/2",
        )
        token, _ = self._uploaded(self._start(self.admin))
        self.assertEqual(self._finish(self.admin, token, live_class=foreign.id).status_code, 400)
        foreign.refresh_from_db()
        self.assertEqual(foreign.recording_url, "")

    def test_future_class_keeps_its_status(self):
        LiveClass.objects.filter(pk=self.past_class.pk).update(scheduled_start=timezone.now() + timedelta(days=1))
        token, _ = self._uploaded(self._start(self.admin, live_class=self.past_class.id))
        self.assertEqual(self._finish(self.admin, token).status_code, 201)
        self.past_class.refresh_from_db()
        self.assertEqual(self.past_class.status, LiveClass.ClassStatus.SCHEDULED)

    # ---- finish: refusals ----
    def test_refuses_missing_file_foreign_or_forged_tokens(self):
        resp = self._start(self.admin)
        token = resp.json()["upload_token"]  # never uploaded
        self.assertEqual(self._finish(self.admin, token, scheduled_start=self.day.isoformat()).status_code, 400)
        self._uploaded(resp)
        self.assertEqual(self._finish(self.teacher, token, scheduled_start=self.day.isoformat()).status_code, 403)
        forged = signing.dumps({"k": "recordings/x.mp4", "b": self.batch.id, "c": None, "u": self.admin.id}, salt="other")
        self.assertEqual(self._finish(self.admin, forged, scheduled_start=self.day.isoformat()).status_code, 400)
        self.assertEqual(self._finish(self.student, token).status_code, 403)
        self.assertFalse(LiveClass.objects.filter(is_recording_only=True).exists())

    # ---- classes on a day ----
    def test_classes_of_the_batch_on_a_day(self):
        LiveClass.objects.create(
            course=self.course, batch=self.batch, title="Cancelled one", scheduled_start=self.day + timedelta(hours=1),
            duration_minutes=60, meeting_url="https://zoom.us/j/3", status=LiveClass.ClassStatus.CANCELLED,
        )
        start = (self.day - timedelta(hours=3)).isoformat()
        end = (self.day + timedelta(hours=21)).isoformat()
        url = "/api/courses/live-classes/recording-upload/classes/"
        resp = self._as(self.teacher).get(url, {"batch": self.batch.id, "start": start, "end": end})
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual([r["title"] for r in resp.json()], ["Week 3"])
        self.assertFalse(resp.json()[0]["has_recording"])
        self.assertEqual(self._as(self.other_teacher).get(url, {"batch": self.batch.id, "start": start, "end": end}).status_code, 403)
        self.assertEqual(self._as(self.admin).get(url, {"batch": self.batch.id}).status_code, 400)
