"""
Internal-testing account impersonation (users/views.py ImpersonateView /
StopImpersonationView). Verifies the gate (feature flag + superuser-only +
non-admin target), the token stamping, and the hand-back to the admin.
"""
from django.contrib.auth import get_user_model
from django.test import override_settings
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from users.models import AdminAuditLog

User = get_user_model()
ACCESS_COOKIE = "natya-auth"


def _impersonation_token(target, admin):
    refresh = RefreshToken.for_user(target)
    refresh["impersonator_id"] = admin.id
    return refresh.access_token


class ImpersonationGateTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="imp_admin", password="pw", is_superuser=True, is_staff=True, is_student=False)
        self.staff = User.objects.create_user(username="imp_staff", password="pw", is_staff=True, is_student=False)
        self.student = User.objects.create_user(username="imp_student", password="pw")
        self.url = reverse("impersonate")

    @override_settings(IMPERSONATION_ENABLED=False)
    def test_disabled_by_default_even_for_superuser(self):
        self.client.force_authenticate(user=self.admin)
        res = self.client.post(self.url, {"user_id": self.student.id}, format="json")
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
        self.assertNotIn(ACCESS_COOKIE, res.cookies)

    @override_settings(IMPERSONATION_ENABLED=True)
    def test_non_superuser_cannot_impersonate(self):
        for actor in (self.student, self.staff):
            self.client.force_authenticate(user=actor)
            res = self.client.post(self.url, {"user_id": self.student.id}, format="json")
            self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN, actor.username)

    @override_settings(IMPERSONATION_ENABLED=True)
    def test_cannot_target_staff_or_superuser(self):
        self.client.force_authenticate(user=self.admin)
        for target in (self.staff, self.admin):
            res = self.client.post(self.url, {"user_id": target.id}, format="json")
            # self.admin -> own account (400); self.staff -> non-admin only (403).
            self.assertIn(res.status_code, (status.HTTP_400_BAD_REQUEST, status.HTTP_403_FORBIDDEN))
            self.assertNotIn(ACCESS_COOKIE, res.cookies)

    @override_settings(IMPERSONATION_ENABLED=True)
    def test_missing_or_bad_user_id(self):
        self.client.force_authenticate(user=self.admin)
        self.assertEqual(self.client.post(self.url, {}, format="json").status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.client.post(self.url, {"user_id": "abc"}, format="json").status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.client.post(self.url, {"user_id": 999999}, format="json").status_code, status.HTTP_404_NOT_FOUND)


@override_settings(IMPERSONATION_ENABLED=True)
class ImpersonationFlowTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username="flow_admin", password="pw", is_superuser=True, is_staff=True, is_student=False)
        self.student = User.objects.create_user(username="flow_student", password="pw", first_name="Asha", last_name="Menon")

    def test_start_issues_target_session_stamped_with_admin(self):
        self.client.force_authenticate(user=self.admin)
        res = self.client.post(reverse("impersonate"), {"user_id": self.student.id}, format="json")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["user_id"], self.student.id)
        self.assertEqual(res.data["name"], "Asha Menon")

        token = AccessToken(res.cookies[ACCESS_COOKIE].value)
        self.assertEqual(token["impersonator_id"], self.admin.id)
        self.assertEqual(int(token["user_id"]), self.student.id)

        self.assertTrue(
            AdminAuditLog.objects.filter(action="IMPERSONATION_START", actor=self.admin, target_id=str(self.student.id)).exists()
        )

    def test_me_reports_impersonation_and_target_privileges_only(self):
        token = _impersonation_token(self.student, self.admin)
        self.client.force_authenticate(user=self.student, token=token)
        res = self.client.get(reverse("current-user"))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["id"], self.student.id)
        self.assertTrue(res.data["impersonated"])
        self.assertEqual(res.data["impersonator"]["id"], self.admin.id)
        self.assertFalse(res.data["is_superuser"])
        self.assertFalse(res.data["is_staff"])

    def test_me_for_a_real_student_is_not_impersonated(self):
        self.client.force_authenticate(user=self.student)
        res = self.client.get(reverse("current-user"))
        self.assertFalse(res.data["impersonated"])
        self.assertIsNone(res.data["impersonator"])
        self.assertFalse(res.data["impersonation_enabled"])

    def test_me_tells_only_superusers_the_feature_is_on(self):
        self.client.force_authenticate(user=self.admin)
        res = self.client.get(reverse("current-user"))
        self.assertTrue(res.data["impersonation_enabled"])

    def test_stop_restores_the_admin_session(self):
        token = _impersonation_token(self.student, self.admin)
        self.client.force_authenticate(user=self.student, token=token)
        res = self.client.post(reverse("impersonate-stop"), {}, format="json")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["user_id"], self.admin.id)

        restored = AccessToken(res.cookies[ACCESS_COOKIE].value)
        self.assertEqual(int(restored["user_id"]), self.admin.id)
        self.assertNotIn("impersonator_id", restored.payload)
        self.assertTrue(AdminAuditLog.objects.filter(action="IMPERSONATION_STOP", actor=self.admin).exists())

    def test_stop_without_impersonation_is_rejected(self):
        self.client.force_authenticate(user=self.student)
        res = self.client.post(reverse("impersonate-stop"), {}, format="json")
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)

    def test_cannot_nest_impersonation(self):
        token = _impersonation_token(self.student, self.admin)
        self.client.force_authenticate(user=self.student, token=token)
        res = self.client.post(reverse("impersonate"), {"user_id": self.student.id}, format="json")
        # The impersonated session isn't a superuser, so it's refused anyway.
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

    def test_stop_ends_session_when_admin_no_longer_superuser(self):
        token = _impersonation_token(self.student, self.admin)
        User.objects.filter(id=self.admin.id).update(is_superuser=False, is_staff=False)
        self.client.force_authenticate(user=self.student, token=token)
        res = self.client.post(reverse("impersonate-stop"), {}, format="json")
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(res.data["message"], "ended")
        self.assertEqual(res.cookies[ACCESS_COOKIE].value, "")
