"""What the website and app receive. Students never get a right answer before their result."""
import random

from django.conf import settings
from django.utils import timezone

from .access import class_labels, display_name
from .marking import answers_visible, result_visible, review_visible
from .models import ZERO, ExamAttempt, ExamQuestion


# Links to files are private and end by themselves; these last for a long exam or an evening of marking.
LINK_SECONDS = 6 * 60 * 60


def media_url(file, request):
    if not file:
        return None
    url = file.storage.url(file.name, expire=LINK_SECONDS) if settings.AWS_S3_ENABLED else file.url
    return request.build_absolute_uri(url)


def exam_totals(exam):
    """(number of questions, total marks). Uses prefetched questions when there are any."""
    if exam.is_practical:
        return 0, exam.practical_marks
    questions = list(exam.questions.all())
    return len(questions), sum((q.marks for q in questions), ZERO)


def _base(exam, now):
    question_count, total_marks = exam_totals(exam)
    return {
        "id": exam.id,
        "title": exam.title,
        "kind": exam.kind,
        "kind_label": exam.get_kind_display(),
        "phase": exam.phase(now),
        "instructions": exam.instructions,
        "starts_at": exam.starts_at,
        "ends_at": exam.ends_at,
        "duration_minutes": exam.duration_minutes,
        "max_attempts": exam.max_attempts,
        "pass_percentage": exam.pass_percentage,
        "negative_marks": exam.negative_marks,
        "question_count": question_count,
        "total_marks": total_marks,
    }


def teacher_exam(exam, now, labels=None):
    batches = list(exam.batches.all())
    labels = labels or class_labels(batches)
    return {
        **_base(exam, now),
        "status": exam.status,
        "classes": [{"id": b.id, "label": labels[b.id]} for b in sorted(batches, key=lambda b: labels[b.id].lower())],
        "practical_marks": exam.practical_marks,
        "shuffle_questions": exam.shuffle_questions,
        "show_answers": exam.show_answers,
        "instant_results": exam.instant_results,
        "published_at": exam.published_at,
        "results_published_at": exam.results_published_at,
        "created_by_name": display_name(exam.created_by) if exam.created_by else "",
    }


def shuffled(items, seed, question_id, never=None):
    """
    The same order every time this paper is opened, different from paper to paper. `never`:
    the order the items must not come in (the right order of a Put-in-order question).
    """
    items = list(items)
    random.Random(f"exam-question-{seed}-{question_id}").shuffle(items)
    if never is not None and len(items) > 1 and [i["id"] for i in items] == never:
        items = items[1:] + items[:1]
    return items


def question(q, request, key=False, seed=None):
    """
    key: with the right answers (teachers, and students once their result shows them).
    seed: the paper's id. Items to match or put in order are mixed up differently for each paper.
    """
    T = ExamQuestion.Type
    stored = q.options or []
    data = {
        "id": q.id,
        "type": q.type,
        "text": q.text,
        "marks": q.marks,
        "image_url": media_url(q.image, request),
        "options": [],
    }
    if q.is_choice:
        data["options"] = [{"id": o["id"], "text": o["text"]} for o in stored]
        if key:
            for option, o in zip(data["options"], stored):
                option["correct"] = bool(o.get("correct"))
    elif q.type == T.BLANK:
        # How many blanks there are, and nothing else.
        data["options"] = [{"id": o["id"], **({"answers": o["answers"]} if key else {})} for o in stored]
    elif q.type == T.MATCH:
        data["options"] = [
            {"id": o["id"], "text": o["text"], **({"match": o["match"], "match_id": o["match_id"]} if key else {})}
            for o in stored
        ]
        choices = [{"id": o["match_id"], "text": o["match"]} for o in stored]
        data["choices"] = sorted(choices, key=lambda c: c["id"]) if seed is None else shuffled(choices, seed, q.id)
    elif q.type == T.ORDER:
        items = [{"id": o["id"], "text": o["text"]} for o in stored]
        # The stored order is the right order.
        data["options"] = items if key else shuffled(items, seed, q.id, never=[o["id"] for o in stored])
    elif q.type == T.NUMBER and key:
        data["options"] = [dict(o) for o in stored]
    if key:
        data["explanation"] = q.explanation
    return data


def _files(answer, request):
    return [
        {"id": f.id, "name": f.name, "size": f.size, "url": media_url(f.file, request)}
        for f in answer.files.all()
    ]


def _answers(attempt):
    return {a.question_id: a for a in attempt.answers.prefetch_related("files")}


def _given(answer, request, marks=False):
    data = {"selected": [], "text": "", "response": [], "files": []}
    if answer:
        data = {
            "selected": answer.selected,
            "text": answer.text,
            "response": answer.response or [],
            "files": _files(answer, request),
        }
    if marks:
        data["marks"] = answer.marks if answer else None
        data["feedback"] = answer.feedback if answer else ""
    return data


def _ordered_questions(attempt):
    questions = list(attempt.exam.questions.all())
    if attempt.exam.shuffle_questions:
        # The same order every time this paper is opened.
        random.Random(f"exam-attempt-{attempt.id}").shuffle(questions)
    return questions


def clock(attempt):
    """When this paper has to be in, with the server's own time (phones' clocks can be wrong)."""
    return {"status": attempt.status, "deadline": attempt.deadline(), "server_now": timezone.now()}


def writing_paper(attempt, request):
    """A paper being written."""
    answers = _answers(attempt)
    return {
        "id": attempt.id,
        "exam": _base(attempt.exam, timezone.now()),
        **clock(attempt),
        "questions": [
            {**question(q, request, seed=attempt.id), "answer": _given(answers.get(q.id), request)}
            for q in _ordered_questions(attempt)
        ],
    }


def result_summary(attempt):
    return {
        "attempt_id": attempt.id,
        "score": attempt.score,
        "max_score": attempt.max_score,
        "percentage": attempt.percentage,
        "passed": attempt.passed,
        "absent": attempt.absent,
        "remarks": attempt.remarks,
    }


def finished_paper(attempt, request):
    """A handed-in paper, as its student may see it right now."""
    now = timezone.now()
    ready = result_visible(attempt)
    data = {
        "id": attempt.id,
        "status": ExamAttempt.Status.MARKED if ready else ExamAttempt.Status.SUBMITTED,
        "exam": _base(attempt.exam, now),
        "submitted_at": attempt.submitted_at,
        "auto_submitted": attempt.auto_submitted,
        "result": result_summary(attempt) if ready else None,
        "questions": [],
    }
    if review_visible(attempt, now):
        answers = _answers(attempt)
        key = answers_visible(attempt, now)
        data["questions"] = [
            {**question(q, request, key=key, seed=attempt.id), "answer": _given(answers.get(q.id), request, marks=True)}
            for q in _ordered_questions(attempt)
        ]
    return data


def marking_paper(attempt, request):
    """A paper as its teacher sees it, with the answer key."""
    answers = _answers(attempt)
    return {
        "id": attempt.id,
        "exam_id": attempt.exam_id,
        "exam_title": attempt.exam.title,
        "student": {"id": attempt.student_id, "name": display_name(attempt.student)},
        "number": attempt.number,
        "status": attempt.status,
        "started_at": attempt.started_at,
        "submitted_at": attempt.submitted_at,
        "auto_submitted": attempt.auto_submitted,
        "score": attempt.score,
        "max_score": attempt.max_score,
        "percentage": attempt.percentage,
        "passed": attempt.passed,
        "remarks": attempt.remarks,
        "questions": [
            {**question(q, request, key=True), "answer": _given(answers.get(q.id), request, marks=True)}
            for q in attempt.exam.questions.all()
        ],
    }
