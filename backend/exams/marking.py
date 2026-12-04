"""Handing in, marking and working out results. The only place marks are computed."""
import re
import unicodedata
from datetime import timedelta
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from django.db import transaction
from django.db.models import Q
from django.utils import timezone

from .models import ZERO, Exam, ExamAnswer, ExamAttempt, ExamQuestion

# An answer already on its way when the clock reaches zero still counts.
GRACE = timedelta(seconds=20)


NUMBER_TEXT = re.compile(r"[-+]?(\d+(\.\d*)?|\.\d+)")


def parse_number(text):
    """A typed number as a Decimal ("1,200" and " 3.5 " are fine), or None."""
    cleaned = re.sub(r"[\s,]", "", str(text or ""))
    if not cleaned or len(cleaned) > 30 or not NUMBER_TEXT.fullmatch(cleaned):
        return None
    try:
        return Decimal(cleaned)
    except InvalidOperation:
        return None


def plain_number(value):
    """Decimal("2.50") -> "2.5", Decimal("1E+2") -> "100"."""
    text = format(value.normalize(), "f")
    return "0" if text in ("-0", "") else text


def same_words(text):
    """Typed words as they are compared: capitals, extra spaces and a full stop at the end don't count."""
    return unicodedata.normalize("NFC", " ".join(str(text).split())).strip(" .").casefold()


def choice_marks(question, selected, negative_marks):
    """Full marks for exactly the right options, nothing for a blank, a cut for a wrong answer."""
    chosen = set(selected or [])
    if not chosen:
        return ZERO
    return question.marks if chosen == question.correct_ids else -negative_marks


def part_marks(question, right, parts):
    """A share of the marks: 2 of 3 blanks right gives two thirds."""
    if not parts or not right:
        return ZERO
    return (question.marks * right / parts).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def auto_marks(question, answer, negative_marks):
    """Marks for an answer the computer marks (question.is_auto)."""
    T = ExamQuestion.Type
    key = question.options or []
    if question.is_choice:
        return choice_marks(question, answer.selected, negative_marks)
    if question.type == T.BLANK:
        typed = answer.response if isinstance(answer.response, list) else []
        right = sum(
            1 for i, blank in enumerate(key)
            if i < len(typed) and isinstance(typed[i], str) and typed[i].strip()
            and same_words(typed[i]) in {same_words(a) for a in blank.get("answers", [])}
        )
        return part_marks(question, right, len(key))
    if question.type == T.MATCH:
        chosen = answer.response if isinstance(answer.response, list) else []
        right = sum(1 for i, pair in enumerate(key) if i < len(chosen) and chosen[i] == pair.get("match_id"))
        return part_marks(question, right, len(key))
    if question.type == T.ORDER:
        # Full marks only when the whole order is right.
        return question.marks if answer.selected and answer.selected == [o["id"] for o in key] else ZERO
    if question.type == T.NUMBER:
        given = parse_number(answer.text)
        if given is None or not key:
            return ZERO
        value, allowed = Decimal(key[0]["value"]), Decimal(key[0].get("tolerance") or "0")
        return question.marks if abs(given - value) <= allowed else ZERO
    raise ValueError(f"{question.type} is marked by the teacher")


def percentage_of(score, max_score):
    if not max_score:
        return ZERO
    return (score / max_score * 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def update_result(attempt):
    """Add up the answers. Waits as SUBMITTED while any written answer is unmarked."""
    answers = list(attempt.answers.select_related("question"))
    attempt.max_score = sum((q.marks for q in attempt.exam.questions.all()), ZERO)
    attempt.score = max(sum((a.marks for a in answers if a.marks is not None), ZERO), ZERO)
    if any(a.marks is None for a in answers):
        attempt.status = ExamAttempt.Status.SUBMITTED
        attempt.percentage = attempt.passed = None
    else:
        attempt.status = ExamAttempt.Status.MARKED
        attempt.percentage = percentage_of(attempt.score, attempt.max_score)
        attempt.passed = attempt.percentage >= attempt.exam.pass_percentage
    attempt.save()


def hand_in(attempt_id, when=None, auto=False):
    """Close a paper and mark its choice answers. Safe to call twice."""
    with transaction.atomic():
        attempt = ExamAttempt.objects.select_for_update().get(pk=attempt_id)
        if attempt.status != ExamAttempt.Status.IN_PROGRESS:
            return attempt
        exam = attempt.exam
        answers = {a.question_id: a for a in attempt.answers.prefetch_related("files")}
        new, marked = [], []
        for question in exam.questions.all():
            answer = answers.get(question.id)
            if answer is None:
                # Left out: nothing to mark.
                new.append(ExamAnswer(attempt=attempt, question=question, marks=ZERO))
            elif question.is_auto:
                answer.marks = auto_marks(question, answer, exam.negative_marks)
                marked.append(answer)
            elif not (answer.text.strip() or answer.files.all()):
                answer.marks = ZERO
                marked.append(answer)
        ExamAnswer.objects.bulk_create(new)
        ExamAnswer.objects.bulk_update(marked, ["marks"])
        attempt.submitted_at = when or timezone.now()
        attempt.auto_submitted = auto
        update_result(attempt)
        return attempt


def is_overdue(attempt, now):
    deadline = attempt.deadline()
    return bool(deadline and now > deadline + GRACE)


def finish_overdue(attempts):
    """Hand in papers whose time is over, with whatever was saved."""
    now = timezone.now()
    for attempt in attempts.filter(status=ExamAttempt.Status.IN_PROGRESS).filter(
        Q(exam__ends_at__isnull=False) | Q(exam__duration_minutes__isnull=False)
    ).select_related("exam"):
        if is_overdue(attempt, now):
            hand_in(attempt.pk, when=attempt.deadline(), auto=True)


def mark_written(attempt_id, marks_by_question, remarks, user):
    """Save the teacher's marks: {question id: (marks or None, feedback)}."""
    with transaction.atomic():
        attempt = ExamAttempt.objects.select_for_update().get(pk=attempt_id)
        for answer in attempt.answers.select_related("question"):
            if answer.question_id in marks_by_question and not answer.question.is_auto:
                answer.marks, answer.feedback = marks_by_question[answer.question_id]
                answer.save(update_fields=["marks", "feedback", "updated_at"])
        attempt.remarks = remarks
        attempt.marked_by = user
        attempt.marked_at = timezone.now()
        update_result(attempt)
        return attempt


def remark(exam):
    """Re-check every handed-in paper after the answer key or the pass mark changed."""
    for attempt in exam.attempts.exclude(status=ExamAttempt.Status.IN_PROGRESS):
        with transaction.atomic():
            attempt = ExamAttempt.objects.select_for_update().get(pk=attempt.pk)
            attempt.exam = exam
            if exam.is_practical:
                if attempt.percentage is not None:
                    attempt.passed = attempt.percentage >= exam.pass_percentage
                    attempt.save(update_fields=["passed"])
                continue
            for answer in attempt.answers.select_related("question"):
                if answer.question.is_auto:
                    answer.marks = auto_marks(answer.question, answer, exam.negative_marks)
                    answer.save(update_fields=["marks", "updated_at"])
            update_result(attempt)


def save_practical(exam, rows, user):
    """rows: [{"student_id", "marks" (Decimal or None), "absent", "remarks"}]. Empty rows are cleared."""
    now = timezone.now()
    with transaction.atomic():
        Exam.objects.select_for_update().get(pk=exam.pk)
        for row in rows:
            mine = ExamAttempt.objects.filter(exam=exam, student_id=row["student_id"])
            if row["marks"] is None and not row["absent"]:
                mine.delete()
                continue
            score = ZERO if row["absent"] else row["marks"]
            percentage = percentage_of(score, exam.practical_marks)
            ExamAttempt.objects.update_or_create(
                exam=exam, student_id=row["student_id"], number=1,
                defaults={
                    "status": ExamAttempt.Status.MARKED,
                    "absent": row["absent"],
                    "score": score,
                    "max_score": exam.practical_marks,
                    "percentage": percentage,
                    "passed": not row["absent"] and percentage >= exam.pass_percentage,
                    "remarks": row["remarks"],
                    "marked_by": user,
                    "marked_at": now,
                    "started_at": exam.starts_at or now,
                    "submitted_at": now,
                },
            )


def counting_attempt(attempts):
    """The try that counts: one waiting to be marked, else the best marked one, else the open one."""
    waiting = [a for a in attempts if a.status == ExamAttempt.Status.SUBMITTED]
    if waiting:
        return waiting[0]
    marked = [a for a in attempts if a.status == ExamAttempt.Status.MARKED]
    if marked:
        return max(marked, key=lambda a: (a.score, -a.number))
    return attempts[0] if attempts else None


def result_visible(attempt):
    """Students see marks once the paper is marked and the results are out."""
    exam = attempt.exam
    return attempt.status == ExamAttempt.Status.MARKED and bool(exam.instant_results or exam.results_published_at)


def review_visible(attempt, now):
    """Marks per question: only with the result, and never while others may still be writing."""
    exam = attempt.exam
    return result_visible(attempt) and (exam.is_mock or exam.phase(now) == Exam.Phase.ENDED)


def answers_visible(attempt, now):
    """The right answers: as above, when the teacher chose to show them."""
    return attempt.exam.show_answers and review_visible(attempt, now)
