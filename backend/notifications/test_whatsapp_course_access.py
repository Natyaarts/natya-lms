"""WhatsApp + in-app notice when an admin suspends / restores a student's course access."""
from unittest import mock

from django.test import override_settings
from rest_framework.test import APITestCase

from courses.models import Course, Enrollment
from notifications.models import Notification, WhatsAppDeliveryLog
from users.models import User


@override_settings(
    CELERY_TASK_ALWAYS_EAGER=True,
    CELERY_TASK_EAGER_PROPAGATES=True,
    INTERAKT_SECRET_KEY="test_interakt_key",
    IS_STAGING=False,
)
class CourseAccessWhatsAppTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(id=6101, username="acc_admin", email="acc@example.test", password="x")
        self.student = User.objects.create_user(
            id=6102, username="acc_student", password="x", is_student=True,
            first_name="Asha", phone_number="+919800000021",
        )
        self.course = Course.objects.create(title="Bharatanatyam Basics", description="", price=0,
                                            course_type="LIVE", is_published=True)
        Enrollment.objects.create(user=self.student, course=self.course)
        self.ok = mock.MagicMock(status_code=201)
        self.ok.json.return_value = {"id": "interakt_acc"}

    def _switch(self, paused):
        self.client.force_authenticate(self.admin)
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(
                f"/api/users/admin-users/{self.student.id}/course-access/",
                {"course_id": self.course.id, "paused": paused, "reason": "fees pending"},
                format="json",
            )
        self.assertEqual(resp.status_code, 200)
        return resp

    def test_suspend_and_restore_each_send_one_whatsapp_and_notice(self):
        with mock.patch("requests.post", return_value=self.ok) as post:
            self._switch(True)
            self._switch(True)  # already suspended: nothing new
        self.assertEqual(post.call_count, 1)
        payload = post.call_args.kwargs["json"]
        self.assertEqual(payload["fullPhoneNumber"], "919800000021")
        self.assertEqual(payload["template"]["name"], "course_access_suspended_v1")
        self.assertEqual(payload["template"]["bodyValues"], ["Asha", "Bharatanatyam Basics"])
        self.assertNotIn("buttonValues", payload["template"])
        self.assertNotIn("fees pending", str(payload))  # the admin's reason stays private
        notice = Notification.objects.get(recipient=self.student, title__startswith="Course suspended")
        self.assertIn("Please contact your mentor", notice.body)

        with mock.patch("requests.post", return_value=self.ok) as post:
            self._switch(False)
        self.assertEqual(post.call_args.kwargs["json"]["template"]["name"], "course_access_resumed_v1")
        self.assertTrue(Notification.objects.filter(recipient=self.student, title__startswith="Course access restored").exists())

        # Suspended again later: told again.
        with mock.patch("requests.post", return_value=self.ok) as post:
            self._switch(True)
        self.assertEqual(post.call_count, 1)
        self.assertEqual(
            sorted(WhatsAppDeliveryLog.objects.values_list("event_type", flat=True)),
            ["ACCESS_RESUMED", "ACCESS_SUSPENDED", "ACCESS_SUSPENDED"],
        )
        self.assertTrue(all(l.status == "SENT" and l.live_class_id is None for l in WhatsAppDeliveryLog.objects.all()))

    def test_switched_off_student_gets_notice_but_no_whatsapp(self):
        self.student.whatsapp_opt_in = False
        self.student.save(update_fields=["whatsapp_opt_in"])
        with mock.patch("requests.post") as post:
            self._switch(True)
        post.assert_not_called()
        self.assertTrue(Notification.objects.filter(recipient=self.student, title__startswith="Course suspended").exists())

    def test_whatsapp_failure_never_blocks_the_admin_switch(self):
        with mock.patch("requests.post", return_value=mock.MagicMock(status_code=400)):
            resp = self._switch(True)
        self.assertTrue(resp.data["access_paused"])
        self.assertEqual(WhatsAppDeliveryLog.objects.get().status, "FAILED")
