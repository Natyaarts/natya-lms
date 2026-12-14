import json
import pathlib
from datetime import timedelta
from unittest import mock

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import override_settings
from django.utils import timezone
from rest_framework.test import APITestCase

from courses.models import Course, LiveBatch, LiveBatchStudent, LiveClass
from notifications.models import WhatsAppDeliveryLog
from notifications.class_time import format_class_time
from notifications.services import (
    InteraktPermanentError,
    InteraktWhatsAppService,
    LiveClassNotificationService,
)
from notifications.tasks import send_live_class_whatsapp_task

User = get_user_model()


@override_settings(
    CELERY_TASK_ALWAYS_EAGER=True,
    CELERY_TASK_EAGER_PROPAGATES=True,
    INTERAKT_SECRET_KEY="test_interakt_key",
    IS_STAGING=False,
    FRONTEND_BASE_URL="https://academy.natyaarts.com",
)
class WhatsAppLiveClassNotificationTests(APITestCase):
    def setUp(self):
        self.teacher = User.objects.create_user(
            username="wa_teacher",
            email="wa_teacher@example.com",
            password="pw",
            is_teacher=True,
        )
        self.student_opted_in = User.objects.create_user(
            username="wa_s1",
            email="wa_s1@example.com",
            password="pw",
            is_student=True,
            first_name="Asha",
            phone_number="+919800000011",
            whatsapp_opt_in=True,
        )
        self.student_default_opt_out = User.objects.create_user(
            username="wa_s2",
            email="wa_s2@example.com",
            password="pw",
            is_student=True,
            first_name="Meera",
            phone_number="+919800000012",
            whatsapp_opt_in=False,  # switched off: must not get WhatsApp
        )
        self.student_other_batch = User.objects.create_user(
            username="wa_s3",
            email="wa_s3@example.com",
            password="pw",
            is_student=True,
            first_name="Kiran",
            phone_number="+919800000013",
            whatsapp_opt_in=True,
        )

        self.course = Course.objects.create(
            title="Mohiniyattam Batch",
            course_type=Course.CourseType.LIVE,
            is_published=True,
        )
        self.batch_1 = LiveBatch.objects.create(
            course=self.course,
            instructor=self.teacher,
            batch_type=LiveBatch.BatchType.GROUP,
            max_participants=20,
        )
        self.batch_2 = LiveBatch.objects.create(
            course=self.course,
            instructor=self.teacher,
            batch_type=LiveBatch.BatchType.GROUP,
            max_participants=20,
        )

        LiveBatchStudent.objects.create(batch=self.batch_1, student=self.student_opted_in)
        LiveBatchStudent.objects.create(batch=self.batch_1, student=self.student_default_opt_out)
        LiveBatchStudent.objects.create(batch=self.batch_2, student=self.student_other_batch)

        self.start_dt = timezone.now() + timedelta(days=1)
        self.live_class = LiveClass.objects.create(
            course=self.course,
            batch=self.batch_1,
            instructor=self.teacher,
            title="Evening Practice",
            scheduled_start=self.start_dt,
            duration_minutes=60,
            meeting_provider=LiveClass.MeetingProvider.ZOOM,
            status=LiveClass.ClassStatus.SCHEDULED,
            zoom_meeting_id="95551112223",
            meeting_url="https://zoom.us/j/95551112223",
            host_url="https://zoom.us/s/95551112223?zak=secret_host_zak",
        )

    def test_new_users_default_on_and_only_opted_in_batch_students_receive_whatsapp(self):
        fresh = User.objects.create_user(username="wa_new", email="wa_new@example.com", password="pw")
        self.assertTrue(fresh.whatsapp_opt_in)
        self.assertFalse(self.student_default_opt_out.whatsapp_opt_in)

        ok_resp = mock.MagicMock(status_code=201)
        ok_resp.json.return_value = {"id": "interakt_msg_1"}

        with mock.patch("requests.post", return_value=ok_resp) as mock_post:
            LiveClassNotificationService.notify_scheduled(self.live_class)

        # Only student_opted_in in batch_1 should receive WhatsApp
        self.assertEqual(mock_post.call_count, 1)
        sent_payload = mock_post.call_args.kwargs["json"]
        self.assertEqual(sent_payload["fullPhoneNumber"], "919800000011")
        self.assertEqual(sent_payload["type"], "Template")
        self.assertEqual(sent_payload["template"]["name"], "live_class_scheduled_v1")
        self.assertEqual(len(sent_payload["template"]["bodyValues"]), 4)
        self.assertEqual(
            sent_payload["template"]["bodyValues"],
            [
                "Asha",
                self.course.title,
                self.live_class.title,
                format_class_time(self.live_class.scheduled_start, "Asia/Kolkata"),
            ],
        )
        self.assertEqual(sent_payload["template"]["buttonValues"], {"0": [str(self.live_class.id)]})
        serialized = json.dumps(sent_payload)
        self.assertNotIn("zoom.us", serialized.lower())
        self.assertNotIn("zak=", serialized.lower())

        log = WhatsAppDeliveryLog.objects.get(recipient=self.student_opted_in, event_type="SCHEDULED")
        self.assertEqual(log.status, WhatsAppDeliveryLog.Status.SENT)
        self.assertEqual(log.provider_message_id, "interakt_msg_1")

    def test_series_occurrences_after_the_first_send_in_app_only(self):
        from notifications.models import Notification

        with mock.patch("requests.post") as mock_post:
            LiveClassNotificationService.notify_scheduled(self.live_class, send_whatsapp=False)
            LiveClassNotificationService.notify_cancelled(self.live_class, send_whatsapp=False)
        mock_post.assert_not_called()
        self.assertFalse(WhatsAppDeliveryLog.objects.exists())
        self.assertTrue(Notification.objects.filter(
            recipient=self.student_opted_in,
            idempotency_key=f"liveclass:{self.live_class.id}:scheduled:{self.student_opted_in.id}",
        ).exists())

    def test_whatsapp_time_is_in_the_students_own_time_zone(self):
        self.student_opted_in.phone_number = "+971501234567"  # UAE
        self.student_opted_in.save(update_fields=["phone_number"])
        ok_resp = mock.MagicMock(status_code=201)
        ok_resp.json.return_value = {"id": "interakt_msg_uae"}
        with mock.patch("requests.post", return_value=ok_resp) as mock_post:
            LiveClassNotificationService.notify_scheduled(self.live_class)
        sent = mock_post.call_args.kwargs["json"]["template"]["bodyValues"][3]
        self.assertEqual(sent, format_class_time(self.live_class.scheduled_start, "Asia/Dubai"))
        self.assertIn("GMT+4", sent)

    def _class_starting_in(self, minutes, title="Morning Adavu"):
        return LiveClass.objects.create(
            course=self.course,
            batch=self.batch_1,
            instructor=self.teacher,
            title=title,
            scheduled_start=timezone.now() + timedelta(minutes=minutes),
            duration_minutes=15,  # short, so classes a few minutes apart don't overlap for the teacher
            meeting_provider=LiveClass.MeetingProvider.ZOOM,
            status=LiveClass.ClassStatus.SCHEDULED,
            zoom_meeting_id=f"9555{minutes:07d}",
            meeting_url=f"https://zoom.us/j/9555{minutes:07d}",
        )

    def test_every_class_gets_one_join_whatsapp_shortly_before_it_starts(self):
        from notifications.tasks import send_class_starting_whatsapp

        soon = self._class_starting_in(30)  # self.live_class (tomorrow) is outside the hour
        ok_resp = mock.MagicMock(status_code=201)
        ok_resp.json.return_value = {"id": "interakt_rem_1"}
        with mock.patch("requests.post", return_value=ok_resp) as mock_post:
            self.assertEqual(send_class_starting_whatsapp.apply().get(), 1)
            self.assertEqual(send_class_starting_whatsapp.apply().get(), 0)  # next 5-minute run

        # Asha only: Meera is switched off, Kiran is in another batch.
        self.assertEqual(mock_post.call_count, 1)
        payload = mock_post.call_args.kwargs["json"]
        self.assertEqual(payload["fullPhoneNumber"], "919800000011")
        self.assertEqual(payload["template"]["name"], "live_class_scheduled_v1")
        self.assertEqual(
            payload["template"]["bodyValues"],
            ["Asha", self.course.title, "Morning Adavu", format_class_time(soon.scheduled_start, "Asia/Kolkata")],
        )
        self.assertEqual(payload["template"]["buttonValues"], {"0": [str(soon.id)]})
        self.assertNotIn("zoom.us", json.dumps(payload).lower())
        log = WhatsAppDeliveryLog.objects.get(event_type="REMINDER")
        self.assertEqual(
            (log.recipient_id, log.live_class_id, log.status, log.provider_message_id),
            (self.student_opted_in.id, soon.id, WhatsAppDeliveryLog.Status.SENT, "interakt_rem_1"),
        )

    def test_class_starting_whatsapp_is_in_the_students_own_time_zone(self):
        from notifications.tasks import send_class_starting_whatsapp

        self.student_opted_in.phone_number = "+447400123456"  # UK
        self.student_opted_in.save(update_fields=["phone_number"])
        soon = self._class_starting_in(45)
        ok_resp = mock.MagicMock(status_code=201)
        ok_resp.json.return_value = {"id": "interakt_rem_uk"}
        with mock.patch("requests.post", return_value=ok_resp) as mock_post:
            send_class_starting_whatsapp.apply().get()
        sent = mock_post.call_args.kwargs["json"]["template"]["bodyValues"][3]
        self.assertEqual(sent, format_class_time(soon.scheduled_start, "Europe/London"))

    def test_class_starting_whatsapp_skips_cancelled_far_off_and_just_announced_classes(self):
        from notifications.tasks import send_class_starting_whatsapp

        cancelled = self._class_starting_in(20, title="Cancelled")
        cancelled.status = LiveClass.ClassStatus.CANCELLED
        cancelled.save(update_fields=["status"])
        self._class_starting_in(90, title="Later today")  # outside the hour: next runs
        last_minute = self._class_starting_in(40, title="Added at the last minute")
        ok_resp = mock.MagicMock(status_code=201)
        ok_resp.json.return_value = {"id": "interakt_sched"}
        with mock.patch("requests.post", return_value=ok_resp) as mock_post:
            LiveClassNotificationService.notify_scheduled(last_minute)  # already has its Join button
            self.assertEqual(mock_post.call_count, 1)
            self.assertEqual(send_class_starting_whatsapp.apply().get(), 0)
        self.assertEqual(mock_post.call_count, 1)
        self.assertFalse(WhatsAppDeliveryLog.objects.filter(event_type="REMINDER").exists())

    @override_settings(WHATSAPP_CLASS_REMINDER_MINUTES=0)
    def test_class_starting_whatsapp_can_be_switched_off(self):
        from notifications.tasks import send_class_starting_whatsapp

        self._class_starting_in(30)
        with mock.patch("requests.post") as mock_post:
            self.assertEqual(send_class_starting_whatsapp.apply().get(), 0)
        mock_post.assert_not_called()

    def test_in_app_class_reminder_shows_the_students_own_time(self):
        from courses.tasks import send_class_reminder
        from notifications.models import Notification

        self.student_opted_in.phone_number = "+971501234567"  # UAE
        self.student_opted_in.save(update_fields=["phone_number"])
        send_class_reminder(self.live_class.id, int(self.live_class.scheduled_start.timestamp()), "1h")
        body = Notification.objects.get(
            idempotency_key=f"liveclass:{self.live_class.id}:reminder:1h:{self.student_opted_in.id}"
        ).body
        self.assertIn(format_class_time(self.live_class.scheduled_start, "Asia/Dubai", with_date=False), body)
        self.assertIn("GMT+4", body)

    def test_reschedule_and_cancel_notifications_and_duplicate_prevention(self):
        ok_resp = mock.MagicMock(status_code=201)
        ok_resp.json.return_value = {"id": "interakt_msg_2"}

        with mock.patch("requests.post", return_value=ok_resp) as mock_post:
            LiveClassNotificationService.notify_scheduled(self.live_class)
            # Duplicate scheduled dispatch must be suppressed by idempotency_key
            LiveClassNotificationService.notify_scheduled(self.live_class)
            self.assertEqual(mock_post.call_count, 1)

            # Reschedule sends new notification
            old_start = self.live_class.scheduled_start
            self.live_class.scheduled_start = old_start + timedelta(hours=2)
            self.live_class.save(update_fields=["scheduled_start"])
            LiveClassNotificationService.notify_rescheduled(self.live_class, old_start)
            self.assertEqual(mock_post.call_count, 2)

            # Cancel sends cancellation notification
            self.live_class.status = LiveClass.ClassStatus.CANCELLED
            self.live_class.save(update_fields=["status"])
            LiveClassNotificationService.notify_cancelled(self.live_class)
            self.assertEqual(mock_post.call_count, 3)

    def test_transient_retry_and_no_premature_whatsapp_when_zoom_not_provisioned(self):
        unprovisioned_lc = LiveClass.objects.create(
            course=self.course,
            batch=self.batch_1,
            instructor=self.teacher,
            title="Unprovisioned Zoom",
            scheduled_start=self.start_dt + timedelta(days=3),
            duration_minutes=60,
            meeting_provider=LiveClass.MeetingProvider.ZOOM,
            status=LiveClass.ClassStatus.SCHEDULED,
            zoom_meeting_id="",
            meeting_url="",
        )
        with mock.patch("requests.post") as mock_post:
            LiveClassNotificationService.notify_scheduled(unprovisioned_lc)
        self.assertEqual(mock_post.call_count, 0)

        # Transient 500 schedules Celery retry (attempts=1, PENDING), then retry succeeds on 201
        from celery.exceptions import Retry
        err_resp = mock.MagicMock(status_code=500)
        ok_resp = mock.MagicMock(status_code=201)
        ok_resp.json.return_value = {"id": "retry_ok"}
        task_kwargs = {
            "recipient_id": self.student_opted_in.id,
            "live_class_id": self.live_class.id,
            "event_type": "SCHEDULED",
            "template_name": "live_class_scheduled_v1",
            "body_values": ["Asha", "Course", "Class", "Time", f"https://academy.natyaarts.com/live-classes/join/{self.live_class.id}"],
            "idempotency_key": "wa:retry:test:1",
        }
        with mock.patch("requests.post", return_value=err_resp):
            with self.assertRaises(Retry):
                send_live_class_whatsapp_task.apply(kwargs=task_kwargs).get()
        retry_log = WhatsAppDeliveryLog.objects.get(idempotency_key="wa:retry:test:1")
        self.assertEqual(retry_log.status, WhatsAppDeliveryLog.Status.PENDING)
        self.assertEqual(retry_log.attempts, 1)

        with mock.patch("requests.post", return_value=ok_resp) as mock_post:
            res = send_live_class_whatsapp_task.apply(kwargs=task_kwargs).get()
        self.assertEqual(res["status"], "SENT")
        self.assertEqual(mock_post.call_count, 1)
        retry_log.refresh_from_db()
        self.assertEqual(retry_log.status, WhatsAppDeliveryLog.Status.SENT)
        self.assertEqual(retry_log.attempts, 2)

        # Forbidden Zoom URL in template is rejected
        with self.assertRaises(InteraktPermanentError):
            InteraktWhatsAppService.send_template(
                phone_number="+919800000011",
                template_name="bad",
                body_values=["https://zoom.us/s/123?zak=abc"],
            )

    def test_enrolled_vs_unenrolled_join_and_no_host_url_exposure(self):
        # Enrolled student can join and never sees host_url
        self.client.force_authenticate(user=self.student_opted_in)
        ok_join = self.client.post(f"/api/courses/live-classes/{self.live_class.id}/join/")
        self.assertEqual(ok_join.status_code, 200)
        self.assertEqual(ok_join.data["meeting_url"], "https://zoom.us/j/95551112223")
        self.assertNotIn("host_url", ok_join.data)

        # Unenrolled student (batch_2 only) gets 403/404
        self.client.force_authenticate(user=self.student_other_batch)
        denied = self.client.post(f"/api/courses/live-classes/{self.live_class.id}/join/")
        self.assertIn(denied.status_code, (403, 404))

    def test_android_app_links_and_assetlinks_configuration(self):
        repo_root = pathlib.Path(settings.BASE_DIR).parent
        assetlinks = json.loads((repo_root / "frontend" / "public" / ".well-known" / "assetlinks.json").read_text(encoding="utf-8"))
        self.assertEqual(assetlinks[0]["target"]["package_name"], "com.natyaarts.academy")
        self.assertIn(
            "86:C7:1F:7F:22:B1:FB:E8:E9:39:0C:33:17:9E:12:94:33:8B:B2:EE:0C:CA:1A:CE:4E:C1:EE:2D:18:BA:41:B5",
            assetlinks[0]["target"]["sha256_cert_fingerprints"],
        )

        app_json = json.loads((repo_root / "mobile" / "app.json").read_text(encoding="utf-8"))
        filters = app_json["expo"]["android"]["intentFilters"]
        self.assertTrue(any(f.get("autoVerify") and f["data"][0]["pathPrefix"] == "/live-classes/join" for f in filters))

        manifest = (repo_root / "mobile" / "android" / "app" / "src" / "main" / "AndroidManifest.xml").read_text(encoding="utf-8")
        self.assertIn('android:autoVerify="true"', manifest)
        self.assertIn('android:pathPrefix="/live-classes/join"', manifest)

