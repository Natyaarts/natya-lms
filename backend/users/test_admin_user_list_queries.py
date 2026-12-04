"""
The admin user lists (Users page, and the teacher/mentor/student pickers of the
Manage Batch box) count each user's courses in a few bulk queries. Users with no
courses -- most mentors, new students -- used to fall back to four queries each.
"""
from django.contrib.auth import get_user_model
from django.db import connection
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase

from courses.models import Course, Enrollment

User = get_user_model()


class AdminUserListQueryTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(username="aul_admin", email="aul_admin@example.com", password="pw")
        self.client.force_authenticate(user=self.admin)
        self.course = Course.objects.create(title="AUL", course_type=Course.CourseType.LIVE, is_published=True, price=1)
        self.made = 0

    def _add_mentors(self, count, with_course=False):
        for _ in range(count):
            self.made += 1
            u = User.objects.create_user(username=f"aul_m{self.made}", password="pw", is_mentor=True)
            if with_course:
                Enrollment.objects.create(course=self.course, user=u)

    def _get(self):
        with CaptureQueriesContext(connection) as ctx:
            res = self.client.get("/api/users/admin-users/?role=mentors&page_size=100")
        self.assertEqual(res.status_code, 200)
        return res, len(ctx.captured_queries)

    def test_mentor_list_query_count_does_not_grow_with_mentors(self):
        self._add_mentors(3)
        _, few = self._get()
        self._add_mentors(12)
        res, many = self._get()
        self.assertEqual(few, many)
        self.assertEqual(len(res.data["results"]), 15)

    def test_course_counts_are_still_right(self):
        self._add_mentors(1, with_course=True)
        self._add_mentors(1)
        res, _ = self._get()
        counts = {row["username"]: row["courses_count"] for row in res.data["results"]}
        self.assertEqual(counts, {"aul_m1": 1, "aul_m2": 0})
