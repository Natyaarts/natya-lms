"""Django admin: every model page works, the super admin can delete anything, logs stay read-only."""
from django.contrib import admin
from django.contrib.admin.models import LogEntry, DELETION
from django.test import TestCase
from django.urls import reverse

from users.models import AdminAuditLog, User
from courses.models import Course, CourseAccessPause


class AdminFullAccessTests(TestCase):
    def setUp(self):
        self.su = User.objects.create_superuser(username="root_admin", password="x", email="r@example.com")
        self.staff = User.objects.create_user(username="plain_admin", password="x", is_staff=True)
        self.student = User.objects.create_user(username="stud_x", password="x")
        self.course = Course.objects.create(title="C1", description="", price=0)

    def test_every_admin_list_and_add_page_opens_for_superuser(self):
        self.client.force_login(self.su)
        broken = []
        for model, model_admin in admin.site._registry.items():
            info = (model._meta.app_label, model._meta.model_name)
            for name in ("changelist", "add"):
                if name == "add" and not model_admin.has_add_permission(type("R", (), {"user": self.su})()):
                    continue
                res = self.client.get(reverse(f"admin:{info[0]}_{info[1]}_{name}"))
                if res.status_code != 200:
                    broken.append((model._meta.label, name, res.status_code))
        self.assertEqual(broken, [])

    def test_previously_missing_model_is_now_in_admin(self):
        self.assertTrue(admin.site.is_registered(CourseAccessPause))

    def test_secret_stores_are_not_shown(self):
        from courses.models import ZoomWebhookVault, ZoomApproverSecrets
        self.assertFalse(admin.site.is_registered(ZoomWebhookVault))
        self.assertFalse(admin.site.is_registered(ZoomApproverSecrets))

    def test_superuser_can_delete_a_user_and_it_is_logged(self):
        self.client.force_login(self.su)
        url = reverse("admin:users_user_delete", args=[self.student.pk])
        res = self.client.post(url, {"post": "yes"})
        self.assertEqual(res.status_code, 302)
        self.assertFalse(User.objects.filter(pk=self.student.pk).exists())
        log = LogEntry.objects.get(action_flag=DELETION)
        self.assertEqual(log.user, self.su)
        self.assertEqual(log.object_id, str(self.student.pk))

    def test_locked_page_opens_for_superuser_only(self):
        from courses.models import Certificate
        ma = admin.site._registry[Certificate]
        su_req = type("R", (), {"user": self.su})()
        staff_req = type("R", (), {"user": self.staff})()
        self.assertTrue(ma.has_delete_permission(su_req))
        self.assertFalse(ma.has_delete_permission(staff_req))

    def test_logs_stay_read_only_even_for_superuser(self):
        req = type("R", (), {"user": self.su})()
        for model in (AdminAuditLog, LogEntry):
            ma = admin.site._registry[model]
            self.assertFalse(ma.has_delete_permission(req))
            self.assertFalse(ma.has_change_permission(req))
            self.assertFalse(ma.has_add_permission(req))
