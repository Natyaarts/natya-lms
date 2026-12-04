"""Student side: see exams, write them, see results."""
from django.db import IntegrityError, transaction
from django.db.models import Prefetch
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from courses.models import LiveBatch
from courses.services.course_pause import PAUSED_CODE, PAUSED_MESSAGE, paused_course_ids

from . import payloads
from .access import exams_of_student, is_exam_student
from .marking import counting_attempt, finish_overdue, hand_in, is_overdue, result_visible
from .models import Exam, ExamAnswer, ExamAnswerFile, ExamAttempt, ExamQuestion
from .validators import ANSWER_TYPES, MAX_ANSWER_BYTES, MAX_FILES_PER_ANSWER, check_file

WITH_QUESTIONS = Prefetch('questions', queryset=ExamQuestion.objects.order_by('order', 'id'))
MAX_TEXT = 20000
TIME_OVER = "Time is over. Your saved answers were submitted."


def _student_exam(exam, attempts, classes, now):
    """One exam as its student sees it, with their own tries."""
    data = payloads._base(exam, now)
    phase = data["phase"]
    data["classes"] = classes
    active = next((a for a in attempts if a.status == ExamAttempt.Status.IN_PROGRESS), None)
    best = counting_attempt(attempts)
    shown = best if best and result_visible(best) else None
    tries_left = exam.max_attempts == 0 or len(attempts) < exam.max_attempts
    data.update({
        "tries_used": len(attempts),
        "active_attempt_id": active.id if active else None,
        "can_start": bool(
            # No class left: they were removed, and only keep seeing their own result.
            classes and not exam.is_practical and phase == Exam.Phase.OPEN and (active or tries_left)
        ),
        "result": payloads.result_summary(shown) if shown else None,
        "my_state": _my_state(exam, phase, active, best, shown),
    })
    return data


def _my_state(exam, phase, active, best, shown):
    if active:
        return "WRITING"
    if shown:
        return "RESULT"
    if best:
        # A practical's marks exist before results are given out: nothing to show yet.
        return "WAITING" if exam.is_practical else "HANDED_IN"
    if phase == Exam.Phase.ENDED:
        return "WAITING" if exam.is_practical else "MISSED"
    return "NOT_STARTED"


class StudentView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def my_classes(self, exams):
        """{exam id: the student's own course names in that exam}."""
        mine = {}
        for exam_id, title in (
            LiveBatch.exams.through.objects.filter(
                exam__in=exams, livebatch__students__student=self.request.user
            ).values_list('exam_id', 'livebatch__course__title').distinct()
        ):
            mine.setdefault(exam_id, []).append(title)
        return {k: sorted(v) for k, v in mine.items()}

    def my_exam(self, pk):
        exam = exams_of_student(self.request.user).prefetch_related(WITH_QUESTIONS).filter(pk=pk).first()
        if exam is None:
            paused = paused_course_ids(self.request.user)
            if paused and Exam.objects.filter(
                pk=pk, status=Exam.Status.PUBLISHED, batches__course_id__in=paused,
                batches__students__student=self.request.user,
            ).exists():
                raise PermissionDenied({"detail": PAUSED_MESSAGE, "code": PAUSED_CODE})
            exam = get_object_or_404(Exam.objects.none(), pk=pk)
        return exam

    def my_attempts(self, exams):
        mine = ExamAttempt.objects.filter(student=self.request.user, exam__in=exams)
        finish_overdue(mine)
        by_exam = {}
        for a in mine.select_related('exam').order_by('number'):
            by_exam.setdefault(a.exam_id, []).append(a)
        return by_exam

    def my_attempt(self, pk):
        """The student's own paper. A writing paper also needs them to still be in the class."""
        finish_overdue(ExamAttempt.objects.filter(pk=pk, student=self.request.user))
        attempt = get_object_or_404(
            ExamAttempt.objects.select_related('exam').prefetch_related(
                Prefetch('exam__questions', queryset=ExamQuestion.objects.order_by('order', 'id'))
            ),
            pk=pk, student=self.request.user,
        )
        self.my_exam(attempt.exam_id)
        if attempt.status == ExamAttempt.Status.IN_PROGRESS and not is_exam_student(self.request.user, attempt.exam):
            raise PermissionDenied("You are no longer in this class. Please contact the academy.")
        return attempt

    def paper(self, attempt):
        if attempt.status == ExamAttempt.Status.IN_PROGRESS:
            return Response(payloads.writing_paper(attempt, self.request))
        return Response(payloads.finished_paper(attempt, self.request))


class MyExamsView(StudentView):
    def get(self, request):
        now = timezone.now()
        exams = list(exams_of_student(request.user).prefetch_related(WITH_QUESTIONS).order_by('starts_at', 'id'))
        attempts, classes = self.my_attempts(exams), self.my_classes(exams)
        return Response([
            _student_exam(e, attempts.get(e.id, []), classes.get(e.id, []), now) for e in exams
        ])


class MyExamView(StudentView):
    def get(self, request, pk):
        exam = self.my_exam(pk)
        tries = self.my_attempts([exam]).get(exam.id, [])
        data = _student_exam(exam, tries, self.my_classes([exam]).get(exam.id, []), timezone.now())
        data["tries"] = [
            {
                "attempt_id": a.id,
                "number": a.number,
                "status": a.status if a.status == ExamAttempt.Status.IN_PROGRESS or result_visible(a)
                else ExamAttempt.Status.SUBMITTED,
                "submitted_at": a.submitted_at,
                "result": payloads.result_summary(a) if result_visible(a) else None,
            }
            for a in tries if not exam.is_practical
        ]
        return Response(data)


class StartExamView(StudentView):
    def post(self, request, pk):
        exam = self.my_exam(pk)
        if exam.is_practical:
            raise ValidationError({"detail": "This exam is taken live with your teacher."})
        if not is_exam_student(request.user, exam):
            raise PermissionDenied("You are no longer in this class. Please contact the academy.")
        tries = self.my_attempts([exam]).get(exam.id, [])
        active = next((a for a in tries if a.status == ExamAttempt.Status.IN_PROGRESS), None)
        if active:
            return self.paper(self.my_attempt(active.id))
        now = timezone.now()
        number = max((a.number for a in tries), default=0) + 1
        try:
            with transaction.atomic():
                # A teacher changing this exam holds the same lock (see TeacherView.lock).
                exam = Exam.objects.select_for_update().get(pk=exam.pk)
                phase = exam.phase(now)
                if phase == Exam.Phase.UPCOMING:
                    raise ValidationError({"detail": "This exam has not started yet."})
                if phase != Exam.Phase.OPEN:
                    raise ValidationError({"detail": "This exam is over."})
                if exam.max_attempts and len(tries) >= exam.max_attempts:
                    raise ValidationError({"detail": "You have already taken this exam."})
                if not exam.questions.exists():
                    raise ValidationError({"detail": "This exam has no questions yet."})
                attempt = ExamAttempt.objects.create(
                    exam=exam, student=request.user, number=number, started_at=now
                )
        except IntegrityError:
            # Pressed Start twice: carry on with the paper that was opened first.
            attempt = get_object_or_404(
                ExamAttempt, exam=exam, student=request.user, status=ExamAttempt.Status.IN_PROGRESS
            )
        response = self.paper(self.my_attempt(attempt.id))
        response.status_code = status.HTTP_201_CREATED
        return response


class AttemptView(StudentView):
    def get(self, request, pk):
        return self.paper(self.my_attempt(pk))


class AttemptTimeView(StudentView):
    """Asked now and then while writing: the teacher may have given more time, or ended it."""

    def get(self, request, pk):
        return Response(payloads.clock(self.my_attempt(pk)))


class AnswerView(StudentView):
    """Saves one answer while the student writes."""

    def open_paper(self, pk):
        attempt = self.my_attempt(pk)
        if attempt.status != ExamAttempt.Status.IN_PROGRESS:
            raise ValidationError({
                "detail": TIME_OVER if attempt.auto_submitted else "This paper was already submitted.",
                "code": "handed_in",
            })
        return attempt

    def locked_answer(self, attempt, question):
        """Inside a transaction: the answer row, unless the paper was handed in meanwhile."""
        current = ExamAttempt.objects.select_for_update().get(pk=attempt.pk)
        if current.status != ExamAttempt.Status.IN_PROGRESS or is_overdue(attempt, timezone.now()):
            raise ValidationError({"detail": TIME_OVER, "code": "handed_in"})
        return ExamAnswer.objects.get_or_create(attempt=current, question=question)[0]

    def put(self, request, pk, question_id):
        attempt = self.open_paper(pk)
        question = get_object_or_404(ExamQuestion, pk=question_id, exam=attempt.exam)
        selected, text = [], ""
        if question.is_choice:
            selected = request.data.get('selected')
            allowed = {o["id"] for o in question.options}
            if not isinstance(selected, list) or not all(type(i) is int and i in allowed for i in selected):
                raise ValidationError({"detail": "Please choose from the given options."})
            selected = sorted(set(selected))
            if question.type == ExamQuestion.Type.SINGLE and len(selected) > 1:
                raise ValidationError({"detail": "Choose only one option."})
        elif question.type == ExamQuestion.Type.FILE:
            raise ValidationError({"detail": "Upload a photo or PDF for this question."})
        else:
            text = request.data.get('text')
            if not isinstance(text, str) or len(text) > MAX_TEXT:
                raise ValidationError({"detail": f"An answer can have up to {MAX_TEXT} letters."})
        with transaction.atomic():
            answer = self.locked_answer(attempt, question)
            answer.selected, answer.text = selected, text
            answer.save(update_fields=['selected', 'text', 'updated_at'])
        return Response(payloads.clock(attempt))


class AnswerFilesView(AnswerView):
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk, question_id):
        attempt = self.open_paper(pk)
        question = get_object_or_404(
            ExamQuestion, pk=question_id, exam=attempt.exam,
            type__in=[ExamQuestion.Type.FILE, ExamQuestion.Type.LONG],
        )
        file = request.FILES.get('file')
        check_file(file, ANSWER_TYPES, MAX_ANSWER_BYTES)
        with transaction.atomic():
            answer = self.locked_answer(attempt, question)
            if answer.files.count() >= MAX_FILES_PER_ANSWER:
                raise ValidationError({"detail": f"You can add up to {MAX_FILES_PER_ANSWER} files."})
            ExamAnswerFile.objects.create(answer=answer, file=file, name=file.name[:255], size=file.size)
        return Response({"files": payloads._files(answer, request)}, status=status.HTTP_201_CREATED)


class AnswerFileView(AnswerView):
    def delete(self, request, pk, file_id):
        attempt = self.open_paper(pk)
        item = get_object_or_404(ExamAnswerFile, pk=file_id, answer__attempt=attempt)
        with transaction.atomic():
            answer = self.locked_answer(attempt, item.answer.question)
            item.delete()
        return Response({"files": payloads._files(answer, request)})


class SubmitAttemptView(StudentView):
    def post(self, request, pk):
        attempt = self.my_attempt(pk)
        if attempt.status == ExamAttempt.Status.IN_PROGRESS:
            hand_in(attempt.pk)
            attempt = self.my_attempt(pk)
        return self.paper(attempt)
