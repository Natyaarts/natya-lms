"""Student side: see exams, write them, see results."""
from django.conf import settings
from django.core import signing
from django.db import IntegrityError, transaction
from django.db.models import Prefetch, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from courses.models import LiveBatch
from courses.services.course_pause import PAUSED_CODE, PAUSED_MESSAGE, paused_course_ids

from . import payloads, storage
from .access import exams_of_student, is_exam_student
from .marking import counting_attempt, finish_overdue, hand_in, is_overdue, parse_number, result_visible
from .models import Exam, ExamAnswer, ExamAnswerFile, ExamAttempt, ExamQuestion, answer_file_path
from .validators import (
    MAX_FORM_BYTES, check_file, check_name_and_size, content_type, extension, looks_like_media, rules_for, size_text,
)

WITH_QUESTIONS = Prefetch('questions', queryset=ExamQuestion.objects.order_by('order', 'id'))
MAX_TEXT = 20000
MAX_BLANK = 200
MAX_NUMBER = 40
TIME_OVER = "Time is over. Your saved answers were submitted."
UPLOAD_SALT = "exams.answer-upload"
# The link to send the file lasts PUT_LINK_SECONDS; a big file may take a while after that to arrive.
UPLOAD_CHECK_SECONDS = storage.PUT_LINK_SECONDS + 3 * 60 * 60
UPLOAD_AGAIN = "This upload could not be checked. Please upload the file again."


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


class MyExamsTodoView(StudentView):
    """How many exams wait for the student right now: open, and not taken yet (or being written)."""

    def get(self, request):
        now = timezone.now()
        open_now = (
            exams_of_student(request.user).exclude(kind__in=Exam.LIVE_KINDS)
            .filter(starts_at__lte=now).filter(Q(ends_at__isnull=True) | Q(ends_at__gt=now))
        )
        mine = ExamAttempt.objects.filter(student=request.user, exam__in=open_now)
        finish_overdue(mine)
        tried = set(mine.values_list('exam_id', flat=True))
        writing = set(mine.filter(status=ExamAttempt.Status.IN_PROGRESS).values_list('exam_id', flat=True))
        waiting = set(open_now.values_list('pk', flat=True)) - tried
        return Response({"count": len(waiting | writing)})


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
        selected, text, response = read_answer(question, request.data)
        with transaction.atomic():
            answer = self.locked_answer(attempt, question)
            answer.selected, answer.text, answer.response = selected, text, response
            answer.save(update_fields=['selected', 'text', 'response', 'updated_at'])
        return Response(payloads.clock(attempt))


def read_answer(question, data):
    """(selected, text, response) to save for this question, from what the student sent."""
    T = ExamQuestion.Type
    selected, text, response = [], "", []
    if question.is_choice:
        selected = data.get('selected')
        allowed = {o["id"] for o in question.options}
        if not isinstance(selected, list) or not all(type(i) is int and i in allowed for i in selected):
            raise ValidationError({"detail": "Please choose from the given options."})
        selected = sorted(set(selected))
        if question.type == T.SINGLE and len(selected) > 1:
            raise ValidationError({"detail": "Choose only one option."})
    elif question.type == T.ORDER:
        # Every item, in the student's order (or nothing, to clear the answer).
        selected = data.get('selected')
        items = sorted(o["id"] for o in question.options)
        if not isinstance(selected, list) or not all(type(i) is int for i in selected) or (
            selected and sorted(selected) != items
        ):
            raise ValidationError({"detail": "Please put all the items in order."})
    elif question.type == T.BLANK:
        response = data.get('response')
        if not isinstance(response, list) or len(response) not in (0, len(question.options)) or not all(
            isinstance(r, str) and len(r) <= MAX_BLANK for r in response
        ):
            raise ValidationError({"detail": f"Please fill in the blanks (up to {MAX_BLANK} letters each)."})
        if not any(r.strip() for r in response):
            response = []
    elif question.type == T.MATCH:
        response = data.get('response')
        allowed = {o["match_id"] for o in question.options}
        if not isinstance(response, list) or len(response) not in (0, len(question.options)) or not all(
            r is None or (type(r) is int and r in allowed) for r in response
        ):
            raise ValidationError({"detail": "Please choose from the given answers."})
        if all(r is None for r in response):
            response = []
    elif question.type == T.NUMBER:
        text = data.get('text')
        if not isinstance(text, str) or len(text) > MAX_NUMBER or (text.strip() and parse_number(text) is None):
            raise ValidationError({"detail": "Type a number, like 12 or 3.5."})
    elif question.type == T.FILE:
        raise ValidationError({"detail": "Upload a photo or PDF for this question."})
    elif question.type in ExamQuestion.MEDIA_TYPES:
        raise ValidationError({"detail": "Record or upload your answer for this question."})
    else:
        text = data.get('text')
        if not isinstance(text, str) or len(text) > MAX_TEXT:
            raise ValidationError({"detail": f"An answer can have up to {MAX_TEXT} letters."})
    return selected, text, response


def files_limit(rules):
    what = "recordings" if rules.media else "files"
    return ValidationError({"detail": f"You can add up to {rules.max_files} {what}."})


class AnswerFilesView(AnswerView):
    """Photos and PDFs, and recordings up to MAX_FORM_BYTES. Bigger recordings: AnswerUploadLinkView."""
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, pk, question_id):
        attempt = self.open_paper(pk)
        question = get_object_or_404(
            ExamQuestion, pk=question_id, exam=attempt.exam, type__in=ExamQuestion.FILE_TYPES,
        )
        rules = rules_for(question.type)
        file = request.FILES.get('file')
        check_file(file, rules.types, min(rules.max_bytes, MAX_FORM_BYTES))
        with transaction.atomic():
            answer = self.locked_answer(attempt, question)
            if answer.files.count() >= rules.max_files:
                raise files_limit(rules)
            ExamAnswerFile.objects.create(answer=answer, file=file, name=file.name[:255], size=file.size)
        return Response({"files": payloads._files(answer, request)}, status=status.HTTP_201_CREATED)


class AnswerUploadLinkView(AnswerView):
    """
    A big recording: a link to send it straight to file storage, then upload-done.
    Only where files are kept in S3; elsewhere recordings are limited to MAX_FORM_BYTES.
    """

    def post(self, request, pk, question_id):
        attempt = self.open_paper(pk)
        question = get_object_or_404(
            ExamQuestion, pk=question_id, exam=attempt.exam, type__in=ExamQuestion.MEDIA_TYPES,
        )
        rules = rules_for(question.type)
        name = str(request.data.get('name') or '').strip()[:255]
        size = request.data.get('size')
        check_name_and_size(name, size, rules.types, rules.max_bytes)
        if not settings.AWS_S3_ENABLED:
            raise ValidationError({"detail": f"Files over {size_text(MAX_FORM_BYTES)} cannot be uploaded here."})
        if ExamAnswerFile.objects.filter(answer__attempt=attempt, answer__question=question).count() >= rules.max_files:
            raise files_limit(rules)
        key = answer_file_path(None, name)
        kind = content_type(name, question.type)
        token = signing.dumps({"a": attempt.id, "q": question.id, "k": key, "n": name, "s": size}, salt=UPLOAD_SALT)
        return Response({"url": storage.put_link(key, kind), "content_type": kind, "token": token})


class AnswerUploadDoneView(AnswerView):
    """The website has sent a big recording to file storage: check it, and add it to the answer."""

    def post(self, request, pk, question_id):
        try:
            sent = signing.loads(str(request.data.get('token') or ''), salt=UPLOAD_SALT, max_age=UPLOAD_CHECK_SECONDS)
        except signing.BadSignature:
            raise ValidationError({"detail": UPLOAD_AGAIN})
        if sent.get("a") != pk or sent.get("q") != question_id:
            raise ValidationError({"detail": UPLOAD_AGAIN})
        key = sent["k"]
        try:
            attempt = self.open_paper(pk)
        except ValidationError:
            # Submitted (or time over) while the file was on its way: it is not kept.
            self.drop(key)
            raise
        question = get_object_or_404(
            ExamQuestion, pk=question_id, exam=attempt.exam, type__in=ExamQuestion.MEDIA_TYPES,
        )
        rules = rules_for(question.type)
        already = ExamAnswerFile.objects.filter(answer__attempt=attempt, answer__question=question, file=key).first()
        if already:
            # Asked twice (the reply was lost): it is there.
            return Response({"files": payloads._files(already.answer, request)}, status=status.HTTP_201_CREATED)
        size, start = storage.arrived(key)
        if size is None:
            raise ValidationError({"detail": "The file did not arrive. Please upload it again."})
        if size != sent["s"] or size > rules.max_bytes or not looks_like_media(start, extension(key)):
            self.drop(key)
            raise ValidationError({"detail": "This file could not be read. Please choose another one."})
        try:
            with transaction.atomic():
                answer = self.locked_answer(attempt, question)
                if answer.files.count() >= rules.max_files:
                    raise files_limit(rules)
                ExamAnswerFile.objects.create(answer=answer, file=key, name=sent["n"], size=size)
        except ValidationError:
            self.drop(key)
            raise
        return Response({"files": payloads._files(answer, request)}, status=status.HTTP_201_CREATED)

    @staticmethod
    def drop(key):
        """Takes the file out of storage, unless an answer already has it."""
        if not ExamAnswerFile.objects.filter(file=key).exists():
            storage.remove(key)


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
