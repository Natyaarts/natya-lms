"""Exams: teachers set them for their own classes, students write them, marks and results.
Synthetic accounts only."""
import io
import json
from dataclasses import replace
from datetime import timedelta
from decimal import Decimal
from unittest.mock import Mock, patch

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import RequestFactory, SimpleTestCase, override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from PIL import Image
from rest_framework.test import APITestCase

from courses.models import Course, CourseAccessPause, LiveBatch, LiveBatchStudent
from exams.marking import GRACE
from exams.models import Exam, ExamAnswer, ExamAnswerFile, ExamAttempt, ExamQuestion
from exams.payloads import media_url
from exams.tasks import notify_exam_students
from exams.validators import ANSWER_RULES
from notifications.models import Notification
from users.models import User

MANAGE = "/api/exams/manage/"
MINE = "/api/exams/"


def _user(username, **extra):
    defaults = {"is_student": False}
    defaults.update(extra)
    return User.objects.create_user(username=username, password="x", **defaults)


def _png():
    buffer = io.BytesIO()
    Image.new("RGB", (4, 4)).save(buffer, "PNG")
    return buffer.getvalue()


@override_settings(
    PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"],
    CELERY_TASK_ALWAYS_EAGER=True,
    STORAGES={
        "default": {"BACKEND": "django.core.files.storage.InMemoryStorage"},
        "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"},
    },
)
class ExamTestCase(APITestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        # Runs the notification task inline, whatever queue this machine has.
        runner = patch("exams.tasks.notify_exam_students.delay", side_effect=lambda *a: notify_exam_students(*a))
        self.notify = runner.start()
        self.addCleanup(runner.stop)
        self.admin = User.objects.create_superuser(username="ex_admin", email="ex@example.test", password="x")
        self.teacher = _user("ex_teacher", is_teacher=True, first_name="Athira")
        self.sub = _user("ex_sub", is_teacher=True, first_name="Anu")
        self.other = _user("ex_other", is_teacher=True)
        self.s1 = _user("+910000000001", is_student=True, first_name="Asha")
        self.s2 = _user("+910000000002", is_student=True, first_name="Banu")
        self.s3 = _user("+910000000003", is_student=True, first_name="Chitra")
        self.outsider = _user("ex_outsider", is_student=True)
        self.batch = self._batch("G 183 CMS", self.teacher, [self.s1, self.s2])
        self.batch.substitute_teachers.add(self.sub)
        self.batch2 = self._batch("DIPLOMA CM 10", self.teacher, [self.s3])
        self.other_batch = self._batch("Other", self.other, [self.outsider])
        self.now = timezone.now()
        # Adding students above sends "enrolled" notifications; these tests only count exam ones.
        Notification.objects.all().delete()

    def _batch(self, title, teacher, students, batch_type="GROUP", course=None):
        course = course or Course.objects.create(
            title=title, description="", price=0, course_type="LIVE", is_published=True
        )
        batch = LiveBatch.objects.create(course=course, instructor=teacher, batch_type=batch_type)
        for s in students:
            LiveBatchStudent.objects.create(batch=batch, student=s)
        return batch

    # --- calls ---
    def _as(self, user):
        self.client.force_authenticate(user)
        return self.client

    def _post(self, user, path, data=None, code=None, fmt="json"):
        with self.captureOnCommitCallbacks(execute=True):
            res = self._as(user).post(path, data if data is not None else {}, format=fmt)
        if code:
            self.assertEqual(res.status_code, code, res.content)
        return res

    def _get(self, user, path, code=200):
        res = self._as(user).get(path)
        self.assertEqual(res.status_code, code, res.content)
        return res.json()

    def _patch(self, user, path, data, code=200):
        with self.captureOnCommitCallbacks(execute=True):
            res = self._as(user).patch(path, data, format="json")
        self.assertEqual(res.status_code, code, res.content)
        return res.json()

    # --- building exams ---
    def _create(self, user=None, kind="MCQ", batches=None, code=201, **extra):
        data = {
            "title": "Unit test 1", "kind": kind,
            "batch_ids": [b.id for b in (batches or [self.batch])],
            "starts_at": (self.now - timedelta(minutes=5)).isoformat(),
            "ends_at": (self.now + timedelta(hours=1)).isoformat(),
            **extra,
        }
        return self._post(user or self.teacher, MANAGE, data, code).json()

    def _choice(self, text="Who wrote Natya Shastra?", right=(0,), kind="SINGLE", marks="2", n=3):
        return {
            "type": kind, "text": text, "marks": marks, "explanation": "Because.",
            "options": [{"text": f"Option {i}", "correct": i in right} for i in range(n)],
        }

    def _add(self, exam_id, *questions, user=None, code=201):
        return self._post(user or self.teacher, f"{MANAGE}{exam_id}/questions/", {"questions": list(questions)}, code)

    def _publish(self, exam_id, user=None, code=200):
        return self._post(user or self.teacher, f"{MANAGE}{exam_id}/publish/", code=code)

    def _ready(self, kind="MCQ", questions=None, **extra):
        """A published exam that is open now."""
        exam = self._create(kind=kind, **extra)
        self._add(exam["id"], *(questions or [self._choice(), self._choice("Q2", right=(0, 1), kind="MULTIPLE")]))
        self._publish(exam["id"])
        return Exam.objects.get(pk=exam["id"])

    def _written(self):
        return [
            {"type": "SHORT", "text": "Define tala.", "marks": "3"},
            {"type": "LONG", "text": "Explain abhinaya.", "marks": "5"},
            {"type": "FILE", "text": "Upload your notation.", "marks": "2"},
        ]

    # --- taking exams ---
    def _start(self, student, exam, code=201):
        return self._post(student, f"{MINE}{exam.id}/start/", code=code).json()

    def _save(self, student, attempt_id, question_id, code=200, **answer):
        res = self._as(student).put(
            f"{MINE}attempts/{attempt_id}/answers/{question_id}/", answer, format="json"
        )
        self.assertEqual(res.status_code, code, res.content)
        return res.json()

    def _submit(self, student, attempt_id):
        return self._post(student, f"{MINE}attempts/{attempt_id}/submit/", code=200).json()

    def _right(self, exam, number=0):
        return sorted(list(exam.questions.all())[number].correct_ids)

    def _end(self, exam):
        Exam.objects.filter(pk=exam.pk).update(ends_at=timezone.now() - timedelta(minutes=1))

    def _rows(self, exam, user=None):
        return {r["name"]: r for r in self._get(user or self.teacher, f"{MANAGE}{exam.id}/students/")}

    def _mine(self, student):
        return {e["id"]: e for e in self._get(student, MINE)}

    def _pause(self, student, course=None):
        CourseAccessPause.objects.create(student=student, course=course or self.batch.course, paused_by=self.admin)


class TeacherExamTests(ExamTestCase):
    def test_a_teacher_sets_an_exam_only_for_their_own_classes(self):
        exam = self._create()
        self.assertEqual(exam["classes"], [{"id": self.batch.id, "label": "G 183 CMS"}])
        self.assertEqual((exam["status"], exam["phase"], exam["student_count"]), ("DRAFT", "DRAFT", 2))
        self._create(batches=[self.other_batch], code=400)
        self._create(batches=[self.batch, self.other_batch], code=400)
        self._create(user=self.admin, batches=[self.batch, self.other_batch])

    def test_only_teachers_and_admins_reach_the_teacher_side(self):
        exam = self._create()
        for user in (self.s1, self.outsider, _user("ex_mentor", is_mentor=True)):
            self._get(user, MANAGE, 403)
            self._get(user, f"{MANAGE}{exam['id']}/", 403)
        self._get(self.other, f"{MANAGE}{exam['id']}/", 404)
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(MANAGE).status_code, (401, 403))

    def test_class_list(self):
        extra = self._batch(None, self.teacher, [self.s1], course=self.batch.course)
        one = self._batch("Solo", self.teacher, [self.s3], batch_type="ONE_TO_ONE")
        rows = self._get(self.teacher, f"{MANAGE}classes/")
        self.assertEqual([r["label"] for r in rows], ["DIPLOMA CM 10", "G 183 CMS", "Solo - Chitra"])
        self.assertEqual([r["student_count"] for r in rows], [1, 2, 1])
        self.assertNotIn(extra.id, [r["id"] for r in rows])
        self.assertIn(one.id, [r["id"] for r in rows])
        self.assertEqual([r["label"] for r in self._get(self.sub, f"{MANAGE}classes/")], ["G 183 CMS"])
        self.assertEqual(len(self._get(self.admin, f"{MANAGE}classes/")), 4)
        self._pause(self.s1)
        self.assertEqual(self._get(self.sub, f"{MANAGE}classes/")[0]["student_count"], 1)

    def test_an_extra_class_already_used_by_the_exam_stays_in_its_list(self):
        extra = self._batch(None, self.teacher, [self.s1], course=self.batch.course)
        exam = self._create(batches=[extra])
        rows = self._get(self.teacher, f"{MANAGE}classes/?exam={exam['id']}")
        self.assertIn(extra.id, [r["id"] for r in rows])

    def test_a_substitute_teacher_manages_the_exam_too(self):
        exam = self._create()
        self._add(exam["id"], self._choice(), user=self.sub)
        self._publish(exam["id"], user=self.sub)
        self.assertTrue(self._get(self.sub, f"{MANAGE}{exam['id']}/")["can_manage"])

    def test_a_teacher_of_one_of_two_classes_only_sees_their_own_students(self):
        exam = self._create(user=self.admin, batches=[self.batch, self.batch2])
        self._add(exam["id"], self._choice(), user=self.admin)
        self._publish(exam["id"], user=self.admin)
        exam = Exam.objects.get(pk=exam["id"])
        mine = self._start(self.s1, exam)
        theirs = self._start(self.s3, exam)
        detail = self._get(self.sub, f"{MANAGE}{exam.id}/")
        self.assertFalse(detail["can_manage"])
        self.assertEqual((detail["student_count"], detail["started_count"]), (2, 1))
        self.assertEqual(set(self._rows(exam, self.sub)), {"Asha", "Banu"})
        self.assertEqual(set(self._rows(exam)), {"Asha", "Banu", "Chitra"})
        self._get(self.sub, f"{MANAGE}papers/{mine['id']}/")
        self._get(self.sub, f"{MANAGE}papers/{theirs['id']}/", 404)
        self._get(self.other, f"{MANAGE}papers/{mine['id']}/", 404)
        self._patch(self.sub, f"{MANAGE}{exam.id}/", {"title": "x"}, 403)
        self._post(self.sub, f"{MANAGE}{exam.id}/publish-results/", code=403)

    def test_publishing_needs_times_and_questions(self):
        exam = self._create(starts_at=None, ends_at=None)
        url = f"{MANAGE}{exam['id']}/publish/"
        self.assertIn("starts", self._post(self.teacher, url, code=400).json()["detail"])
        self._patch(self.teacher, f"{MANAGE}{exam['id']}/", {"starts_at": self.now.isoformat()})
        self.assertIn("ends", self._post(self.teacher, url, code=400).json()["detail"])
        self._patch(self.teacher, f"{MANAGE}{exam['id']}/", {"ends_at": (self.now - timedelta(days=1)).isoformat()}, 400)
        self._patch(self.teacher, f"{MANAGE}{exam['id']}/", {"ends_at": (self.now + timedelta(days=1)).isoformat()})
        self.assertIn("question", self._post(self.teacher, url, code=400).json()["detail"])
        self._add(exam["id"], self._choice())
        self._publish(exam["id"])
        # A published exam must stay complete.
        self._patch(self.teacher, f"{MANAGE}{exam['id']}/", {"ends_at": None}, 400)
        qid = self._get(self.teacher, f"{MANAGE}{exam['id']}/")["questions"][0]["id"]
        res = self._as(self.teacher).delete(f"{MANAGE}{exam['id']}/questions/{qid}/")
        self.assertEqual(res.status_code, 400)

    def test_publishing_an_exam_that_is_already_over_is_refused(self):
        exam = self._create(
            starts_at=(self.now - timedelta(hours=3)).isoformat(), ends_at=(self.now - timedelta(hours=1)).isoformat()
        )
        self._add(exam["id"], self._choice())
        self._publish(exam["id"], code=400)

    def test_question_checks(self):
        mcq = self._create()
        bad = [
            {**self._choice(), "text": "  "},
            {**self._choice(), "options": [{"text": "only one", "correct": True}]},
            self._choice(right=()),
            self._choice(right=(0, 1)),
            self._choice(right=(), kind="MULTIPLE"),
            {**self._choice(), "marks": "0"},
            {**self._choice(), "marks": "1001"},
            {"type": "LONG", "text": "Explain", "marks": "5"},
        ]
        for question in bad:
            self._add(mcq["id"], question, code=400)
        res = self._add(mcq["id"], self._choice(), self._choice(right=(0, 1)), code=400)
        self.assertIn("Question 2", res.json()["detail"])
        self.assertEqual(ExamQuestion.objects.count(), 0)
        self._add(self._create(kind="WRITTEN")["id"], *self._written())
        practical = self._create(kind="PRACTICAL", practical_marks="50")
        self._add(practical["id"], self._choice(), code=400)

    def test_edit_reorder_and_remove_questions(self):
        exam = self._create()
        self._add(exam["id"], self._choice("A"), self._choice("B"), self._choice("C"))
        base = f"{MANAGE}{exam['id']}/questions/"
        a, b, c = [q["id"] for q in self._get(self.teacher, f"{MANAGE}{exam['id']}/")["questions"]]
        self._post(self.teacher, f"{base}order/", {"ids": [c, a, b]}, 200)
        self._post(self.teacher, f"{base}order/", {"ids": [c, a]}, 400)
        self._post(self.teacher, f"{base}order/", {"ids": "abc"}, 400)
        data = self._patch(self.teacher, f"{base}{a}/", {**self._choice("A2", right=(1,)), "marks": "4"})
        self.assertEqual([q["text"] for q in data["questions"]], ["C", "A2", "B"])
        self.assertEqual(Decimal(data["total_marks"]), Decimal("8"))
        self.assertEqual(self._as(self.teacher).delete(f"{base}{b}/").json()["question_count"], 2)
        other = self._create()
        self.assertEqual(self._as(self.teacher).delete(f"{MANAGE}{other['id']}/questions/{a}/").status_code, 404)

    def test_question_picture(self):
        exam = self._create()
        self._add(exam["id"], self._choice())
        qid = ExamQuestion.objects.get().id
        url = f"{MANAGE}{exam['id']}/questions/{qid}/image/"
        good = SimpleUploadedFile("mudra.png", _png(), content_type="image/png")
        data = self._post(self.teacher, url, {"image": good}, 200, fmt="multipart").json()
        self.assertTrue(data["questions"][0]["image_url"].startswith("http"))
        for name, content in (("x.pdf", b"%PDF-1.4"), ("x.png", b"not a picture"), ("x.exe", b"MZ")):
            self._post(self.teacher, url, {"image": SimpleUploadedFile(name, content)}, 400, fmt="multipart")
        self.assertIsNone(self._as(self.teacher).delete(url).json()["questions"][0]["image_url"])

    def test_copy_delete_and_unpublish(self):
        exam = self._ready()
        copy = self._post(self.teacher, f"{MANAGE}{exam.id}/copy/", code=200).json()
        self.assertNotEqual(copy["id"], exam.id)
        self.assertEqual(
            (copy["title"], copy["status"], copy["starts_at"], copy["question_count"], len(copy["classes"])),
            ("Unit test 1 (copy)", "DRAFT", None, 2, 1),
        )
        self.assertEqual(exam.questions.count(), 2)
        self.assertEqual(self._as(self.teacher).delete(f"{MANAGE}{copy['id']}/").status_code, 204)
        self._post(self.teacher, f"{MANAGE}{exam.id}/unpublish/", code=200)
        self.assertEqual(self._mine(self.s1), {})
        self._publish(exam.id)
        self._start(self.s1, exam)
        self._post(self.teacher, f"{MANAGE}{exam.id}/unpublish/", code=400)
        self.assertEqual(self._as(self.teacher).delete(f"{MANAGE}{exam.id}/").status_code, 400)
        self._post(self.teacher, f"{MANAGE}{exam.id}/explode/", code=404)

    def test_list_filters_and_search(self):
        draft = self._create(title="Draft one")["id"]
        open_now = self._ready(title="Open one").id
        later = self._ready(
            title="Later one", starts_at=(self.now + timedelta(days=1)).isoformat(),
            ends_at=(self.now + timedelta(days=2)).isoformat(),
        ).id
        ended = self._ready(title="Ended one")
        self._end(ended)

        def ids(query, user=None):
            return {e["id"] for e in self._get(user or self.teacher, f"{MANAGE}?{query}")["results"]}

        self.assertEqual(ids(""), {draft, open_now, later, ended.id})
        self.assertEqual(ids("phase=draft"), {draft})
        self.assertEqual(ids("phase=open"), {open_now})
        self.assertEqual(ids("phase=upcoming"), {later})
        self.assertEqual(ids("phase=ended"), {ended.id})
        self.assertEqual(ids("search=later"), {later})
        self.assertEqual(ids("search=183"), {draft, open_now, later, ended.id})
        self.assertEqual(ids("", self.other), set())
        self.assertEqual(ids("", self.admin), {draft, open_now, later, ended.id})

    def test_lists_do_not_slow_down_with_more_exams(self):
        def count(user, path):
            with CaptureQueriesContext(connection) as ctx:
                self._get(user, path)
            return len(ctx)

        self._start(self.s1, self._ready())
        before = (count(self.teacher, MANAGE), count(self.s1, MINE))
        for _ in range(6):
            self._start(self.s1, self._ready(batches=[self.batch, self.batch2]))
        self.assertLessEqual(count(self.teacher, MANAGE), before[0])
        self.assertLessEqual(count(self.s1, MINE), before[1])


class StudentExamTests(ExamTestCase):
    def test_only_students_of_the_class_see_the_exam_once_published(self):
        exam = self._create()
        self._add(exam["id"], self._choice())
        self.assertEqual(self._mine(self.s1), {})
        self._get(self.s1, f"{MINE}{exam['id']}/", 404)
        self._publish(exam["id"])
        seen = self._mine(self.s1)[exam["id"]]
        self.assertEqual((seen["phase"], seen["my_state"], seen["can_start"], seen["classes"]),
                         ("OPEN", "NOT_STARTED", True, ["G 183 CMS"]))
        for stranger in (self.s3, self.outsider):
            self.assertEqual(self._mine(stranger), {})
            self._get(stranger, f"{MINE}{exam['id']}/", 404)
            self._post(stranger, f"{MINE}{exam['id']}/start/", code=404)

    def test_right_answers_never_reach_a_student_early(self):
        exam = self._ready()
        paper = self._start(self.s1, exam)
        self._save(self.s1, paper["id"], paper["questions"][0]["id"], selected=[1])
        handed_in = self._submit(self.s1, paper["id"])
        for payload in (
            paper, handed_in, self._get(self.s1, MINE), self._get(self.s1, f"{MINE}{exam.id}/"),
            self._get(self.s1, f"{MINE}attempts/{paper['id']}/"),
        ):
            text = json.dumps(payload)
            self.assertNotIn('"correct"', text)
            self.assertNotIn("Because.", text)
        self.assertIsNone(handed_in["result"])
        self.assertEqual(handed_in["questions"], [])

    def test_starting(self):
        later = self._ready(
            starts_at=(self.now + timedelta(hours=1)).isoformat(), ends_at=(self.now + timedelta(hours=2)).isoformat()
        )
        self.assertIn("not started", self._start(self.s1, later, 400)["detail"])
        over = self._ready()
        self._end(over)
        self.assertIn("over", self._start(self.s1, over, 400)["detail"])
        self.assertEqual(self._mine(self.s1)[over.id]["my_state"], "MISSED")
        exam = self._ready()
        first = self._start(self.s1, exam)
        again = self._start(self.s1, exam, 200)
        self.assertEqual(first["id"], again["id"])
        self.assertEqual(self._mine(self.s1)[exam.id]["active_attempt_id"], first["id"])
        self._submit(self.s1, first["id"])
        self.assertIn("already", self._start(self.s1, exam, 400)["detail"])
        self.assertFalse(self._mine(self.s1)[exam.id]["can_start"])

    def test_pressing_start_twice_at_the_same_moment_opens_one_paper(self):
        exam = self._ready()
        first = self._start(self.s1, exam)
        with patch("exams.views_student.StudentView.my_attempts", return_value={}):
            second = self._start(self.s1, exam)
        self.assertEqual(first["id"], second["id"])
        self.assertEqual(ExamAttempt.objects.count(), 1)

    def test_saving_answers(self):
        exam = self._ready(kind="WRITTEN", questions=[self._choice(), *self._written()])
        paper = self._start(self.s1, exam)
        single, short, long_, file = [q["id"] for q in paper["questions"]]
        self._save(self.s1, paper["id"], single, selected=[1])
        self._save(self.s1, paper["id"], single, selected=[2])
        self._save(self.s1, paper["id"], short, text="A cycle of beats")
        self._save(self.s1, paper["id"], single, 400, selected=[1, 2])
        self._save(self.s1, paper["id"], single, 400, selected=[99])
        self._save(self.s1, paper["id"], single, 400, selected="1")
        self._save(self.s1, paper["id"], single, 400, selected=[True])
        self._save(self.s1, paper["id"], short, 400, text="x" * 20001)
        self._save(self.s1, paper["id"], file, 400, text="typed")
        self._save(self.s2, paper["id"], single, 404, selected=[1])
        other = self._ready()
        self._save(self.s1, paper["id"], other.questions.first().id, 404, selected=[1])
        # Opened again (another device): everything saved is there.
        saved = {q["id"]: q for q in self._get(self.s1, f"{MINE}attempts/{paper['id']}/")["questions"]}
        self.assertEqual(saved[single]["answer"]["selected"], [2])
        self.assertEqual(saved[short]["answer"]["text"], "A cycle of beats")
        self.assertEqual((saved[long_]["text"], saved[long_]["answer"]["text"]), ("Explain abhinaya.", ""))
        self._submit(self.s1, paper["id"])
        self.assertEqual(self._save(self.s1, paper["id"], single, 400, selected=[1])["code"], "handed_in")

    def test_time_over_hands_in_what_was_saved(self):
        exam = self._ready(duration_minutes=30)
        paper = self._start(self.s1, exam)
        question = exam.questions.first()
        self._save(self.s1, paper["id"], question.id, selected=self._right(exam))
        attempt = ExamAttempt.objects.get(pk=paper["id"])
        started = timezone.now() - timedelta(minutes=30) - GRACE - timedelta(seconds=1)
        ExamAttempt.objects.filter(pk=attempt.pk).update(started_at=started)
        self.assertEqual(self._save(self.s1, paper["id"], question.id, 400, selected=[2])["code"], "handed_in")
        attempt.refresh_from_db()
        self.assertTrue(attempt.auto_submitted)
        self.assertEqual(attempt.submitted_at, started + timedelta(minutes=30))
        self.assertEqual((attempt.status, attempt.score), ("MARKED", Decimal("2.00")))
        self.assertEqual(self._rows(exam)["Asha"]["state"], "MARKED")

    def test_an_answer_on_its_way_at_the_last_second_still_counts(self):
        exam = self._ready(duration_minutes=30)
        paper = self._start(self.s1, exam)
        ExamAttempt.objects.filter(pk=paper["id"]).update(
            started_at=timezone.now() - timedelta(minutes=30) - timedelta(seconds=5)
        )
        self._save(self.s1, paper["id"], exam.questions.first().id, selected=self._right(exam))
        self._submit(self.s1, paper["id"])
        self.assertEqual(ExamAttempt.objects.get().score, Decimal("2.00"))

    def test_the_exam_end_cuts_the_time_and_extending_it_gives_more(self):
        exam = self._ready(duration_minutes=120)
        paper = self._start(self.s1, exam)
        self.assertEqual(paper["deadline"][:19], exam.ends_at.isoformat()[:19])
        longer = (self.now + timedelta(hours=2, minutes=30)).isoformat()
        self._patch(self.teacher, f"{MANAGE}{exam.id}/", {"ends_at": longer})
        again = self._get(self.s1, f"{MINE}attempts/{paper['id']}/time/")
        self.assertEqual(set(again), {"status", "deadline", "server_now"})
        attempt = ExamAttempt.objects.get()
        self.assertEqual(again["deadline"][:19], (attempt.started_at + timedelta(hours=2)).isoformat()[:19])

    def test_ending_the_exam_hands_in_open_papers(self):
        exam = self._ready()
        self._start(self.s1, exam)
        self._post(self.teacher, f"{MANAGE}{exam.id}/end/", code=200)
        Exam.objects.filter(pk=exam.pk).update(ends_at=timezone.now() - GRACE - timedelta(seconds=1))
        self.assertEqual(self._rows(exam)["Asha"]["state"], "MARKED")
        self.assertEqual(self._rows(exam)["Banu"]["state"], "NOT_TAKEN")
        self._post(self.teacher, f"{MANAGE}{exam.id}/end/", code=400)

    def test_mock_tests_can_be_taken_again_and_show_answers_at_once(self):
        exam = self._ready(kind="MOCK", ends_at=None)
        self.assertTrue(exam.instant_results and exam.max_attempts == 0)
        first = self._start(self.s1, exam)
        self._submit(self.s1, first["id"])
        second = self._start(self.s1, exam)
        self.assertNotEqual(first["id"], second["id"])
        for number in (0, 1):
            self._save(self.s1, second["id"], list(exam.questions.all())[number].id, selected=self._right(exam, number))
        done = self._submit(self.s1, second["id"])
        self.assertEqual((Decimal(done["result"]["score"]), done["result"]["passed"]), (Decimal("4"), True))
        self.assertIn("correct", done["questions"][0]["options"][0])
        self.assertEqual(done["questions"][0]["explanation"], "Because.")
        seen = self._get(self.s1, f"{MINE}{exam.id}/")
        self.assertEqual((seen["my_state"], Decimal(seen["result"]["score"]), len(seen["tries"])), ("RESULT", 4, 2))
        self.assertTrue(seen["can_start"])
        self.assertEqual(self._rows(exam)["Asha"]["tries"], 2)
        # A mock test without an end stays open until the teacher ends it.
        self._post(self.teacher, f"{MANAGE}{exam.id}/end/", code=200)
        self._start(self.s1, exam, 400)

    def test_paused_students_cannot_see_or_write_exams(self):
        exam = self._ready()
        paper = self._start(self.s1, exam)
        self._pause(self.s1)
        self.assertEqual(self._mine(self.s1), {})
        for path in (f"{MINE}{exam.id}/", f"{MINE}attempts/{paper['id']}/"):
            self.assertEqual(self._get(self.s1, path, 403)["code"], "course_access_paused")
        self._save(self.s1, paper["id"], exam.questions.first().id, 403, selected=[1])
        self._post(self.s1, f"{MINE}{exam.id}/start/", code=403)

    def test_a_removed_student_keeps_only_their_result(self):
        exam = self._ready()
        writing = self._start(self.s2, exam)
        done = self._start(self.s1, exam)
        self._submit(self.s1, done["id"])
        LiveBatchStudent.objects.filter(student__in=[self.s1, self.s2]).delete()
        self._get(self.s2, f"{MINE}attempts/{writing['id']}/", 403)
        self._save(self.s2, writing["id"], exam.questions.first().id, 403, selected=[1])
        self._end(exam)
        self._post(self.teacher, f"{MANAGE}{exam.id}/publish-results/", code=200)
        self.assertEqual(self._mine(self.s1)[exam.id]["my_state"], "RESULT")
        self.assertEqual(set(self._rows(exam)), {"Asha", "Banu"})

    def test_a_removed_student_is_not_offered_another_try(self):
        exam = self._ready(kind="MOCK", ends_at=None)
        self._submit(self.s1, self._start(self.s1, exam)["id"])
        self.assertTrue(self._mine(self.s1)[exam.id]["can_start"])
        LiveBatchStudent.objects.filter(student=self.s1).delete()
        self.assertFalse(self._mine(self.s1)[exam.id]["can_start"])
        self._start(self.s1, exam, 403)

    def test_mixed_order_is_the_same_every_time(self):
        questions = [self._choice(f"Q{i}") for i in range(12)]
        exam = self._ready(questions=questions, shuffle_questions=True)
        paper = self._start(self.s1, exam)
        order = [q["text"] for q in paper["questions"]]
        again = [q["text"] for q in self._get(self.s1, f"{MINE}attempts/{paper['id']}/")["questions"]]
        self.assertEqual(order, again)
        self.assertEqual(sorted(order), sorted(q["text"] for q in questions))
        self.assertNotEqual(order, [q["text"] for q in questions])

    def test_uploading_answer_sheets(self):
        exam = self._ready(kind="WRITTEN", questions=self._written())
        paper = self._start(self.s1, exam)
        short, long_, file = [q["id"] for q in paper["questions"]]

        def upload(name, content, question=file, code=201, student=None):
            return self._post(
                student or self.s1, f"{MINE}attempts/{paper['id']}/answers/{question}/files/",
                {"file": SimpleUploadedFile(name, content)}, code, fmt="multipart",
            ).json()

        files = upload("page1.png", _png())["files"]
        self.assertEqual([f["name"] for f in files], ["page1.png"])
        self.assertTrue(files[0]["url"].startswith("http"))
        upload("page2.pdf", b"%PDF-1.4 x", question=long_)
        upload("notes.docx", b"PK\x03\x04", code=400)
        upload("fake.png", b"not a picture", code=400)
        upload("page.png", _png(), question=short, code=404)
        upload("page.png", _png(), code=404, student=self.s2)
        with patch("exams.views_student.MAX_FORM_BYTES", 10):
            upload("big.png", _png(), code=400)
        with patch("exams.views_student.rules_for", return_value=replace(ANSWER_RULES, max_files=1)):
            upload("more.png", _png(), code=400)
        url = f"{MINE}attempts/{paper['id']}/files/{files[0]['id']}/"
        self.assertEqual(self._as(self.s2).delete(url).status_code, 404)
        self.assertEqual(self._as(self.s1).delete(url).json()["files"], [])
        upload("page1.png", _png())
        self._submit(self.s1, paper["id"])
        upload("late.png", _png(), code=400)
        seen = self._get(self.teacher, f"{MANAGE}papers/{paper['id']}/")
        self.assertEqual([len(q["answer"]["files"]) for q in seen["questions"]], [0, 1, 1])

    def test_two_photos_with_the_same_name_never_share_a_stored_name(self):
        exam = self._ready(kind="WRITTEN", questions=self._written())
        stored = set()
        for student in (self.s1, self.s2):
            paper = self._start(student, exam)
            res = self._post(
                student, f"{MINE}attempts/{paper['id']}/answers/{paper['questions'][2]['id']}/files/",
                {"file": SimpleUploadedFile("image.JPG", _png())}, 201, fmt="multipart",
            ).json()
            self.assertEqual(res["files"][0]["name"], "image.JPG")
            stored.add(ExamAnswerFile.objects.latest("id").file.name)
        self.assertEqual(len(stored), 2)
        for name in stored:
            self.assertRegex(name, r"^exams/answers/[0-9a-f]{32}\.jpg$")


class MarkingTests(ExamTestCase):
    def test_choice_marking_with_a_cut_for_wrong_answers(self):
        exam = self._ready(negative_marks="0.5", questions=[
            self._choice("right"), self._choice("wrong"), self._choice("blank"),
            self._choice("half", right=(0, 1), kind="MULTIPLE"),
        ])
        paper = self._start(self.s1, exam)
        ids = [q.id for q in exam.questions.all()]
        self._save(self.s1, paper["id"], ids[0], selected=self._right(exam, 0))
        self._save(self.s1, paper["id"], ids[1], selected=[3])
        self._save(self.s1, paper["id"], ids[3], selected=self._right(exam, 3)[:1])
        self._submit(self.s1, paper["id"])
        marks = dict(ExamAnswer.objects.values_list("question_id", "marks"))
        self.assertEqual([marks[i] for i in ids], [Decimal("2"), Decimal("-0.5"), Decimal("0"), Decimal("-0.5")])
        attempt = ExamAttempt.objects.get()
        self.assertEqual((attempt.score, attempt.max_score, attempt.percentage, attempt.passed),
                         (Decimal("1.00"), Decimal("8.00"), Decimal("12.50"), False))

    def test_marks_never_go_below_zero(self):
        exam = self._ready(negative_marks="1")
        paper = self._start(self.s1, exam)
        self._save(self.s1, paper["id"], exam.questions.first().id, selected=[2])
        self._submit(self.s1, paper["id"])
        self.assertEqual(ExamAttempt.objects.get().score, Decimal("0.00"))

    def test_a_blank_written_paper_needs_no_marking(self):
        exam = self._ready(kind="WRITTEN", questions=self._written())
        self._submit(self.s1, self._start(self.s1, exam)["id"])
        self.assertEqual(ExamAttempt.objects.get().status, "MARKED")

    def test_written_marking_and_results(self):
        exam = self._ready(kind="WRITTEN", questions=[self._choice(), *self._written()])
        papers = {}
        for student in (self.s1, self.s2):
            paper = papers[student] = self._start(student, exam)
            single, short, long_, file = [q["id"] for q in paper["questions"]]
            self._save(student, paper["id"], single, selected=self._right(exam))
            self._save(student, paper["id"], short, text="A cycle of beats")
            self._save(student, paper["id"], long_, text="Expression")
            self.assertIsNone(self._submit(student, paper["id"])["result"])
        detail = self._get(self.teacher, f"{MANAGE}{exam.id}/")
        self.assertEqual((detail["handed_in_count"], detail["to_mark_count"]), (2, 2))
        url = f"{MANAGE}papers/{papers[self.s1]['id']}/"
        self.assertEqual(self._get(self.teacher, url)["next_to_mark"], papers[self.s2]["id"])
        results = f"{MANAGE}{exam.id}/publish-results/"
        self.assertIn("still open", self._post(self.teacher, results, code=400).json()["detail"])
        self._end(exam)
        self.assertIn("to be marked", self._post(self.teacher, results, code=400).json()["detail"])

        def mark(paper_url, rows, code=200, user=None, **extra):
            return self._post(user or self.teacher, paper_url, {
                "answers": [{"question_id": q, "marks": m, "feedback": f} for q, m, f in rows], **extra
            }, code).json()

        mark(url, [(short, "3.5", "")], 400)
        mark(url, [(short, "-1", "")], 400)
        mark(url, [(single, "0", ""), (short, "2", "Good")], user=self.s1, code=403)
        mark(url, [(short, "2", "")], user=self.other, code=404)
        half = mark(url, [(short, "2", "Good")])
        self.assertEqual((half["status"], half["passed"]), ("SUBMITTED", None))
        # The choice question keeps its own marks whatever is sent for it.
        done = mark(url, [(single, "0", ""), (short, "2", "Good"), (long_, "4.5", "")], remarks="Well done")
        self.assertEqual((done["status"], done["score"], done["percentage"]), ("MARKED", 8.5, 70.83))
        mark(f"{MANAGE}papers/{papers[self.s2]['id']}/", [(short, "0", ""), (long_, "0", "")])
        self.assertEqual(self._mine(self.s1)[exam.id]["my_state"], "HANDED_IN")
        self._post(self.teacher, results, code=200)
        mine = self._get(self.s1, f"{MINE}attempts/{papers[self.s1]['id']}/")
        self.assertEqual((Decimal(mine["result"]["score"]), mine["result"]["passed"], mine["result"]["remarks"]),
                         (Decimal("8.5"), True, "Well done"))
        answers = {q["id"]: q["answer"] for q in mine["questions"]}
        self.assertEqual((answers[short]["feedback"], answers[short]["marks"]), ("Good", 2))
        self.assertEqual((answers[file]["marks"], answers[file]["files"]), (0, []))
        self.assertFalse(self._mine(self.s2)[exam.id]["result"]["passed"])
        self._get(self.s2, f"{MINE}attempts/{papers[self.s1]['id']}/", 404)
        self._post(self.teacher, f"{MANAGE}{exam.id}/hide-results/", code=200)
        self.assertEqual(self._mine(self.s1)[exam.id]["my_state"], "HANDED_IN")

    def test_handing_in_does_not_slow_down_with_more_questions(self):
        def count(n):
            exam = self._ready(questions=[self._choice(f"Q{i}") for i in range(n)])
            paper = self._start(self.s1, exam)
            for q in list(exam.questions.all())[: n // 2]:
                self._save(self.s1, paper["id"], q.id, selected=[1])
            with CaptureQueriesContext(connection) as ctx:
                self._submit(self.s1, paper["id"])
            return len(ctx)

        self.assertLessEqual(count(20), count(4))
        self.assertEqual(ExamAttempt.objects.filter(status="MARKED").count(), 2)

    def test_a_paper_still_being_written_cannot_be_marked(self):
        exam = self._ready(kind="WRITTEN", questions=self._written())
        paper = self._start(self.s1, exam)
        self._post(self.teacher, f"{MANAGE}papers/{paper['id']}/", {"answers": []}, 400)

    def test_instant_marks_do_not_give_away_answers_while_others_write(self):
        exam = self._ready(instant_results=True)
        paper = self._start(self.s1, exam)
        self._save(self.s1, paper["id"], exam.questions.first().id, selected=self._right(exam))
        done = self._submit(self.s1, paper["id"])
        self.assertEqual(Decimal(done["result"]["score"]), Decimal("2"))
        self.assertEqual(done["questions"], [])
        self._end(exam)
        after = self._get(self.s1, f"{MINE}attempts/{paper['id']}/")
        self.assertIn("correct", after["questions"][0]["options"][0])
        # Opened again for latecomers, even after results went out: answers hide again.
        self._post(self.teacher, f"{MANAGE}{exam.id}/publish-results/", code=200)
        longer = (timezone.now() + timedelta(hours=1)).isoformat()
        self._patch(self.teacher, f"{MANAGE}{exam.id}/", {"ends_at": longer})
        again = self._get(self.s1, f"{MINE}attempts/{paper['id']}/")
        self.assertEqual((again["questions"], again["result"]["score"]), ([], 2))

    def test_right_answers_stay_hidden_when_the_teacher_chose_so(self):
        exam = self._ready(show_answers=False)
        paper = self._start(self.s1, exam)
        self._submit(self.s1, paper["id"])
        self._end(exam)
        self._post(self.teacher, f"{MANAGE}{exam.id}/publish-results/", code=200)
        seen = self._get(self.s1, f"{MINE}attempts/{paper['id']}/")
        self.assertEqual(len(seen["questions"]), 2)
        self.assertNotIn('"correct"', json.dumps(seen))
        self.assertNotIn("Because.", json.dumps(seen))

    def test_after_students_start_only_the_answer_key_can_be_corrected(self):
        exam = self._ready()
        question = exam.questions.first()
        paper = self._start(self.s1, exam)
        self._save(self.s1, paper["id"], question.id, selected=[2])
        self._submit(self.s1, paper["id"])
        self.assertEqual(ExamAttempt.objects.get().score, Decimal("0.00"))
        base = f"{MANAGE}{exam.id}/questions/"
        self._add(exam.id, self._choice(), code=400)
        self.assertEqual(self._as(self.teacher).delete(f"{base}{question.id}/").status_code, 400)
        self._post(self.teacher, f"{base}order/", {"ids": [q.id for q in exam.questions.all()][::-1]}, 400)
        self._patch(self.teacher, f"{base}{question.id}/", {"text": "Changed"}, 400)
        self._patch(self.teacher, f"{base}{question.id}/", {"marks": "9"}, 400)
        options = [{"id": o["id"], "text": o["text"], "correct": o["id"] == 2} for o in question.options]
        self._patch(self.teacher, f"{base}{question.id}/", {"options": options[:2]}, 400)
        self._patch(self.teacher, f"{base}{question.id}/", {
            "type": question.type, "text": question.text, "marks": str(question.marks), "options": options,
        })
        self.assertEqual(ExamAttempt.objects.get().score, Decimal("2.00"))

    def test_after_students_start_the_rules_are_locked_but_the_end_is_not(self):
        exam = self._ready()
        self._submit(self.s1, self._start(self.s1, exam)["id"])
        url = f"{MANAGE}{exam.id}/"
        self._patch(self.teacher, url, {"negative_marks": "1"}, 400)
        self._patch(self.teacher, url, {"starts_at": self.now.isoformat()}, 400)
        self._patch(self.teacher, url, {"kind": "MOCK"}, 400)
        self._patch(self.teacher, url, {"batch_ids": [self.batch2.id]}, 400)
        self._patch(self.teacher, url, {"batch_ids": [self.batch.id, self.batch2.id]})
        self._patch(self.teacher, url, {"starts_at": exam.starts_at.isoformat(), "title": "New name"})
        self.assertFalse(ExamAttempt.objects.get().passed)
        self._patch(self.teacher, url, {"pass_percentage": "0"})
        self.assertTrue(ExamAttempt.objects.get().passed)


class PracticalTests(ExamTestCase):
    def setUp(self):
        super().setUp()
        exam = self._create(kind="PRACTICAL", practical_marks="50", title="Practical")
        self._publish(exam["id"])
        self.exam = Exam.objects.get(pk=exam["id"])
        self.url = f"{MANAGE}{self.exam.id}/practical-marks/"

    def _enter(self, rows, code=200, user=None):
        return self._post(user or self.teacher, self.url, {"rows": rows}, code).json()

    def test_needs_total_marks_to_publish(self):
        exam = self._create(kind="PRACTICAL")
        self.assertIn("total marks", self._publish(exam["id"], code=400).json()["detail"])

    def test_entering_changing_and_clearing_marks(self):
        rows = {r["name"]: r for r in self._enter([
            {"student_id": self.s1.id, "marks": "41.5", "remarks": "Lovely"},
            {"student_id": self.s2.id, "absent": True},
        ])}
        self.assertEqual((rows["Asha"]["state"], Decimal(rows["Asha"]["percentage"]), rows["Asha"]["passed"]),
                         ("MARKED", Decimal("83"), True))
        self.assertEqual((rows["Banu"]["state"], rows["Banu"]["passed"]), ("ABSENT", False))
        self._enter([{"student_id": self.s1.id, "marks": "10"}])
        self.assertFalse(ExamAttempt.objects.get(student=self.s1).passed)
        self._enter([{"student_id": self.s2.id}])
        self.assertFalse(ExamAttempt.objects.filter(student=self.s2).exists())
        self._enter([{"student_id": self.s1.id, "marks": "50.5"}], 400)
        self._enter([{"student_id": self.s1.id, "marks": "-1"}], 400)
        self._enter([{"student_id": self.outsider.id, "marks": "5"}], 403)
        self._enter([{"student_id": self.s1.id, "marks": "5"}], 404, self.other)
        self._enter([{"student_id": self.s1.id, "marks": "5"}], 403, self.s1)

    def test_students_see_marks_only_after_results_are_out(self):
        self._enter([{"student_id": self.s1.id, "marks": "41.5", "remarks": "Lovely"}])
        seen = self._mine(self.s1)[self.exam.id]
        self.assertEqual((seen["my_state"], seen["result"], seen["can_start"]), ("WAITING", None, False))
        self._start(self.s1, self.exam, 400)
        self._post(self.teacher, f"{MANAGE}{self.exam.id}/publish-results/", code=200)
        seen = self._mine(self.s1)[self.exam.id]
        self.assertEqual((seen["my_state"], Decimal(seen["result"]["score"]), seen["result"]["remarks"]),
                         ("RESULT", Decimal("41.5"), "Lovely"))
        self.assertEqual(self._mine(self.s2)[self.exam.id]["result"], None)

    def test_marks_need_a_published_practical(self):
        self._post(self.teacher, f"{MANAGE}{self.exam.id}/publish-results/", code=400)
        draft = self._create(kind="PRACTICAL", practical_marks="10")
        self._post(self.teacher, f"{MANAGE}{draft['id']}/practical-marks/", {"rows": []}, 400)
        mcq = self._ready()
        self._post(self.teacher, f"{MANAGE}{mcq.id}/practical-marks/", {"rows": []}, 400)

    def test_total_marks_are_locked_after_marks_are_entered(self):
        self._enter([{"student_id": self.s1.id, "marks": "40"}])
        self._patch(self.teacher, f"{MANAGE}{self.exam.id}/", {"practical_marks": "100"}, 400)


class ExamNotificationTests(ExamTestCase):
    def _titles(self, user):
        return list(Notification.objects.filter(recipient=user).order_by("id").values_list("title", flat=True))

    def test_students_are_told_about_exams_changes_and_results(self):
        self._pause(self.s2)
        start = self.now + timedelta(days=1)
        exam = self._ready(starts_at=start.isoformat(), ends_at=(start + timedelta(hours=1)).isoformat())
        self.assertEqual(self._titles(self.s1), ["New exam: Unit test 1"])
        self.assertEqual(self._titles(self.s2) + self._titles(self.outsider) + self._titles(self.teacher), [])
        note = Notification.objects.get()
        self.assertEqual((note.notification_type, note.action_url), ("EXAM", f"/exams/{exam.id}"))
        self.assertIn("India time", note.body)
        self._patch(self.teacher, f"{MANAGE}{exam.id}/", {"title": "Renamed"})
        self.assertEqual(len(self._titles(self.s1)), 1)
        self._patch(self.teacher, f"{MANAGE}{exam.id}/", {"starts_at": (start + timedelta(minutes=30)).isoformat()})
        self.assertEqual(self._titles(self.s1)[1], "Time changed: Renamed")
        Exam.objects.filter(pk=exam.pk).update(starts_at=self.now - timedelta(minutes=5))
        self._submit(self.s1, self._start(self.s1, exam)["id"])
        self._end(exam)
        self._post(self.teacher, f"{MANAGE}{exam.id}/publish-results/", code=200)
        self.assertEqual(self._titles(self.s1)[2], "Results are out: Renamed")
        stamp = Exam.objects.get(pk=exam.pk).results_published_at.isoformat()
        notify_exam_students(exam.id, "results", stamp)
        self.assertEqual(len(self._titles(self.s1)), 3)

    def test_a_draft_notifies_nobody(self):
        exam = self._create()
        self._patch(self.teacher, f"{MANAGE}{exam['id']}/", {"ends_at": (self.now + timedelta(hours=5)).isoformat()})
        self.assertEqual(Notification.objects.count(), 0)

    def test_a_notification_problem_does_not_stop_publishing(self):
        exam = self._create()
        self._add(exam["id"], self._choice())
        self.notify.side_effect = RuntimeError("queue down")
        self._publish(exam["id"])
        self.assertEqual(Exam.objects.get().status, "PUBLISHED")


class FileLinkTests(SimpleTestCase):
    @override_settings(AWS_S3_ENABLED=True)
    def test_private_links_last_for_a_long_exam(self):
        file = Mock()
        file.name = "exams/pictures/x.png"
        file.storage.url.return_value = "https://files.example.test/x.png?signed"
        request = RequestFactory().get("/")
        self.assertEqual(media_url(file, request), "https://files.example.test/x.png?signed")
        file.storage.url.assert_called_once_with("exams/pictures/x.png", expire=6 * 60 * 60)
        self.assertIsNone(media_url(None, request))
