"""New exam types and question types: what teachers set, what students see, how marks are
worked out, recordings, reminders and the menu count. Synthetic accounts only."""
import json
from dataclasses import replace
from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

from django.core import signing
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django.utils import timezone

from exams.models import Exam, ExamAnswer, ExamAnswerFile, ExamAttempt, ExamQuestion
from exams.payloads import shuffled
from exams.tasks import send_exam_reminders
from exams.test_exams import MANAGE, MINE, ExamTestCase
from exams.validators import MB, VIDEO_RULES
from notifications.models import Notification

BLANKS = {
    "type": "BLANK", "text": "The Natya Shastra was written by ___ in ___.", "marks": "3",
    "options": [{"answers": ["Bharata", "bharata", "Bharata Muni"]}, {"answers": ["Sanskrit"]}],
}
PAIRS = {
    "type": "MATCH", "text": "Match each dance with its state.", "marks": "4",
    "options": [
        {"text": "Kathakali", "match": "Kerala"}, {"text": "Kuchipudi", "match": "Andhra Pradesh"},
        {"text": "Odissi", "match": "Odisha"}, {"text": "Sattriya", "match": "Assam"},
    ],
}
ORDER = {
    "type": "ORDER", "text": "Put the parts of a margam in order.", "marks": "2",
    "options": [{"text": "Alarippu"}, {"text": "Jatiswaram"}, {"text": "Varnam"}, {"text": "Tillana"}],
}
NUMBER = {"type": "NUMBER", "text": "How many beats are in Adi tala?", "marks": "1", "options": [{"value": "8"}]}

MP3 = b"ID3\x04\x00" + b"\x00" * 40
WEBM = b"\x1a\x45\xdf\xa3" + b"\x00" * 40
MP4 = b"\x00\x00\x00\x18ftypmp42" + b"\x00" * 40


def by_type(paper):
    return {q["type"]: q for q in paper["questions"]}


class ExamKindTests(ExamTestCase):
    def test_each_kind_has_its_own_question_types(self):
        video = self._create(kind="VIDEO")
        self.assertEqual(video["kind_label"], "Performance video")
        self._add(video["id"], {"type": "VIDEO", "text": "Perform Alarippu.", "marks": "10"})
        refused = self._add(video["id"], self._choice(), code=400).json()
        self.assertEqual(refused["type"], ["A performance video can only have questions you mark yourself."])

        audio = self._create(kind="AUDIO")
        self._add(audio["id"], {"type": "AUDIO", "text": "Sing the Hamsadhwani varnam.", "marks": "10"})
        assignment = self._create(kind="ASSIGNMENT")
        self._add(assignment["id"], {"type": "LONG", "text": "Write about Kathakali.", "marks": "10"})
        self._add(assignment["id"], BLANKS, code=400)

        mcq = self._create(kind="MCQ")
        self._add(mcq["id"], BLANKS, PAIRS, ORDER, NUMBER)
        for qtype in ("AUDIO", "LONG"):
            refused = self._add(mcq["id"], {"type": qtype, "text": "Q", "marks": "1"}, code=400).json()
            self.assertEqual(refused["type"], ["An MCQ test can only have questions the computer marks."])
        many = self._add(mcq["id"], NUMBER, {"type": "LONG", "text": "Q", "marks": "1"}, code=400).json()
        self.assertEqual(many["detail"], "Question 2: An MCQ test can only have questions the computer marks.")

        written = self._create(kind="WRITTEN")
        self._add(written["id"], {"type": "AUDIO", "text": "Recite.", "marks": "2"}, BLANKS)

    def test_a_viva_works_like_a_practical(self):
        viva = self._create(kind="VIVA", practical_marks="20")
        self.assertEqual(viva["kind_label"], "Viva / oral")
        refused = self._add(viva["id"], self._choice(), code=400).json()
        self.assertEqual(refused["detail"], ["A practical or viva has no questions. Enter marks for each student."])
        self._publish(viva["id"])
        exam = Exam.objects.get(pk=viva["id"])
        self._post(self.s1, f"{MINE}{exam.id}/start/", code=400)
        rows = self._post(self.teacher, f"{MANAGE}{exam.id}/practical-marks/", {
            "rows": [{"student_id": self.s1.id, "marks": "15"}, {"student_id": self.s2.id, "absent": True}],
        }, 200).json()
        self.assertEqual({r["name"]: r["state"] for r in rows}, {"Asha": "MARKED", "Banu": "ABSENT"})
        self.assertEqual(self._mine(self.s1)[exam.id]["my_state"], "WAITING")


class QuestionCheckTests(ExamTestCase):
    def setUp(self):
        super().setUp()
        self.exam = self._create(kind="MCQ")

    def _question(self, data, code=201):
        res = self._add(self.exam["id"], data, code=code).json()
        return res["questions"][-1] if code == 201 else res

    def test_fill_in_the_blanks(self):
        no_blank = self._question({**BLANKS, "text": "Who wrote the Natya Shastra?"}, 400)
        self.assertEqual(no_blank["text"], ["Type ___ (three underscores) where each blank is."])
        short = self._question({**BLANKS, "options": BLANKS["options"][:1]}, 400)
        self.assertEqual(short["options"], ["The question has 2 blanks. Give the right answer for each one."])
        empty = self._question({**BLANKS, "options": [{"answers": ["Bharata"]}, {"answers": [" "]}]}, 400)
        self.assertEqual(empty["options"], ["Blank 2: type its right answer."])
        q = self._question(BLANKS)
        # The same answer twice (only capitals differ) is kept once.
        self.assertEqual(q["options"], [
            {"id": 1, "answers": ["Bharata", "Bharata Muni"]}, {"id": 2, "answers": ["Sanskrit"]},
        ])

    def test_match_the_pairs(self):
        one = self._question({**PAIRS, "options": PAIRS["options"][:1]}, 400)
        self.assertEqual(one["options"], ["Give at least two pairs."])
        half = self._question({**PAIRS, "options": [*PAIRS["options"][:3], {"text": "Sattriya", "match": ""}]}, 400)
        self.assertEqual(half["options"], ["Fill in both sides of each pair."])
        twice = self._question({**PAIRS, "options": [*PAIRS["options"][:3], {"text": "Mohiniyattam", "match": "kerala"}]}, 400)
        self.assertEqual(twice["options"], ["Each answer on the right must be different."])
        q = self._question(PAIRS)
        self.assertEqual([(o["id"], o["text"], o["match"]) for o in q["options"]], [
            (1, "Kathakali", "Kerala"), (2, "Kuchipudi", "Andhra Pradesh"), (3, "Odissi", "Odisha"), (4, "Sattriya", "Assam"),
        ])
        match_ids = [o["match_id"] for o in q["options"]]
        self.assertEqual(len(set(match_ids)), 4)
        self.assertTrue(all(10 <= i <= 99 for i in match_ids))

    def test_put_in_order(self):
        one = self._question({**ORDER, "options": ORDER["options"][:1]}, 400)
        self.assertEqual(one["options"], ["Give at least two items to put in order."])
        twice = self._question({**ORDER, "options": [*ORDER["options"], {"text": "varnam"}]}, 400)
        self.assertEqual(twice["options"], ["Each item must be different."])
        q = self._question(ORDER)
        self.assertEqual([o["text"] for o in q["options"]], ["Alarippu", "Jatiswaram", "Varnam", "Tillana"])
        ids = [o["id"] for o in q["options"]]
        self.assertEqual(len(set(ids)), 4)
        self.assertTrue(all(10 <= i <= 99 for i in ids))

    def test_number_answer(self):
        self.assertEqual(
            self._question({**NUMBER, "options": [{"value": "eight"}]}, 400)["options"],
            ["Type the right number, like 12 or 3.5."],
        )
        self._question({**NUMBER, "options": [{"value": "8", "tolerance": "-1"}]}, 400)
        self.assertEqual(self._question(NUMBER)["options"], [{"id": 1, "value": "8", "tolerance": "0"}])
        q = self._question({**NUMBER, "options": [{"value": "1,200.50", "tolerance": "0.5"}]})
        self.assertEqual(q["options"], [{"id": 1, "value": "1200.5", "tolerance": "0.5"}])


class NewQuestionPaperTests(ExamTestCase):
    def _exam(self, kind="MCQ", **extra):
        return self._ready(kind=kind, questions=[BLANKS, PAIRS, ORDER, NUMBER], **extra)

    def test_students_never_get_the_answers_while_writing(self):
        exam = self._exam()
        paper = self._start(self.s1, exam)
        q = by_type(paper)
        self.assertEqual(q["BLANK"]["options"], [{"id": 1}, {"id": 2}])
        self.assertEqual(q["MATCH"]["options"], [
            {"id": 1, "text": "Kathakali"}, {"id": 2, "text": "Kuchipudi"}, {"id": 3, "text": "Odissi"}, {"id": 4, "text": "Sattriya"},
        ])
        stored = {o["match"]: o["match_id"] for o in exam.questions.get(type="MATCH").options}
        self.assertEqual({c["text"]: c["id"] for c in q["MATCH"]["choices"]}, stored)
        right = [o["id"] for o in exam.questions.get(type="ORDER").options]
        self.assertEqual(sorted(o["id"] for o in q["ORDER"]["options"]), sorted(right))
        self.assertNotEqual([o["id"] for o in q["ORDER"]["options"]], right)
        self.assertEqual(q["NUMBER"]["options"], [])
        text = json.dumps(paper)
        for secret in ("Bharata", "Sanskrit", "match_id", '"match"', '"value"', "explanation"):
            self.assertNotIn(secret, text)
        # The same paper opened again keeps its order.
        self.assertEqual(self._get(self.s1, f"{MINE}attempts/{paper['id']}/")["questions"], paper["questions"])

    def test_put_in_order_is_never_handed_out_already_right(self):
        for right in ([11, 22], [11, 22, 33], [11, 22, 33, 44]):
            items = [{"id": i} for i in right]
            for seed in range(300):
                order = [i["id"] for i in shuffled(items, seed, 5, never=right)]
                self.assertNotEqual(order, right)
                self.assertEqual(sorted(order), right)

    def test_marks_for_each_new_type(self):
        exam = self._exam(negative_marks="1")
        questions = {q.type: q for q in exam.questions.all()}
        pairs, order = questions["MATCH"].options, [o["id"] for o in questions["ORDER"].options]

        one = self._start(self.s1, exam)
        self._save(self.s1, one["id"], questions["BLANK"].id, response=["  bharata MUNI. ", "Hindi"])
        three_right = [pairs[0]["match_id"], pairs[1]["match_id"], pairs[2]["match_id"], pairs[0]["match_id"]]
        self._save(self.s1, one["id"], questions["MATCH"].id, response=three_right)
        self._save(self.s1, one["id"], questions["ORDER"].id, selected=order)
        self._save(self.s1, one["id"], questions["NUMBER"].id, text=" 8.0 ")
        self._submit(self.s1, one["id"])

        two = self._start(self.s2, exam)
        self._save(self.s2, two["id"], questions["BLANK"].id, response=["Bharata", "sanskrit"])
        self._save(self.s2, two["id"], questions["MATCH"].id, response=[pairs[1]["match_id"], None, None, None])
        self._save(self.s2, two["id"], questions["ORDER"].id, selected=order[::-1])
        self._save(self.s2, two["id"], questions["NUMBER"].id, text="9")
        self._submit(self.s2, two["id"])

        marks = lambda student: {  # noqa: E731
            a.question.type: a.marks for a in ExamAnswer.objects.filter(attempt__student=student).select_related("question")
        }
        self.assertEqual(marks(self.s1), {"BLANK": Decimal("1.50"), "MATCH": Decimal("3.00"), "ORDER": Decimal("2.00"), "NUMBER": Decimal("1.00")})
        # Wrong answers here lose nothing: marks are cut only for wrong choices.
        self.assertEqual(marks(self.s2), {"BLANK": Decimal("3.00"), "MATCH": Decimal("0.00"), "ORDER": Decimal("0.00"), "NUMBER": Decimal("0.00")})
        attempt = ExamAttempt.objects.get(student=self.s1)
        self.assertEqual((attempt.status, attempt.score, attempt.max_score), ("MARKED", Decimal("7.50"), Decimal("10.00")))

    def test_a_number_can_be_a_little_off_when_the_teacher_allows_it(self):
        exam = self._ready(questions=[{**NUMBER, "options": [{"value": "3.5", "tolerance": "0.1"}]}])
        question = exam.questions.get()
        for student, typed, expected in ((self.s1, "3.58", "1.00"), (self.s2, "3.65", "0.00")):
            paper = self._start(student, exam)
            self._save(student, paper["id"], question.id, text=typed)
            self._submit(student, paper["id"])
            self.assertEqual(ExamAnswer.objects.get(attempt__student=student).marks, Decimal(expected))

    def test_answers_must_fit_the_question(self):
        exam = self._exam()
        q = {x.type: x for x in exam.questions.all()}
        paper = self._start(self.s1, exam)["id"]
        self._save(self.s1, paper, q["BLANK"].id, code=400, response=["only one"])
        self._save(self.s1, paper, q["BLANK"].id, code=400, response=["Bharata", 5])
        self._save(self.s1, paper, q["BLANK"].id, code=400, response=["Bharata", "x" * 201])
        self._save(self.s1, paper, q["BLANK"].id, response=[" ", ""])
        self.assertEqual(ExamAnswer.objects.get(question=q["BLANK"]).response, [])
        self._save(self.s1, paper, q["MATCH"].id, code=400, response=[1, 2, 3, 4])
        self._save(self.s1, paper, q["MATCH"].id, code=400, response=[None])
        self._save(self.s1, paper, q["MATCH"].id, response=[None, None, None, None])
        self.assertEqual(ExamAnswer.objects.get(question=q["MATCH"]).response, [])
        order = [o["id"] for o in q["ORDER"].options]
        self._save(self.s1, paper, q["ORDER"].id, code=400, selected=order[:2])
        self._save(self.s1, paper, q["ORDER"].id, code=400, selected=[*order[:3], order[0]])
        self._save(self.s1, paper, q["ORDER"].id, selected=[])
        self._save(self.s1, paper, q["NUMBER"].id, code=400, text="eight")
        self._save(self.s1, paper, q["NUMBER"].id, text="")
        self._save(self.s1, paper, q["NUMBER"].id, text="1,200")

    def test_the_answers_are_shown_with_the_result(self):
        exam = self._exam(kind="MOCK")
        paper = self._start(self.s1, exam)
        done = by_type(self._submit(self.s1, paper["id"]))
        self.assertEqual(done["BLANK"]["options"][0]["answers"], ["Bharata", "Bharata Muni"])
        self.assertEqual(done["MATCH"]["options"][0]["match"], "Kerala")
        self.assertEqual([o["text"] for o in done["ORDER"]["options"]], ["Alarippu", "Jatiswaram", "Varnam", "Tillana"])
        self.assertEqual(done["NUMBER"]["options"], [{"id": 1, "value": "8", "tolerance": "0"}])

        hidden = self._exam(kind="MOCK", show_answers=False)
        paper = self._start(self.s1, hidden)
        done = by_type(self._submit(self.s1, paper["id"]))
        self.assertEqual(done["BLANK"]["options"], [{"id": 1}, {"id": 2}])
        self.assertNotIn("Kerala", json.dumps(done["MATCH"]["options"]))
        self.assertEqual(done["NUMBER"]["options"], [])

    def test_the_teacher_can_correct_the_answer_key_after_students_start(self):
        exam = self._exam()
        q = {x.type: x for x in exam.questions.all()}
        paper = self._start(self.s1, exam)["id"]
        self._save(self.s1, paper, q["BLANK"].id, response=["Bharata", "Sanskrt"])
        self._submit(self.s1, paper)
        answer = ExamAnswer.objects.get(attempt_id=paper, question=q["BLANK"])
        self.assertEqual(answer.marks, Decimal("1.50"))
        url = lambda question: f"{MANAGE}{exam.id}/questions/{question.id}/"  # noqa: E731

        self._patch(self.teacher, url(q["BLANK"]), {
            **BLANKS, "options": [{"answers": ["Bharata"]}, {"answers": ["Sanskrit", "Sanskrt"]}],
        })
        answer.refresh_from_db()
        self.assertEqual(answer.marks, Decimal("3.00"))
        self._patch(self.teacher, url(q["BLANK"]), {**BLANKS, "text": "Changed ___ and ___."}, 400)

        pairs = q["MATCH"].options
        swapped = [{"id": o["id"], "text": o["text"], "match": o["match"]} for o in pairs]
        swapped[0]["match"], swapped[1]["match"] = swapped[1]["match"], swapped[0]["match"]
        saved = self._patch(self.teacher, url(q["MATCH"]), {**PAIRS, "options": swapped})
        key = next(x for x in saved["questions"] if x["type"] == "MATCH")["options"]
        self.assertEqual((key[0]["match"], key[0]["match_id"]), ("Andhra Pradesh", pairs[1]["match_id"]))
        swapped[0]["match"] = "Tamil Nadu"
        self._patch(self.teacher, url(q["MATCH"]), {**PAIRS, "options": swapped}, 400)

        items = [{"id": o["id"], "text": o["text"]} for o in q["ORDER"].options]
        self._patch(self.teacher, url(q["ORDER"]), {**ORDER, "options": items[::-1]})
        self.assertEqual([o["id"] for o in ExamQuestion.objects.get(pk=q["ORDER"].id).options], [i["id"] for i in items[::-1]])
        self._patch(self.teacher, url(q["ORDER"]), {**ORDER, "options": [*items, {"text": "Shabdam"}]}, 400)

        self._patch(self.teacher, url(q["NUMBER"]), {**NUMBER, "options": [{"value": "16"}]})
        self.assertEqual(ExamQuestion.objects.get(pk=q["NUMBER"].id).options[0]["value"], "16")


class RecordingTests(ExamTestCase):
    def setUp(self):
        super().setUp()
        self.exam = self._ready(kind="WRITTEN", questions=[
            {"type": "AUDIO", "text": "Sing the varnam.", "marks": "5"},
            {"type": "VIDEO", "text": "Perform the Alarippu.", "marks": "5"},
        ])
        self.audio, self.video = self.exam.questions.order_by("order")
        self.paper = self._start(self.s1, self.exam)["id"]

    def _upload(self, question, name, content, code=201):
        return self._post(
            self.s1, f"{MINE}attempts/{self.paper}/answers/{question.id}/files/",
            {"file": SimpleUploadedFile(name, content)}, code, fmt="multipart",
        ).json()

    def test_recordings_for_audio_and_video_questions(self):
        self._upload(self.audio, "song.mp3", MP3)
        files = self._upload(self.audio, "recording.webm", WEBM)["files"]
        self.assertEqual([f["name"] for f in files], ["song.mp3", "recording.webm"])
        self._upload(self.audio, "dance.mp4", MP4, code=400)
        self._upload(self.audio, "notes.pdf", b"%PDF-1.4", code=400)
        self._upload(self.audio, "fake.mp3", b"just some text, not a song", code=400)
        self._upload(self.video, "dance.mp4", MP4)
        self._upload(self.video, "dance.mov", MP4)
        self._upload(self.video, "fake.mp4", b"<html>not a video</html>", code=400)
        self._upload(self.video, "song.mp3", MP3, code=400)
        with patch("exams.views_student.rules_for", return_value=replace(VIDEO_RULES, max_files=2)):
            refused = self._upload(self.video, "third.mp4", MP4, code=400)
        self.assertEqual(refused["detail"], "You can add up to 2 recordings.")
        self._save(self.s1, self.paper, self.audio.id, code=400, text="I sang it")

        self._submit(self.s1, self.paper)
        seen = self._get(self.teacher, f"{MANAGE}papers/{self.paper}/")
        self.assertEqual([len(q["answer"]["files"]) for q in seen["questions"]], [2, 2])
        self.assertEqual(seen["status"], "SUBMITTED")

    def test_big_recordings_go_straight_to_file_storage(self):
        link_url = f"{MINE}attempts/{self.paper}/answers/{self.video.id}/upload-link/"
        done_url = f"{MINE}attempts/{self.paper}/answers/{self.video.id}/upload-done/"
        big = 300 * MB

        refused = self._post(self.s1, link_url, {"name": "dance.mp4", "size": big}, 400).json()
        self.assertEqual(refused["detail"], "Files over 20 MB cannot be uploaded here.")

        with override_settings(AWS_S3_ENABLED=True), \
                patch("exams.payloads.media_url", return_value="https://s3.example/get"), \
                patch("exams.storage.put_link", return_value="https://s3.example/put") as put_link, \
                patch("exams.storage.arrived", return_value=(big, MP4)) as arrived, \
                patch("exams.storage.remove") as remove:
            self.assertEqual(
                self._post(self.s1, link_url, {"name": "dance.mp4", "size": 2048 * MB}, 400).json()["detail"],
                "The file is too big. The limit is 1 GB.",
            )
            self._post(self.s1, link_url, {"name": "dance.pdf", "size": big}, 400)
            link = self._post(self.s1, link_url, {"name": "dance.mp4", "size": big}, 200).json()
            self.assertEqual((link["url"], link["content_type"]), ("https://s3.example/put", "video/mp4"))
            key = put_link.call_args.args[0]
            self.assertTrue(key.startswith("exams/answers/") and key.endswith(".mp4"))

            self._post(self.s1, done_url, {"token": link["token"] + "x"}, 400)
            files = self._post(self.s1, done_url, {"token": link["token"]}, 201).json()["files"]
            self.assertEqual([(f["name"], f["size"]) for f in files], [("dance.mp4", big)])
            # Asked again (the reply was lost): still one file.
            self.assertEqual(len(self._post(self.s1, done_url, {"token": link["token"]}, 201).json()["files"]), 1)
            arrived.assert_called_once_with(key)

            # Not the size that was announced: not kept.
            other = self._post(self.s1, link_url, {"name": "take2.mp4", "size": big + 1}, 200).json()
            self._post(self.s1, done_url, {"token": other["token"]}, 400)
            remove.assert_called_once_with(put_link.call_args.args[0])

            # A link for one question does not add files to another.
            audio_done = f"{MINE}attempts/{self.paper}/answers/{self.audio.id}/upload-done/"
            self._post(self.s1, audio_done, {"token": link["token"]}, 400)

            # Arrived after the paper was submitted: not kept either.
            late = self._post(self.s1, link_url, {"name": "late.mp4", "size": big}, 200).json()
            self._submit(self.s1, self.paper)
            remove.reset_mock()
            self._post(self.s1, done_url, {"token": late["token"]}, 400)
            remove.assert_called_once_with(signing.loads(late["token"], salt="exams.answer-upload")["k"])
            self._post(self.s1, link_url, {"name": "after.mp4", "size": big}, 400)
        self.assertEqual(ExamAnswerFile.objects.filter(answer__question=self.video).count(), 1)


class ReminderTests(ExamTestCase):
    def _exam(self, starts, ends, kind="MCQ", **extra):
        """Published before it starts, then the clock moves to now."""
        exam = self._ready(
            kind=kind, starts_at=(self.now + timedelta(hours=1)).isoformat(),
            ends_at=(self.now + timedelta(hours=2)).isoformat(), **extra,
        )
        Exam.objects.filter(pk=exam.pk).update(starts_at=starts, ends_at=ends, published_at=starts - timedelta(days=1))
        return exam

    def _notices(self, start):
        return sorted(
            (n.recipient.first_name, n.title) for n in Notification.objects.filter(title__startswith=start)
        )

    def test_open_now_goes_out_once_when_an_exam_starts(self):
        exam = self._exam(self.now - timedelta(minutes=3), self.now + timedelta(hours=1))
        self._start(self.s2, exam)
        self.assertEqual(send_exam_reminders(), 1)
        self.assertEqual(send_exam_reminders(), 0)  # Nobody is told twice.
        self.assertEqual(self._notices("Open now"), [("Asha", "Open now: Unit test 1")])
        body = Notification.objects.get(title__startswith="Open now").body
        self.assertTrue(body.startswith("You can start this mcq test now. It closes on "))

    def test_no_open_now_when_it_is_old_news(self):
        self._exam(self.now - timedelta(hours=2), self.now + timedelta(hours=1))
        late = self._ready()  # Published after it started: "New exam" already said so.
        self.assertLess(late.starts_at, late.published_at)
        practical = self._create(kind="PRACTICAL", practical_marks="10")
        self._publish(practical["id"])
        Exam.objects.filter(pk=practical["id"]).update(published_at=self.now - timedelta(days=1))
        send_exam_reminders()
        self.assertEqual(self._notices("Open now"), [])

    def test_closing_soon_before_a_long_exam_ends(self):
        long_one = self._exam(self.now - timedelta(days=2), self.now + timedelta(hours=2), kind="WRITTEN")
        attempt = ExamAttempt.objects.create(exam=long_one, student=self.s1, started_at=self.now)
        ExamAttempt.objects.filter(pk=attempt.pk).update(status="SUBMITTED", submitted_at=self.now)
        self._exam(self.now - timedelta(hours=1), self.now + timedelta(hours=1))  # Short: no notice.
        self.assertEqual(send_exam_reminders(), 1)
        self.assertEqual(send_exam_reminders(), 0)
        self.assertEqual(self._notices("Closing soon"), [("Banu", "Closing soon: Unit test 1")])


class MenuCountTests(ExamTestCase):
    def _count(self, student):
        return self._get(student, f"{MINE}todo/")["count"]

    def test_counts_exams_waiting_for_the_student(self):
        self.assertEqual(self._count(self.s1), 0)
        exam = self._ready()
        self._create(kind="PRACTICAL", practical_marks="10")
        self._ready(starts_at=(self.now + timedelta(hours=1)).isoformat(), ends_at=(self.now + timedelta(hours=2)).isoformat())
        self.assertEqual((self._count(self.s1), self._count(self.s3)), (1, 0))
        paper = self._start(self.s1, exam)
        self.assertEqual(self._count(self.s1), 1)  # Still writing it.
        self._submit(self.s1, paper["id"])
        self.assertEqual(self._count(self.s1), 0)

        mock = self._ready(kind="MOCK")
        self.assertEqual(self._count(self.s2), 2)
        self._submit(self.s2, self._start(self.s2, mock)["id"])
        self.assertEqual(self._count(self.s2), 1)
        self._end(exam)
        self.assertEqual(self._count(self.s2), 0)
        self.client.force_authenticate(None)
        self.assertIn(self.client.get(f"{MINE}todo/").status_code, (401, 403))

    def test_a_written_paper_whose_time_ran_out_is_not_waiting(self):
        exam = self._ready(kind="WRITTEN", questions=self._written(), duration_minutes=5)
        self._start(self.s1, exam)
        ExamAttempt.objects.filter(student=self.s1).update(started_at=timezone.now() - timedelta(minutes=30))
        self.assertEqual(self._count(self.s1), 0)
