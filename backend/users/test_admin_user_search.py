"""Admin student search finds people by phone however the number is typed, and by full name."""
from django.test import TestCase
from rest_framework.test import APIClient

from users.models import User


class AdminUserSearchTests(TestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(username="search_admin", password="x", email="a@example.com")
        self.client = APIClient()
        self.client.force_authenticate(self.admin)
        self.manju = User.objects.create_user(username="manju_s", password="x", first_name="Manju", last_name="Joseph",
                                              phone_number="+447774446124")
        self.anu = User.objects.create_user(username="anu_s", password="x", first_name="Anu", last_name="Varma",
                                            phone_number="+919778230233")

    def _ids(self, q):
        res = self.client.get("/api/users/admin-users/", {"role": "students", "search": q, "page_size": 50})
        self.assertEqual(res.status_code, 200)
        data = res.json()
        return {row["id"] for row in (data.get("results", data) if isinstance(data, dict) else data)}

    def test_phone_typed_many_ways(self):
        for q in ("9778230233", "97782 30233", "+91 97782-30233", "09778230233", "+919778230233", "30233"):
            with self.subTest(q=q):
                self.assertIn(self.anu.id, self._ids(q))
                self.assertNotIn(self.manju.id, self._ids(q))

    def test_international_number(self):
        self.assertIn(self.manju.id, self._ids("+44 7774 446124"))

    def test_full_name(self):
        self.assertEqual(self._ids("Manju Joseph"), {self.manju.id})

    def test_plain_word_search_still_works(self):
        self.assertEqual(self._ids("varma"), {self.anu.id})
