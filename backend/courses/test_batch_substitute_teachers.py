"""Batch substitute teachers: admin adds extra teachers to a batch; they can see the
batch and its classes, schedule classes in it (as the class's substitute), host and
manage them. Batch editing and student assignment stay with admin/instructor/mentor."""
from datetime import timedelta

from django.utils import timezone
from rest_framework.test import APITestCase

from courses.models import Course, Enrollment, LiveBatch, LiveBatchStudent, LiveClass
from courses.services.attendance_identity import teaching_staff_user_ids
from users.models import User

# Synthetic accounts only (ids far from any real/protected account).


def _user(uid, username, **extra):
    defaults = {"is_student": False}
    defaults.update(extra)
    return User.objects.create_user(id=uid, username=username, password="x", **defaults)


class BatchSubstituteTeacherTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_superuser(id=5201, username="sub_admin", email="sa@example.test", password="x")
        self.primary = _user(5202, "sub_primary", is_teacher=True, first_name="Vrinda")
        self.sub = _user(5203, "sub_teacher", is_teacher=True, first_name="Anu")
        self.other_teacher = _user(5204, "sub_other", is_teacher=True)
        self.student = _user(5205, "sub_student", is_student=True)

        self.course = Course.objects.create(title="G 232 BNS", description="", price=0, course_type="LIVE", is_published=True)
        Enrollment.objects.create(user=self.student, course=self.course)
        self.batch = LiveBatch.objects.create(course=self.course, instructor=self.primary, batch_type="GROUP")
        LiveBatchStudent.objects.create(batch=self.batch, student=self.student)
        # The substitute's own batch elsewhere (they are its primary instructor).
        self.sub_course = Course.objects.create(title="Other", description="", price=0, course_type="LIVE", is_published=True)
        self.sub_batch = LiveBatch.objects.create(course=self.sub_course, instructor=self.sub, batch_type="GROUP")

        self.primary_class = LiveClass.objects.create(
            course=self.course, batch=self.batch, title="By primary",
            scheduled_start=timezone.now() + timedelta(days=2), duration_minutes=60,
            meeting_provider="OTHER", meeting_url="https://example.com/m/1", host_url="https://example.com/h/1",
        )

    # ---- helpers ----
    def _as(self, user):
        self.client.force_authenticate(user)
        return self.client

    def _set_substitutes(self, ids, user=None):
        return self._as(user or self.admin).patch(
            f"/api/courses/live-batches/{self.batch.id}/", {"substitute_teachers": ids}, format="json"
        )

    @staticmethod
    def _rows(resp):
        data = resp.json()
        return data.get("results", data) if isinstance(data, dict) else data

    def _schedule(self, user, start, batch=None, title="By substitute"):
        return self._as(user).post("/api/courses/live-classes/", {
            "title": title, "batch": (batch or self.batch).id, "scheduled_start": start.isoformat(),
            "duration_minutes": 60, "meeting_provider": "OTHER", "meeting_url": "https://example.com/m/2",
        }, format="json")

    # ---- admin manages the list ----
    def test_admin_adds_and_removes_substitutes(self):
        resp = self._set_substitutes([self.sub.id])
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["substitute_teachers"], [self.sub.id])
        self.assertEqual(resp.json()["substitute_teacher_details"][0]["name"], "Anu")
        self.assertEqual(list(self.batch.substitute_teachers.values_list("id", flat=True)), [self.sub.id])
        self.assertEqual(self._set_substitutes([]).status_code, 200)
        self.assertEqual(self.batch.substitute_teachers.count(), 0)

    def test_other_fields_unchanged_when_list_not_sent(self):
        self._set_substitutes([self.sub.id])
        resp = self._as(self.admin).patch(f"/api/courses/live-batches/{self.batch.id}/", {"max_participants": 30}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(self.batch.substitute_teachers.count(), 1)

    def test_primary_instructor_is_not_listed_as_substitute(self):
        resp = self._set_substitutes([self.primary.id, self.sub.id])
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["substitute_teachers"], [self.sub.id])

    def test_only_teachers_or_mentors_can_be_substitutes(self):
        resp = self._set_substitutes([self.student.id])
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(self.batch.substitute_teachers.count(), 0)

    def test_only_admin_changes_the_list(self):
        resp = self._set_substitutes([self.sub.id], user=self.primary)
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(self.batch.substitute_teachers.count(), 0)

    def test_student_count_not_inflated(self):
        self._set_substitutes([self.sub.id, self.other_teacher.id])
        rows = {r["id"]: r for r in self._rows(self._as(self.sub).get("/api/courses/live-batches/"))}
        self.assertEqual(rows[self.batch.id]["student_count"], 1)

    # ---- what a substitute can do ----
    def test_substitute_sees_batch_students_classes_and_course(self):
        self.assertNotIn(self.batch.id, [r["id"] for r in self._rows(self._as(self.sub).get("/api/courses/live-batches/"))])
        self._set_substitutes([self.sub.id])
        c = self._as(self.sub)
        self.assertIn(self.batch.id, [r["id"] for r in self._rows(c.get("/api/courses/live-batches/"))])
        self.assertEqual(c.get(f"/api/courses/live-batches/{self.batch.id}/").status_code, 200)
        students = self._rows(c.get(f"/api/courses/live-batches/{self.batch.id}/students/"))
        self.assertEqual([s["student"] for s in students], [self.student.id])
        self.assertEqual(students[0]["student_username"], "sub_student")
        self.assertIsNotNone(students[0]["student_name"])
        classes = {r["id"]: r for r in self._rows(c.get("/api/courses/live-classes/"))}
        self.assertIn(self.primary_class.id, classes)
        self.assertEqual(classes[self.primary_class.id]["meeting_url"], "https://example.com/m/1")
        courses = [r["id"] for r in self._rows(c.get("/api/courses/?assigned_only=true"))]
        self.assertIn(self.course.id, courses)

    def test_substitute_schedules_a_class_and_teaches_it(self):
        self._set_substitutes([self.sub.id])
        resp = self._schedule(self.sub, timezone.now() + timedelta(days=3))
        self.assertEqual(resp.status_code, 201, resp.content)
        lc = LiveClass.objects.get(pk=resp.json()["id"])
        self.assertEqual(lc.instructor_id, self.primary.id)
        self.assertEqual(lc.substitute_instructor_id, self.sub.id)
        self.assertTrue(lc.is_substitute_instructor)
        self.assertEqual(lc.effective_instructor_id, self.sub.id)

    def test_primary_scheduling_is_unchanged(self):
        self._set_substitutes([self.sub.id])
        resp = self._schedule(self.primary, timezone.now() + timedelta(days=3), title="Primary")
        self.assertEqual(resp.status_code, 201, resp.content)
        lc = LiveClass.objects.get(pk=resp.json()["id"])
        self.assertEqual(lc.instructor_id, self.primary.id)
        self.assertIsNone(lc.substitute_instructor_id)

    def test_teacher_not_on_the_batch_cannot_schedule(self):
        self._set_substitutes([self.sub.id])
        resp = self._schedule(self.other_teacher, timezone.now() + timedelta(days=3))
        self.assertEqual(resp.status_code, 400)

    def test_removed_substitute_loses_access(self):
        self._set_substitutes([self.sub.id])
        self._set_substitutes([])
        c = self._as(self.sub)
        self.assertNotIn(self.batch.id, [r["id"] for r in self._rows(c.get("/api/courses/live-batches/"))])
        self.assertNotIn(self.primary_class.id, [r["id"] for r in self._rows(c.get("/api/courses/live-classes/"))])
        self.assertEqual(self._schedule(self.sub, timezone.now() + timedelta(days=3)).status_code, 400)

    def test_substitute_conflicts_use_their_own_timetable(self):
        self._set_substitutes([self.sub.id])
        start = timezone.now() + timedelta(days=4)
        # The primary teaching elsewhere at that time does not block the substitute...
        other_batch = LiveBatch.objects.create(course=self.sub_course, instructor=self.primary, batch_type="GROUP")
        self.assertEqual(self._schedule(self.primary, start, batch=other_batch, title="Primary elsewhere").status_code, 201)
        self.assertEqual(self._schedule(self.sub, start).status_code, 201)
        # ...but the substitute's own class at the same time does.
        later = start + timedelta(days=1)
        self.assertEqual(self._schedule(self.sub, later, batch=self.sub_batch, title="Own class").status_code, 201)
        resp = self._schedule(self.sub, later + timedelta(minutes=30), title="Clash")
        self.assertEqual(resp.status_code, 400)
        self.assertIn("This teacher already has another live class", str(resp.json()))

    def test_substitute_edits_and_hosts_batch_classes(self):
        self._set_substitutes([self.sub.id])
        c = self._as(self.sub)
        resp = c.patch(f"/api/courses/live-classes/{self.primary_class.id}/", {"title": "Renamed"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        join = c.post(f"/api/courses/live-classes/{self.primary_class.id}/join/")
        self.assertEqual(join.status_code, 200, join.content)
        self.assertEqual(join.json()["status"], "host_or_staff")
        self.assertEqual(join.json()["meeting_url"], "https://example.com/h/1")

    def test_substitute_is_teaching_staff_for_attendance(self):
        self._set_substitutes([self.sub.id])
        lc = LiveClass.objects.get(pk=self.primary_class.pk)
        self.assertIn(self.sub.id, teaching_staff_user_ids(lc))

    def test_unrelated_teacher_still_has_no_access(self):
        c = self._as(self.other_teacher)
        self.assertNotIn(self.batch.id, [r["id"] for r in self._rows(c.get("/api/courses/live-batches/"))])
        self.assertEqual(c.get(f"/api/courses/live-classes/{self.primary_class.id}/").status_code, 404)

    def test_report_visibility_for_mentor_and_substitute(self):
        from courses.models import LiveClassReport

        mentor = _user(5206, "sub_mentor", is_mentor=True)
        self.batch.mentor = mentor
        self.batch.save(update_fields=["mentor"])
        LiveClassReport.objects.create(live_class=self.primary_class, teacher=self.primary, topics_covered="Adavu")
        url = f"/api/courses/live-classes/{self.primary_class.id}/"
        # The batch mentor keeps seeing the unpublished report.
        self.assertIsNotNone(self._as(mentor).get(url).json()["report"])
        # A substitute of the batch sees it too; a removed one cannot open the class.
        self._set_substitutes([self.sub.id])
        self.assertIsNotNone(self._as(self.sub).get(url).json()["report"])
