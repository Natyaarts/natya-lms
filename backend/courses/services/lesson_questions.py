"""
Questions a student answers after watching a recorded-course video.

Rules (the server decides all of them; the page and the app only show the result):
  - Only RECORDED courses use this. Videos of live courses keep the old behaviour.
  - A video is complete once the student has watched it (reached WATCHED_SHARE of
    its length at least once) and answered every one of its questions correctly.
    A video without questions only needs to be watched.
  - A wrong answer returns the question's hint and the part of the video to watch
    again. There is no limit on tries.
  - A video that is already complete stays complete, also when questions are added
    to it later.
  - The right answers are never sent to a student who has not found them.
"""
from django.db import transaction
from django.utils import timezone

from courses.models import Course, LessonProgress, LessonQuestion, LessonQuestionAnswer

WATCHED_SHARE = 0.9


class QuestionError(Exception):
    """A request a student can put right; `code` lets the page react to it."""

    def __init__(self, message, code):
        super().__init__(message)
        self.message = message
        self.code = code


def uses_questions(lesson):
    return lesson.module.course.course_type == Course.CourseType.RECORDED


def reached_end(position, duration):
    return bool(duration and duration > 0 and (position or 0) >= duration * WATCHED_SHARE)


def has_watched(progress):
    return bool(progress and (
        progress.watched or progress.completed
        or reached_end(progress.last_watched_position, progress.video_duration)
    ))


def _questions(lesson):
    return list(lesson.questions.prefetch_related('options'))


def _answers(lesson, user):
    return {a.question_id: a for a in LessonQuestionAnswer.objects.filter(question__lesson=lesson, student=user)}


def has_open_questions(lesson, user):
    """True while the student still has a question of this video to answer correctly."""
    if not uses_questions(lesson):
        return False
    answered = LessonQuestionAnswer.objects.filter(
        question__lesson=lesson, student=user, is_correct=True,
    ).values('question_id')
    return LessonQuestion.objects.filter(lesson=lesson).exclude(id__in=answered).exists()


def _question_for_student(question, answer):
    options = list(question.options.all())
    correct = bool(answer and answer.is_correct)
    wrong_now = bool(answer and not answer.is_correct)
    return {
        'id': question.id,
        'text': question.text,
        'choose_many': sum(1 for o in options if o.is_correct) > 1,
        'options': [{'id': o.id, 'text': o.text} for o in options],
        'correct': correct,
        'selected': answer.selected if answer else [],
        # Only after a wrong answer: the hint and the part of the video to watch again.
        'help': {
            'hint': question.hint,
            'watch_from': question.watch_from,
            'watch_to': question.watch_to,
        } if wrong_now else None,
    }


def student_state(lesson, user):
    progress = LessonProgress.objects.filter(user=user, lesson=lesson).first()
    completed = bool(progress and progress.completed)
    watched = has_watched(progress)
    questions = _questions(lesson) if uses_questions(lesson) else []
    answers = _answers(lesson, user) if questions else {}
    left = sum(1 for q in questions if not (q.id in answers and answers[q.id].is_correct))
    return {
        'lesson': lesson.id,
        'enabled': uses_questions(lesson),
        'watched': watched,
        'completed': completed,
        'question_count': len(questions),
        'questions_left': 0 if completed else left,
        # The questions appear only once the video has been watched.
        'questions': [_question_for_student(q, answers.get(q.id)) for q in questions] if watched and not completed else [],
    }


def _complete(lesson, user):
    with transaction.atomic():
        progress, _ = LessonProgress.objects.select_for_update().get_or_create(user=user, lesson=lesson)
        if not progress.completed:
            progress.completed = True
            progress.watched = True
            progress.completed_at = timezone.now()
            progress.save()
    # Same trigger as the progress endpoint; it never raises.
    from courses.services.certificates import maybe_issue_certificate_and_notify
    maybe_issue_certificate_and_notify(lesson.module.course, user)


def _require_watched(lesson, user):
    progress = LessonProgress.objects.filter(user=user, lesson=lesson).first()
    if not has_watched(progress):
        raise QuestionError("Please watch the video to the end first.", 'not_watched')
    return progress


def complete_lesson(lesson, user):
    """The "Complete" button."""
    progress = _require_watched(lesson, user)
    if not progress.completed:
        if has_open_questions(lesson, user):
            raise QuestionError("Answer the questions correctly to complete this video.", 'questions_left')
        _complete(lesson, user)
    return student_state(lesson, user)


def answer_question(lesson, user, question_id, option_ids):
    """Checks one answer. The last correct answer completes the video. Returns (correct, state)."""
    if not uses_questions(lesson):
        raise QuestionError("This video has no questions.", 'no_questions')
    _require_watched(lesson, user)
    question = LessonQuestion.objects.prefetch_related('options').filter(lesson=lesson, pk=question_id).first()
    if question is None:
        raise QuestionError("This question was changed. Please reload the page.", 'question_changed')

    options = {o.id: o.is_correct for o in question.options.all()}
    if not isinstance(option_ids, list) or any(isinstance(i, bool) or not isinstance(i, int) for i in option_ids):
        raise QuestionError("Choose an answer.", 'choose_answer')
    chosen = set(option_ids)
    if not chosen:
        raise QuestionError("Choose an answer.", 'choose_answer')
    if not chosen <= set(options):
        raise QuestionError("This question was changed. Please reload the page.", 'question_changed')
    correct = chosen == {oid for oid, right in options.items() if right}

    with transaction.atomic():
        answer, _ = LessonQuestionAnswer.objects.select_for_update().get_or_create(question=question, student=user)
        if answer.is_correct:
            correct = True  # already answered (a second tap or another device): keep it
        else:
            answer.selected = sorted(chosen)
            answer.is_correct = correct
            if not correct:
                answer.wrong_tries += 1
            answer.save()

    if correct and not has_open_questions(lesson, user):
        _complete(lesson, user)
    return correct, student_state(lesson, user)
