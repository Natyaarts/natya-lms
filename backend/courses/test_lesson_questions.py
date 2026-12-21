"""Questions on recorded-course videos: watching, answering, hints, completion, who may do what."""
import json

from django.contrib.auth import get_user_model
from django.core.cache import cache
from rest_framework.test import APITestCase

from courses.models import (
    Certificate, Course, CourseAccessPause, CourseInstructor, Enrollment, LessonProgress, LessonQuestion,
    LessonQuestionAnswer, LessonQuestionOption, Module, VideoLesson,
)

User = get_user_model()


def add_question(lesson, text, options, **extra):
    """options: [(text, is_correct)]"""
    q = LessonQuestion.objects.create(lesson=lesson, text=text, order=lesson.questions.count(), **extra)
    for i, (t, right) in enumerate(options):
        LessonQuestionOption.objects.create(question=q, text=t, is_correct=right, order=i)
    return q


class Base(APITestCase):
    def setUp(self):
        cache.clear()
        self.admin = User.objects.create_superuser(id=7101, username="lq_admin", email="lq@example.test", password="x")
        self.teacher = User.objects.create_user(id=7102, username="lq_teacher", password="x", is_teacher=True)
        self.other_teacher = User.objects.create_user(id=7103, username="lq_other", password="x", is_teacher=True)
        self.student = User.objects.create_user(id=7104, username="lq_student", password="x", is_student=True)
        self.outsider = User.objects.create_user(id=7105, username="lq_outsider", password="x", is_student=True)
        self.course = Course.objects.create(title="Recorded", description="", price=0, is_published=True, course_type="RECORDED")
        self.module = Module.objects.create(course=self.course, title="M1", order=0)
        self.first = VideoLesson.objects.create(module=self.module, title="V1", order=0)
        self.second = VideoLesson.objects.create(module=self.module, title="V2", order=1)
        CourseInstructor.objects.create(course=self.course, user=self.teacher, role="TEACHER")
        Enrollment.objects.create(user=self.student, course=self.course)
        self.q1 = add_question(self.first, "Which mudra?", [("Pataka", True), ("Mushti", False)],
                               hint="Look at the fingers", watch_from=130, watch_to=185)
        self.q2 = add_question(self.first, "Which are adavus?", [("Tatta", True), ("Natta", True), ("Tala", False)])
        self.client.force_authenticate(self.student)

    def ids(self, question, *texts):
        return [o.id for o in question.options.all() if o.text in texts]

    def progress(self, lesson, position, duration=100, completed=None):
        body = {"last_watched_position": position, "video_duration": duration}
        if completed is not None:
            body["completed"] = completed
        return self.client.post(f"/api/courses/lessons/{lesson.id}/progress/", body, format="json")

    def state(self, lesson):
        return self.client.get(f"/api/courses/lessons/{lesson.id}/questions/")

    def answer(self, question, ids):
        return self.client.post(f"/api/courses/lessons/{question.lesson_id}/questions/{question.id}/answer/", {"option_ids": ids}, format="json")

    def complete(self, lesson):
        return self.client.post(f"/api/courses/lessons/{lesson.id}/complete/")

    def is_done(self, lesson, user=None):
        return LessonProgress.objects.filter(user=user or self.student, lesson=lesson, completed=True).exists()


class StudentTests(Base):
    def test_must_watch_before_questions_and_completing(self):
        data = self.state(self.first).data
        self.assertEqual((data["watched"], data["completed"], data["question_count"], data["questions"]), (False, False, 2, []))
        r = self.answer(self.q1, self.ids(self.q1, "Pataka"))
        self.assertEqual((r.status_code, r.data["code"]), (400, "not_watched"))
        r = self.complete(self.second)
        self.assertEqual((r.status_code, r.data["code"]), (400, "not_watched"))
        self.progress(self.second, 50)
        self.assertEqual(self.complete(self.second).status_code, 400)

    def test_watched_stays_true_after_going_back(self):
        self.assertTrue(self.progress(self.first, 95).data["watched"])
        self.assertTrue(self.progress(self.first, 5).data["watched"])
        self.assertEqual(len(self.state(self.first).data["questions"]), 2)

    def test_reaching_the_end_does_not_complete_a_video_with_questions(self):
        r = self.progress(self.first, 100, completed=True)
        self.assertEqual((r.data["completed"], r.data["needs_questions"]), (False, True))
        self.assertFalse(self.is_done(self.first))
        r = self.complete(self.first)
        self.assertEqual((r.status_code, r.data["code"]), (400, "questions_left"))

    def test_video_without_questions(self):
        self.progress(self.second, 95)
        self.assertTrue(self.complete(self.second).data["completed"])
        self.assertTrue(self.is_done(self.second))

    def test_wrong_answer_gives_the_hint_then_correct_answers_complete(self):
        self.progress(self.first, 100)
        self.assertIsNone(self.state(self.first).data["questions"][0]["help"])
        r = self.answer(self.q1, self.ids(self.q1, "Mushti"))
        self.assertFalse(r.data["correct"])
        self.assertEqual(r.data["state"]["questions"][0]["help"], {"hint": "Look at the fingers", "watch_from": 130, "watch_to": 185})
        # As many tries as needed.
        r = self.answer(self.q1, self.ids(self.q1, "Pataka"))
        self.assertTrue(r.data["correct"])
        self.assertEqual((r.data["state"]["questions_left"], r.data["state"]["completed"]), (1, False))
        # Several correct answers: all of them and nothing else.
        self.assertTrue(r.data["state"]["questions"][1]["choose_many"])
        self.assertFalse(self.answer(self.q2, self.ids(self.q2, "Tatta")).data["correct"])
        self.assertFalse(self.answer(self.q2, self.ids(self.q2, "Tatta", "Natta", "Tala")).data["correct"])
        self.assertFalse(self.is_done(self.first))
        r = self.answer(self.q2, self.ids(self.q2, "Tatta", "Natta"))
        self.assertTrue(r.data["state"]["completed"])
        self.assertTrue(self.is_done(self.first))
        self.assertEqual(LessonQuestionAnswer.objects.get(question=self.q2, student=self.student).wrong_tries, 2)

    def test_correct_answer_is_never_revealed(self):
        self.progress(self.first, 100)
        wrong = self.answer(self.q1, self.ids(self.q1, "Mushti"))
        for r in (self.state(self.first), wrong):
            self.assertNotIn("is_correct", json.dumps(r.data))

    def test_a_correct_answer_is_kept(self):
        self.progress(self.first, 100)
        self.answer(self.q1, self.ids(self.q1, "Pataka"))
        self.assertTrue(self.answer(self.q1, self.ids(self.q1, "Mushti")).data["correct"])

    def test_bad_answers(self):
        self.progress(self.first, 100)
        for ids in (None, [], "1", [True], ["x"]):
            self.assertEqual(self.answer(self.q1, ids).data["code"], "choose_answer")
        self.assertEqual(self.answer(self.q1, self.ids(self.q2, "Tatta")).data["code"], "question_changed")

    def test_finished_video_stays_finished_when_questions_are_added(self):
        self.progress(self.second, 100, completed=True)
        add_question(self.second, "New", [("a", True), ("b", False)])
        data = self.state(self.second).data
        self.assertEqual((data["completed"], data["questions_left"], data["questions"]), (True, 0, []))
        self.assertFalse(self.progress(self.second, 100, completed=True).data["needs_questions"])

    def test_deleting_the_last_open_question_lets_the_student_complete(self):
        self.progress(self.first, 100)
        self.answer(self.q1, self.ids(self.q1, "Pataka"))
        self.q2.delete()
        self.assertTrue(self.complete(self.first).data["completed"])

    def test_course_reaches_100_only_when_every_video_is_done(self):
        def course():
            return self.client.get(f"/api/courses/{self.course.id}/").data
        self.assertEqual(course()["completion_percentage"], 0)
        self.progress(self.second, 100, completed=True)
        self.assertEqual((course()["completion_percentage"], course()["is_completed"]), (50, False))
        self.assertFalse(Certificate.objects.filter(student=self.student).exists())
        self.progress(self.first, 100, completed=True)
        self.assertEqual(course()["completion_percentage"], 50)
        self.answer(self.q1, self.ids(self.q1, "Pataka"))
        self.answer(self.q2, self.ids(self.q2, "Tatta", "Natta"))
        data = course()
        self.assertEqual((data["completion_percentage"], data["is_completed"]), (100, True))
        self.assertTrue(all(l["is_completed"] for l in data["modules"][0]["lessons"]))
        self.assertTrue(Certificate.objects.filter(student=self.student, course=self.course).exists())

    def test_only_students_of_the_course(self):
        self.client.force_authenticate(self.outsider)
        for r in (self.state(self.first), self.answer(self.q1, [1]), self.complete(self.first)):
            self.assertEqual(r.status_code, 403)
        self.client.force_authenticate(None)
        self.assertEqual(self.state(self.first).status_code, 401)
        CourseAccessPause.objects.create(student=self.student, course=self.course)
        self.client.force_authenticate(self.student)
        self.assertEqual(self.state(self.first).status_code, 403)

    def test_live_course_videos_keep_the_old_behaviour(self):
        Course.objects.filter(pk=self.course.pk).update(course_type="LIVE")
        self.assertFalse(self.state(self.first).data["enabled"])
        self.assertTrue(self.progress(self.first, 100, completed=True).data["completed"])


class ManageTests(Base):
    url = "/api/courses/lesson-questions/"

    def body(self, **extra):
        return {"lesson": self.second.id, "text": "Q", "hint": "", "watch_from": None, "watch_to": None,
                "options": [{"text": "a", "is_correct": True}, {"text": "b", "is_correct": False}], **extra}

    def post(self, **extra):
        return self.client.post(self.url, self.body(**extra), format="json")

    def test_admin_and_course_teacher_can_manage_others_cannot(self):
        for user, code in ((self.admin, 201), (self.teacher, 201), (self.other_teacher, 403), (self.student, 403)):
            self.client.force_authenticate(user)
            self.assertEqual(self.post().status_code, code, user.username)
            self.assertEqual(self.client.get(self.url, {"course": self.course.id}).status_code, 200 if code == 201 else 403)
            self.assertEqual(self.client.patch(f"{self.url}{self.q1.id}/", {"hint": "h"}, format="json").status_code, 200 if code == 201 else 403)
        self.client.force_authenticate(self.student)
        self.assertEqual(self.client.delete(f"{self.url}{self.q1.id}/").status_code, 403)

    def test_checks(self):
        self.client.force_authenticate(self.admin)
        a, b = {"text": "a", "is_correct": True}, {"text": "b", "is_correct": False}
        for bad in (
            {"text": " "}, {"options": [a]}, {"options": [b, {"text": "c", "is_correct": False}]},
            {"options": [a, {"text": "c", "is_correct": True}]}, {"options": [a, {"text": "A", "is_correct": False}]},
            {"options": [a] + [{"text": str(i), "is_correct": False} for i in range(6)]},
            {"watch_to": 10}, {"watch_from": 20, "watch_to": 10}, {"watch_from": -1},
        ):
            self.assertEqual(self.post(**bad).status_code, 400, bad)
        Course.objects.filter(pk=self.course.pk).update(course_type="LIVE")
        self.assertEqual(self.post().status_code, 400)

    def test_edit_keeps_option_ids_and_shows_how_students_do(self):
        self.progress(self.first, 100)
        self.answer(self.q1, self.ids(self.q1, "Mushti"))
        self.answer(self.q1, self.ids(self.q1, "Pataka"))
        self.client.force_authenticate(self.admin)
        rows = self.client.get(self.url, {"course": self.course.id}).data
        self.assertEqual((rows[0]["students_correct"], rows[0]["wrong_tries"]), (1, 1))
        keep = self.ids(self.q1, "Pataka")[0]
        r = self.client.patch(f"{self.url}{self.q1.id}/", {
            "text": "New text", "options": [{"id": keep, "text": "Pataka!", "is_correct": True}, {"text": "Alapadma", "is_correct": False}],
        }, format="json")
        self.assertEqual(r.status_code, 200, r.data)
        self.assertEqual([(o["id"] == keep, o["text"]) for o in r.data["options"]], [(True, "Pataka!"), (False, "Alapadma")])

    def test_reorder_and_delete(self):
        self.client.force_authenticate(self.admin)
        r = self.client.post(f"{self.url}reorder/", {"lesson": self.first.id, "ids": [self.q2.id, self.q1.id]}, format="json")
        self.assertEqual(r.status_code, 204)
        self.assertEqual(list(self.first.questions.values_list("id", flat=True)), [self.q2.id, self.q1.id])
        self.assertEqual(self.client.post(f"{self.url}reorder/", {"lesson": self.first.id, "ids": [self.q2.id]}, format="json").status_code, 400)
        self.assertEqual(self.client.delete(f"{self.url}{self.q1.id}/").status_code, 204)
        self.assertEqual(self.first.questions.count(), 1)
