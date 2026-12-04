"""
Internal-testing app login codes (users/views.py IssueTestLoginCodeView).
Verifies the gate (feature flag + superuser-only + non-admin target) and that
an issued code actually signs the tester in through the normal verify-otp path
the mobile app uses -- without changing anything about real OTP login.
"""
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from users.models import AdminAuditLog, OTPVerification

User = get_user_model()
ACCESS_COOKIE = "natya-auth"


class TestLoginCodeGateTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_user(username="code_admin", password="pw", is_superuser=True, is_staff=True, is_student=False)
        self.staff = User.objects.create_user(username="code_staff", password="pw", is_staff=True, is_student=False)
        self.student = User.objects.create_user(username="code_student", password="pw", phone_number="+919876500011")
        self.url = reverse("testing-login-code")

    @override_settings(TEST_LOGIN_CODES_ENABLED=False)
    def test_disabled_by_default_even_for_superuser(self):
        self.client.force_authenticate(user=self.admin)
        res = self.client.post(self.url, {"user_id": self.student.id}, format="json")
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.assertFalse(OTPVerification.objects.exists())

    @override_settings(TEST_LOGIN_CODES_ENABLED=True)
    def test_non_superuser_cannot_issue(self):
        for actor in (self.student, self.staff):
            self.client.force_authenticate(user=actor)
            res = self.client.post(self.url, {"user_id": self.student.id}, format="json")
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN, actor.username)
        self.assertFalse(OTPVerification.objects.exists())

    @override_settings(TEST_LOGIN_CODES_ENABLED=True)
    def test_cannot_target_staff_superuser_or_self(self):
        self.client.force_authenticate(user=self.admin)
        # staff target -> non-admin only (403); own account -> 400.
        self.assertEqual(self.client.post(self.url, {"user_id": self.staff.id}, format="json").status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.post(self.url, {"user_id": self.admin.id}, format="json").status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(OTPVerification.objects.exists())

    @override_settings(TEST_LOGIN_CODES_ENABLED=True)
    def test_missing_bad_or_unknown_user_id(self):
        self.client.force_authenticate(user=self.admin)
        self.assertEqual(self.client.post(self.url, {}, format="json").status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.client.post(self.url, {"user_id": "abc"}, format="json").status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.client.post(self.url, {"user_id": 999999}, format="json").status_code, status.HTTP_404_NOT_FOUND)

    @override_settings(TEST_LOGIN_CODES_ENABLED=True)
    def test_account_without_phone_or_email_is_rejected(self):
        no_contact = User.objects.create_user(username="no_contact", password="pw")
        no_contact.phone_number = None
        no_contact.email = ""
        no_contact.save(update_fields=["phone_number", "email"])
        self.client.force_authenticate(user=self.admin)
        res = self.client.post(self.url, {"user_id": no_contact.id}, format="json")
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(OTPVerification.objects.exists())


@override_settings(TEST_LOGIN_CODES_ENABLED=True)
class TestLoginCodeFlowTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_user(username="flow_code_admin", password="pw", is_superuser=True, is_staff=True, is_student=False)
        self.student = User.objects.create_user(
            username="+919876500022", password="pw", phone_number="+919876500022",
            first_name="Asha", last_name="Menon",
        )
        self.url = reverse("testing-login-code")

    def test_issues_a_fresh_random_code_and_audits_without_the_code(self):
        self.client.force_authenticate(user=self.admin)
        res = self.client.post(self.url, {"user_id": self.student.id}, format="json")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["user_id"], self.student.id)
        self.assertEqual(res.data["name"], "Asha Menon")
        self.assertEqual(res.data["login_id"], "+919876500022")

        code = res.data["code"]
        self.assertEqual(len(code), 6)
        self.assertTrue(code.isdigit())
        # It is the real stored OTP, not something derived from the phone number.
        record = OTPVerification.objects.get(identifier="+919876500022", purpose=OTPVerification.Purpose.LOGIN)
        self.assertEqual(record.otp, code)
        self.assertNotIn(code, self.student.phone_number)

        log = AdminAuditLog.objects.get(action="TEST_LOGIN_CODE_ISSUED", actor=self.admin, target_id=str(self.student.id))
        self.assertNotIn(code, log.description)
        self.assertNotIn(code, str(log.metadata))

    def test_issued_code_logs_the_tester_in_through_the_normal_verify_path(self):
        self.client.force_authenticate(user=self.admin)
        issued = self.client.post(self.url, {"user_id": self.student.id}, format="json")
        code = issued.data["code"]

        # The app login screen: POST verify-otp with the user's number + code.
        self.client.force_authenticate(user=None)
        res = self.client.post(
            reverse("verify-otp"),
            {"identifier": "+919876500022", "otp": code},
            format="json",
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["user_id"], self.student.id)
        self.assertIn("access", res.data["tokens"])

    def test_me_tells_only_superusers_the_feature_is_on(self):
        self.client.force_authenticate(user=self.admin)
        self.assertTrue(self.client.get(reverse("current-user")).data["test_login_codes_enabled"])
        self.client.force_authenticate(user=self.student)
        self.assertFalse(self.client.get(reverse("current-user")).data["test_login_codes_enabled"])
