"""Study materials inside course modules: who may upload/open, private links, course page listing."""
import os
import shutil
import tempfile
from unittest import mock

from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase

from courses.models import (
    Course,
    CourseAccessPause,
    CourseInstructor,
    Enrollment,
    LiveBatch,
    LiveBatchStudent,
    Module,
    ModuleMaterial,
    VideoLesson,
)
from courses.services.course_pause import PAUSED_CODE
from courses.services.materials import LINK_SECONDS, material_link
from users.models import User

# Synthetic accounts only (ids far from any real/protected account).
PDF_BYTES = b"%PDF-1.4\n% synthetic test file\n"


def _user(uid, username, **extra):
    defaults = {"is_student": True}
    defaults.update(extra)
    return User.objects.create_user(id=uid, username=username, password="x", **defaults)


def _pdf(name="Adavu notes.pdf", content=PDF_BYTES):
    return SimpleUploadedFile(name, content, content_type="application/pdf")


class ModuleMaterialTests(APITestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls._media = tempfile.mkdtemp(prefix="materials_test_")
        cls._override = override_settings(MEDIA_ROOT=cls._media)
        cls._override.enable()

    @classmethod
    def tearDownClass(cls):
        cls._override.disable()
        shutil.rmtree(cls._media, ignore_errors=True)
        super().tearDownClass()

    def setUp(self):
        self.admin = User.objects.create_superuser(id=6101, username="mat_admin", email="ma@example.test", password="x")
        self.teacher = _user(6102, "mat_teacher", is_teacher=True, is_student=False)  # CourseInstructor
        self.batch_teacher = _user(6103, "mat_batch_teacher", is_teacher=True, is_student=False)
        self.mentor = _user(6104, "mat_mentor", is_mentor=True, is_student=False)
        self.other_teacher = _user(6105, "mat_other_teacher", is_teacher=True, is_student=False)
        self.enrolled = _user(6106, "mat_enrolled")
        self.batch_only = _user(6107, "mat_batch_only")  # in a live batch, no enrolment row
        self.outsider = _user(6108, "mat_outsider")

        self.course = Course.objects.create(title="Live A", description="", price=0, course_type="LIVE", is_published=True)
        self.module = Module.objects.create(course=self.course, title="Module 1", order=1)
        VideoLesson.objects.create(module=self.module, title="L", order=1)
        CourseInstructor.objects.create(course=self.course, user=self.teacher, role="TEACHER")
        Enrollment.objects.create(user=self.enrolled, course=self.course)
        self.batch = LiveBatch.objects.create(course=self.course, instructor=self.batch_teacher, mentor=self.mentor, batch_type="GROUP")
        LiveBatchStudent.objects.create(batch=self.batch, student=self.batch_only)

        self.other_course = Course.objects.create(title="Other", description="", price=0, course_type="LIVE", is_published=True)
        self.other_module = Module.objects.create(course=self.other_course, title="O1", order=1)
        CourseInstructor.objects.create(course=self.other_course, user=self.other_teacher, role="TEACHER")

    # ---- helpers ----
    def _as(self, user):
        if user is None:
            self.client.force_authenticate(None)
        else:
            self.client.force_authenticate(user)
        return self.client

    def _upload(self, user, module=None, file=None, title=None):
        data = {"module": (module or self.module).id, "file": file or _pdf()}
        if title is not None:
            data["title"] = title
        return self._as(user).post("/api/courses/materials/", data, format="multipart")

    def _material(self, **kw):
        resp = self._upload(self.admin, **kw)
        self.assertEqual(resp.status_code, 201, resp.content)
        return ModuleMaterial.objects.get(pk=resp.json()["id"])

    def _course_modules(self, user):
        resp = self._as(user).get(f"/api/courses/{self.course.id}/")
        self.assertEqual(resp.status_code, 200, resp.content)
        return resp

    # ---- upload ----
    def test_admin_upload_keeps_name_size_and_kind(self):
        resp = self._upload(self.admin)
        self.assertEqual(resp.status_code, 201, resp.content)
        body = resp.json()
        self.assertEqual(body["title"], "Adavu notes")
        self.assertEqual(body["file_name"], "Adavu notes.pdf")
        self.assertEqual(body["file_size"], len(PDF_BYTES))
        self.assertEqual(body["kind"], "pdf")
        self.assertEqual(body["module"], self.module.id)
        self.assertNotIn("file", body)
        self.assertNotIn("url", body)
        m = ModuleMaterial.objects.get(pk=body["id"])
        self.assertTrue(m.file.name.startswith(f"course_materials/{self.course.id}/"))
        self.assertNotIn("Adavu", m.file.name)  # stored under a random name
        self.assertEqual(m.content_type, "application/pdf")
        self.assertEqual(m.uploaded_by, self.admin)

    def test_custom_title_and_order(self):
        first = self._upload(self.admin, title="  Week 1 sheet ").json()
        second = self._upload(self.admin, file=SimpleUploadedFile("pose.png", b"\x89PNG\r\n", content_type="image/png")).json()
        self.assertEqual(first["title"], "Week 1 sheet")
        self.assertEqual(second["kind"], "image")
        orders = list(ModuleMaterial.objects.order_by("order").values_list("id", flat=True))
        self.assertEqual(orders, [first["id"], second["id"]])

    def test_course_teachers_and_mentors_can_upload(self):
        for user in (self.teacher, self.batch_teacher, self.mentor):
            resp = self._upload(user)
            self.assertEqual(resp.status_code, 201, (user.username, resp.content))

    def test_others_cannot_upload(self):
        for user in (self.other_teacher, self.enrolled, self.batch_only, self.outsider):
            resp = self._upload(user)
            self.assertEqual(resp.status_code, 403, (user.username, resp.content))
        self.assertEqual(self._upload(None).status_code, 401)
        self.assertFalse(ModuleMaterial.objects.exists())

    def test_rejects_unsafe_type_and_large_file(self):
        exe = SimpleUploadedFile("setup.exe", b"MZ", content_type="application/octet-stream")
        resp = self._upload(self.admin, file=exe)
        self.assertEqual(resp.status_code, 400)
        self.assertIn("file", resp.json())
        html = SimpleUploadedFile("page.html", b"<script>", content_type="text/html")
        self.assertEqual(self._upload(self.admin, file=html).status_code, 400)
        with mock.patch("courses.validators.MAX_MATERIAL_FILE_SIZE_BYTES", 10):
            resp = self._upload(self.admin, file=_pdf(content=b"x" * 11))
        self.assertEqual(resp.status_code, 400)
        self.assertIn("too large", str(resp.json()["file"]))
        self.assertFalse(ModuleMaterial.objects.exists())

    def test_content_type_comes_from_extension_not_the_upload(self):
        sneaky = SimpleUploadedFile("notes.txt", b"hello", content_type="text/html")
        body = self._upload(self.admin, file=sneaky).json()
        self.assertEqual(ModuleMaterial.objects.get(pk=body["id"]).content_type, "text/plain; charset=utf-8")

    # ---- rename / delete ----
    def test_rename_and_delete_by_course_teacher(self):
        m = self._material()
        resp = self._as(self.teacher).patch(f"/api/courses/materials/{m.id}/", {"title": "Renamed"}, format="json")
        self.assertEqual(resp.status_code, 200, resp.content)
        self.assertEqual(resp.json()["title"], "Renamed")
        self.assertEqual(self._as(self.teacher).patch(f"/api/courses/materials/{m.id}/", {"title": "  "}, format="json").status_code, 400)

        path = m.file.path
        self.assertTrue(os.path.exists(path))
        with self.captureOnCommitCallbacks(execute=True):
            resp = self._as(self.teacher).delete(f"/api/courses/materials/{m.id}/")
        self.assertEqual(resp.status_code, 204)
        self.assertFalse(ModuleMaterial.objects.filter(pk=m.id).exists())
        self.assertFalse(os.path.exists(path))

    def test_students_and_other_teachers_cannot_change(self):
        m = self._material()
        for user in (self.other_teacher, self.enrolled, self.batch_only):
            self.assertEqual(self._as(user).patch(f"/api/courses/materials/{m.id}/", {"title": "x"}, format="json").status_code, 403)
            self.assertEqual(self._as(user).delete(f"/api/courses/materials/{m.id}/").status_code, 403)
        m.refresh_from_db()
        self.assertEqual(m.title, "Adavu notes")

    def test_deleting_module_removes_files(self):
        m = self._material()
        path = m.file.path
        with self.captureOnCommitCallbacks(execute=True):
            self.module.delete()
        self.assertFalse(ModuleMaterial.objects.exists())
        self.assertFalse(os.path.exists(path))

    # ---- open ----
    def test_open_for_people_with_course_access(self):
        m = self._material()
        for user in (self.admin, self.teacher, self.batch_teacher, self.mentor, self.enrolled, self.batch_only):
            resp = self._as(user).get(f"/api/courses/materials/{m.id}/open/")
            self.assertEqual(resp.status_code, 200, (user.username, resp.content))
            body = resp.json()
            self.assertEqual(body["expires_in"], LINK_SECONDS)
            self.assertEqual(body["file_name"], "Adavu notes.pdf")
            self.assertIn(m.file.name, body["url"])

    def test_open_refused_without_access(self):
        m = self._material()
        for user in (self.outsider, self.other_teacher):
            resp = self._as(user).get(f"/api/courses/materials/{m.id}/open/")
            self.assertEqual(resp.status_code, 403, user.username)
            self.assertNotIn("url", resp.json())
        self.assertEqual(self._as(None).get(f"/api/courses/materials/{m.id}/open/").status_code, 401)
        self.assertEqual(self._as(self.enrolled).get("/api/courses/materials/999999/open/").status_code, 404)

    def test_paused_students_cannot_open(self):
        m = self._material()
        for student in (self.enrolled, self.batch_only):
            CourseAccessPause.objects.create(student=student, course=self.course, paused_by=self.admin)
            resp = self._as(student).get(f"/api/courses/materials/{m.id}/open/")
            self.assertEqual(resp.status_code, 403, student.username)
            self.assertEqual(resp.json()["code"], PAUSED_CODE)

    def test_s3_link_is_signed_short_lived_and_named(self):
        m = self._material()
        storage = mock.Mock(bucket_name="private-bucket")
        storage.url.return_value = "https://signed.example/x"
        m.file.storage = storage
        self.assertEqual(material_link(m, download=True), "https://signed.example/x")
        name, = storage.url.call_args.args
        kwargs = storage.url.call_args.kwargs
        self.assertEqual(name, m.file.name)
        self.assertEqual(kwargs["expire"], LINK_SECONDS)
        self.assertEqual(kwargs["parameters"]["ResponseContentType"], "application/pdf")
        self.assertEqual(
            kwargs["parameters"]["ResponseContentDisposition"],
            "attachment; filename=\"Adavu notes.pdf\"; filename*=UTF-8''Adavu%20notes.pdf",
        )
        material_link(m, download=False)
        self.assertTrue(storage.url.call_args.kwargs["parameters"]["ResponseContentDisposition"].startswith("inline;"))

    # ---- course page ----
    def test_course_page_lists_materials_without_links(self):
        m = self._material()
        for user in (self.admin, self.teacher, self.batch_teacher, self.mentor, self.enrolled, self.batch_only):
            resp = self._course_modules(user)
            materials = resp.json()["modules"][0]["materials"]
            self.assertEqual([x["id"] for x in materials], [m.id], user.username)
            self.assertEqual(materials[0]["kind"], "pdf")
            self.assertNotIn(m.file.name, resp.content.decode())

    def test_course_page_hides_materials_without_access(self):
        self._material()
        CourseAccessPause.objects.create(student=self.batch_only, course=self.course, paused_by=self.admin)
        for user in (self.batch_only,):
            self.assertEqual(self._course_modules(user).json()["modules"][0]["materials"], [])
        # Public recorded course: visible to anyone, materials only to people with access.
        rec = Course.objects.create(title="Rec", description="", price=500, course_type="RECORDED", is_published=True)
        rec_module = Module.objects.create(course=rec, title="R1", order=1)
        VideoLesson.objects.create(module=rec_module, title="RL", order=1)
        self._material(module=rec_module)
        for user in (self.outsider, None):
            resp = self._as(user).get(f"/api/courses/{rec.id}/")
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.json()["modules"][0]["materials"], [])

    def test_course_page_query_count_does_not_grow_with_materials(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                self._course_modules(self.enrolled)
            return len(ctx.captured_queries)

        modules = [self.module] + [
            Module.objects.create(course=self.course, title=f"Module {i}", order=i) for i in range(2, 6)
        ]
        self._material()
        with_one = count()
        for module in modules:
            for _ in range(3):
                self._material(module=module)
        self.assertEqual(count(), with_one, "materials must be prefetched, not queried per module")

    def test_my_courses_lists_materials_without_extra_queries_per_module(self):
        def count():
            with CaptureQueriesContext(connection) as ctx:
                resp = self._as(self.enrolled).get("/api/courses/my_courses/")
            self.assertEqual(resp.status_code, 200)
            return len(ctx.captured_queries), resp.json()

        for i in range(2, 5):
            Module.objects.create(course=self.course, title=f"Module {i}", order=i)
        before, _ = count()
        for module in Module.objects.filter(course=self.course):
            self._material(module=module)
        after, body = count()
        self.assertLessEqual(after, before, "materials must not add queries per module")
        course = next(c for c in body if c["id"] == self.course.id)
        self.assertEqual(sum(len(m["materials"]) for m in course["modules"]), 4)
        self.assertNotIn("course_materials/", str(body))
