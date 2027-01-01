"""
Parent-number login: a student's saved parent_phone can log in to that student's
account with a normal OTP. One child -> straight in (works on older apps too);
siblings or a parent who also has an account of their own -> the app is asked to
choose (newer apps send can_choose_account, then account_id with the same OTP).
Onboarding saves the "parent contact" answer as parent_phone.
"""
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from users.models import OTPVerification

User = get_user_model()
PARENT = "+919847000111"


@override_settings(DEBUG=False)
class ParentLoginTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()

    def student(self, name, phone, parent=PARENT, **extra):
        first, _, last = name.partition(" ")
        return User.objects.create(username=phone, phone_number=phone, parent_phone=parent,
                                   first_name=first, last_name=last, is_onboarded=True,
                                   student_type=User.StudentType.REGULAR, **extra)

    def verify(self, identifier=PARENT, otp="123456", new_code=True, **extra):
        if new_code:
            OTPVerification.objects.create(identifier=identifier, otp=otp, purpose=OTPVerification.Purpose.LOGIN)
        return self.client.post("/api/users/verify-otp/", {"identifier": identifier, "otp": otp, **extra},
                                format="json")

    def test_one_child_logs_straight_in_without_creating_an_account(self):
        child = self.student("Anu K", "+919800000001")
        res = self.verify()
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["user_id"], child.id)
        self.assertEqual(res.data["account_name"], "Anu K")
        self.assertFalse(res.data["created"])
        self.assertFalse(User.objects.filter(phone_number=PARENT).exists())

    def test_number_typed_in_another_format_still_matches(self):
        child = self.student("Anu K", "+919800000001")
        OTPVerification.objects.create(identifier=PARENT, otp="123456", purpose=OTPVerification.Purpose.LOGIN)
        res = self.client.post("/api/users/verify-otp/", {"identifier": "98470 00111", "otp": "123456"},
                               format="json")  # normalized to +919847000111
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["user_id"], child.id)

    def test_siblings_are_offered_a_choice_then_the_same_code_opens_the_chosen_one(self):
        a = self.student("Anu K", "+919800000001")
        b = self.student("Binu K", "+919800000002")
        res = self.verify(can_choose_account=True)
        self.assertEqual(res.status_code, 200, res.content)
        self.assertTrue(res.data["choose_account"])
        self.assertNotIn("tokens", res.data)
        self.assertEqual([x["id"] for x in res.data["accounts"]], [a.id, b.id])
        self.assertEqual({x["kind"] for x in res.data["accounts"]}, {"student"})
        self.assertFalse(OTPVerification.objects.get(identifier=PARENT).is_verified)

        res = self.verify(new_code=False, account_id=b.id)
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.data["user_id"], b.id)
        self.assertIn("tokens", res.data)
        # The code is used up now.
        self.assertEqual(self.verify(new_code=False, account_id=a.id).status_code, 400)

    def test_own_account_is_listed_first_and_older_apps_keep_getting_it(self):
        own = self.student("Maya K", PARENT, parent=None)
        child = self.student("Anu K", "+919800000001")
        res = self.verify(can_choose_account=True)
        self.assertEqual([(x["id"], x["kind"]) for x in res.data["accounts"]], [(own.id, "own"), (child.id, "student")])
        res = self.verify()  # an app that cannot choose
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["user_id"], own.id)

    def test_older_app_with_siblings_and_no_own_account_is_told_to_update(self):
        self.student("Anu K", "+919800000001")
        self.student("Binu K", "+919800000002")
        res = self.verify()
        self.assertEqual(res.status_code, 409)
        self.assertIn("update", res.data["error"])
        self.assertFalse(OTPVerification.objects.get(identifier=PARENT).is_verified)

    def test_an_account_not_linked_to_the_number_is_refused(self):
        self.student("Anu K", "+919800000001")
        self.student("Binu K", "+919800000002")
        stranger = self.student("Other", "+919800000003", parent="+919800000999")
        res = self.verify(account_id=stranger.id)
        self.assertEqual(res.status_code, 400)
        self.assertNotIn("tokens", res.data)

    def test_wrong_code_never_lists_accounts(self):
        self.student("Anu K", "+919800000001")
        self.student("Binu K", "+919800000002")
        OTPVerification.objects.create(identifier=PARENT, otp="123456", purpose=OTPVerification.Purpose.LOGIN)
        res = self.client.post("/api/users/verify-otp/",
                               {"identifier": PARENT, "otp": "000000", "can_choose_account": True}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertNotIn("accounts", res.data)

    def test_staff_inactive_and_teacher_accounts_are_never_opened_by_a_parent_number(self):
        self.student("Staff", "+919800000004", is_staff=True)
        self.student("Teacher", "+919800000005", is_teacher=True)
        self.student("Mentor", "+919800000006", is_mentor=True)
        self.student("Gone", "+919800000007", is_active=False)
        self.student("Admin", "+919800000008", is_superuser=True)
        res = self.verify()
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data["created"])  # a new account for the number itself, as before
        self.assertEqual(User.objects.get(pk=res.data["user_id"]).phone_number, PARENT)

    def test_student_whose_parent_number_is_their_own_number_is_not_doubled(self):
        me = self.student("Solo", PARENT)
        res = self.verify(can_choose_account=True)
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["user_id"], me.id)
        self.assertNotIn("choose_account", res.data)

    def test_plain_login_without_parent_links_is_unchanged(self):
        me = self.student("Solo", "+919800000001", parent=None)
        res = self.verify(identifier="+919800000001", can_choose_account=True)
        self.assertEqual(res.data["user_id"], me.id)
        self.assertNotIn("choose_account", res.data)


class OnboardingParentNumberTests(TestCase):
    def setUp(self):
        self.user = User.objects.create(username="s1", phone_number="+919800000001")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def save(self, **data):
        return self.client.post("/api/users/save-profile/",
                                {"student_type": "REGULAR", "full_name": "Anu K", **data}, format="json")

    def test_parent_contact_is_saved_as_parent_phone(self):
        res = self.save(parent_contact="98470 00111")
        self.assertEqual(res.status_code, 200, res.content)
        self.user.refresh_from_db()
        self.assertEqual(self.user.parent_phone, PARENT)

    def test_invalid_parent_number_is_refused_with_a_clear_message(self):
        res = self.save(parent_contact="father")
        self.assertEqual(res.status_code, 400)
        self.assertIn("parent", res.data["error"])
        self.user.refresh_from_db()
        self.assertFalse(self.user.is_onboarded)

    def test_blank_parent_number_is_optional(self):
        res = self.save(parent_contact="  ")
        self.assertEqual(res.status_code, 200)
        self.user.refresh_from_db()
        self.assertIsNone(self.user.parent_phone)

    def test_state_district_pincode_are_not_forced_by_the_server(self):
        res = self.save()
        self.assertEqual(res.status_code, 200, res.content)
        self.user.refresh_from_db()
        self.assertTrue(self.user.is_profile_complete)
