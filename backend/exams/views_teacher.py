"""Teacher side: set exams, add questions, mark papers, give out results."""
from django.db import transaction
from django.db.models import Count, Max, Prefetch, Q
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.response import Response
from rest_framework.views import APIView

from courses.models import LiveBatch

from . import payloads
from .access import (
    can_manage, class_labels, class_rows, conducted_exams, display_name, is_exam_admin, marking_batch_ids,
    students_by_exam, students_map, taught_batches, visible_attempts,
)
from .marking import counting_attempt, finish_overdue, mark_written, remark, save_practical
from .models import Exam, ExamAttempt, ExamQuestion
from .serializers import (
    MAX_QUESTIONS, ExamInputSerializer, MarksInputSerializer, PracticalRowSerializer, QuestionInputSerializer,
    publish_problem,
)
from .tasks import notify_later
from .validators import IMAGE_TYPES, MAX_IMAGE_BYTES, check_file

QUESTION_ORDER = Prefetch('questions', queryset=ExamQuestion.objects.order_by('order', 'id'))


class ConductsExams(permissions.IsAuthenticated):
    """Admins, teachers, and anyone who takes a class."""
    message = "Only teachers can use this page."

    def has_permission(self, request, view):
        if not super().has_permission(request, view):
            return False
        user = request.user
        return is_exam_admin(user) or user.is_teacher or taught_batches(user).exists()


class TeacherView(APIView):
    permission_classes = [ConductsExams]

    def exam(self, pk, manage=False):
        exam = get_object_or_404(
            conducted_exams(self.request.user).select_related('created_by')
            .prefetch_related(QUESTION_ORDER, 'batches__course'),
            pk=pk,
        )
        if manage and not can_manage(self.request.user, exam):
            raise PermissionDenied("You can only change exams where you teach every class.")
        return exam

    @staticmethod
    def lock(exam):
        """Inside a transaction: nobody can start while a change is saved. True if someone already has."""
        Exam.objects.select_for_update().get(pk=exam.pk)
        return exam.attempts.exists()

    def exam_response(self, pk, code=status.HTTP_200_OK):
        exam = self.exam(pk)
        data = payloads.teacher_exam(exam, timezone.now())
        data.update(exam_counts([exam], self.request.user)[exam.id])
        data["can_manage"] = can_manage(self.request.user, exam)
        data["questions"] = [payloads.question(q, self.request, key=True) for q in exam.questions.all()]
        return Response(data, status=code)


def exam_counts(exams, user):
    """{exam id: how many students, started, handed in, to mark}."""
    finish_overdue(ExamAttempt.objects.filter(exam__in=exams))
    batch_ids = None if is_exam_admin(user) else set(taught_batches(user).values_list("pk", flat=True))
    students = students_by_exam(exams, batch_ids)
    papers = {}
    for exam_id, student_id, state in ExamAttempt.objects.filter(exam__in=exams).order_by().values_list(
        "exam_id", "student_id", "status"
    ):
        papers.setdefault(exam_id, []).append((student_id, state))
    counts = {}
    for exam in exams:
        mine = papers.get(exam.id, [])
        if batch_ids is not None and not set(b.id for b in exam.batches.all()) <= batch_ids:
            mine = [(s, st) for s, st in mine if s in students[exam.id]]
        handed_in = {s for s, st in mine if st != ExamAttempt.Status.IN_PROGRESS}
        counts[exam.id] = {
            "student_count": len(set(students[exam.id]) | {s for s, _ in mine}),
            "started_count": len({s for s, _ in mine}),
            "handed_in_count": len(handed_in),
            "to_mark_count": sum(st == ExamAttempt.Status.SUBMITTED for _, st in mine),
        }
    return counts


class ExamPagination(PageNumberPagination):
    page_size = 20


class ExamClassesView(TeacherView):
    """The classes this teacher can set an exam for."""

    def get(self, request):
        exam_id = request.query_params.get('exam')
        keep = ()
        if exam_id and exam_id.isdigit():
            keep = self.exam(exam_id).batches.values_list('pk', flat=True)
        return Response(class_rows(request.user, keep=keep))


class ExamListView(TeacherView):
    def get(self, request):
        now = timezone.now()
        exams = conducted_exams(request.user)
        published = Q(status=Exam.Status.PUBLISHED)
        phases = {
            "draft": Q(status=Exam.Status.DRAFT),
            "upcoming": published & Q(starts_at__gt=now),
            "open": published & Q(starts_at__lte=now) & (Q(ends_at__isnull=True) | Q(ends_at__gt=now)),
            "ended": published & Q(ends_at__lte=now),
        }
        wanted = phases.get(request.query_params.get('phase', ''))
        if wanted is not None:
            exams = exams.filter(wanted)
        search = request.query_params.get('search', '').strip()
        if search:
            exams = exams.filter(
                Q(title__icontains=search)
                | Q(pk__in=Exam.objects.filter(batches__course__title__icontains=search).order_by().values('pk'))
            )
        paginator = ExamPagination()
        page = paginator.paginate_queryset(
            exams.select_related('created_by').prefetch_related(QUESTION_ORDER, 'batches__course')
            .order_by('-created_at', '-id'),
            request,
        )
        counts = exam_counts(page, request.user)
        labels = class_labels({b.id: b for e in page for b in e.batches.all()}.values())
        taught = None if is_exam_admin(request.user) else set(
            taught_batches(request.user).values_list("pk", flat=True)
        )
        rows = []
        for exam in page:
            mine = taught is None or {b.id for b in exam.batches.all()} <= taught
            rows.append({**payloads.teacher_exam(exam, now, labels), **counts[exam.id], "can_manage": mine})
        return paginator.get_paginated_response(rows)

    def post(self, request):
        serializer = ExamInputSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        batch_ids = data.pop('batch_ids')
        if data['kind'] == Exam.Kind.MOCK:
            data.setdefault('max_attempts', 0)
            data.setdefault('instant_results', True)
        with transaction.atomic():
            exam = Exam.objects.create(created_by=request.user, **data)
            exam.batches.set(batch_ids)
        return self.exam_response(exam.pk, status.HTTP_201_CREATED)


class ExamDetailView(TeacherView):
    def get(self, request, pk):
        return self.exam_response(pk)

    def patch(self, request, pk):
        exam = self.exam(pk, manage=True)
        with transaction.atomic():
            self.lock(exam)
            serializer = ExamInputSerializer(exam, data=request.data, partial=True, context={'request': request})
            serializer.is_valid(raise_exception=True)
            data = serializer.validated_data
            batch_ids = data.pop('batch_ids', None)
            times = ('starts_at', 'ends_at', 'duration_minutes')
            time_changed = any(name in data and data[name] != getattr(exam, name) for name in times)
            pass_changed = 'pass_percentage' in data and data['pass_percentage'] != exam.pass_percentage
            for name, value in data.items():
                setattr(exam, name, value)
            exam.save(update_fields=[*data, 'updated_at'])
            if batch_ids is not None:
                exam.batches.set(batch_ids)
            if pass_changed:
                remark(exam)
            if time_changed and exam.phase(timezone.now()) == Exam.Phase.UPCOMING:
                notify_later(exam, "time_changed", exam.updated_at)
        return self.exam_response(pk)

    def delete(self, request, pk):
        exam = self.exam(pk, manage=True)
        with transaction.atomic():
            if self.lock(exam):
                raise ValidationError({"detail": "Students have already started, so this exam cannot be deleted."})
            exam.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ExamActionView(TeacherView):
    """POST .../<action>/ -- one of ACTIONS."""

    def post(self, request, pk, action):
        if action not in self.ACTIONS:
            raise Http404
        exam = self.exam(pk, manage=True)
        return self.exam_response(self.ACTIONS[action](self, exam) or exam.pk)

    def _publish(self, exam):
        problem = publish_problem(exam)
        now = timezone.now()
        if not problem and not exam.is_practical and exam.ends_at and exam.ends_at <= now:
            problem = "The end time has already passed. Set a later time."
        if problem:
            raise ValidationError({"detail": problem})
        if exam.status != Exam.Status.PUBLISHED:
            exam.status = Exam.Status.PUBLISHED
            exam.published_at = now
            exam.save(update_fields=['status', 'published_at', 'updated_at'])
            notify_later(exam, "published", now)

    def _unpublish(self, exam):
        with transaction.atomic():
            if self.lock(exam):
                raise ValidationError({"detail": "Students have already started, so this exam cannot be hidden."})
            exam.status = Exam.Status.DRAFT
            exam.save(update_fields=['status', 'updated_at'])

    def _end(self, exam):
        now = timezone.now()
        if exam.phase(now) != Exam.Phase.OPEN:
            raise ValidationError({"detail": "Only an exam that is open now can be ended."})
        exam.ends_at = now
        exam.save(update_fields=['ends_at', 'updated_at'])

    def _copy(self, exam):
        questions = list(exam.questions.all())
        batch_ids = list(
            taught_batches(self.request.user).filter(exams=exam).values_list('pk', flat=True)
        )
        with transaction.atomic():
            copy = Exam.objects.get(pk=exam.pk)
            copy.pk = None
            copy._state.adding = True
            copy.title = f"{exam.title[:192]} (copy)"
            copy.status = Exam.Status.DRAFT
            copy.created_by = self.request.user
            copy.starts_at = copy.ends_at = copy.published_at = copy.results_published_at = None
            copy.save()
            copy.batches.set(batch_ids)
            for q in questions:
                q.pk = None
                q._state.adding = True
                q.exam = copy
                q.save()
        return copy.pk

    def _publish_results(self, exam):
        now = timezone.now()
        finish_overdue(exam.attempts.all())
        if not exam.is_practical and exam.phase(now) != Exam.Phase.ENDED:
            raise ValidationError({"detail": "The exam is still open. End it before giving out results."})
        if exam.attempts.filter(status=ExamAttempt.Status.SUBMITTED).exists():
            raise ValidationError({"detail": "Some papers are still to be marked."})
        if not exam.attempts.exists():
            raise ValidationError({"detail": "There are no marks to give out yet."})
        exam.results_published_at = now
        exam.save(update_fields=['results_published_at', 'updated_at'])
        notify_later(exam, "results", now)

    def _hide_results(self, exam):
        exam.results_published_at = None
        exam.save(update_fields=['results_published_at', 'updated_at'])

    ACTIONS = {
        "publish": _publish,
        "unpublish": _unpublish,
        "end": _end,
        "copy": _copy,
        "publish-results": _publish_results,
        "hide-results": _hide_results,
    }


class ExamQuestionsView(TeacherView):
    """Add one question, or many at once: {"questions": [...]}."""

    def post(self, request, pk):
        exam = self.exam(pk, manage=True)
        many = request.data.get('questions')
        items = many if isinstance(many, list) else [request.data]
        if not items:
            raise ValidationError({"detail": "Add at least one question."})
        with transaction.atomic():
            if self.lock(exam):
                raise ValidationError({"detail": "Students have already started, so questions cannot be added."})
            existing = exam.questions.aggregate(n=Count('id'), last=Max('order'))
            if existing['n'] + len(items) > MAX_QUESTIONS:
                raise ValidationError({"detail": f"An exam can have up to {MAX_QUESTIONS} questions."})
            order = existing['last'] or 0
            for number, item in enumerate(items, start=1):
                serializer = QuestionInputSerializer(data=item, context={'exam': exam})
                if not serializer.is_valid():
                    if len(items) > 1:
                        raise ValidationError({"detail": f"Question {number}: {first_error(serializer.errors)}"})
                    raise ValidationError(serializer.errors)
                order += 1
                serializer.save(exam=exam, order=order)
        return self.exam_response(pk, status.HTTP_201_CREATED)


def first_error(errors):
    value = next(iter(errors.values())) if isinstance(errors, dict) else errors
    while isinstance(value, (list, dict)):
        value = next(iter(value.values())) if isinstance(value, dict) else value[0]
    return str(value)


class ExamQuestionOrderView(TeacherView):
    def post(self, request, pk):
        exam = self.exam(pk, manage=True)
        questions = {q.id: q for q in exam.questions.all()}
        ids = request.data.get('ids')
        if not isinstance(ids, list) or sorted(ids, key=str) != sorted(questions, key=str):
            raise ValidationError({"detail": "The list of questions has changed. Please refresh the page."})
        with transaction.atomic():
            if self.lock(exam):
                raise ValidationError({"detail": "Students have already started, so the order cannot be changed."})
            for order, qid in enumerate(ids, start=1):
                ExamQuestion.objects.filter(pk=qid, exam=exam).update(order=order)
        return self.exam_response(pk)


class ExamQuestionView(TeacherView):
    def patch(self, request, pk, question_id):
        exam = self.exam(pk, manage=True)
        with transaction.atomic():
            locked = self.lock(exam)
            question = get_object_or_404(exam.questions, pk=question_id)
            serializer = QuestionInputSerializer(
                question, data=request.data, partial=True, context={'exam': exam, 'locked': locked}
            )
            serializer.is_valid(raise_exception=True)
            serializer.save()
            if locked:
                remark(Exam.objects.get(pk=exam.pk))
        return self.exam_response(pk)

    def delete(self, request, pk, question_id):
        exam = self.exam(pk, manage=True)
        with transaction.atomic():
            if self.lock(exam):
                raise ValidationError({"detail": "Students have already started, so questions cannot be removed."})
            question = get_object_or_404(exam.questions, pk=question_id)
            if exam.status == Exam.Status.PUBLISHED and exam.questions.count() == 1:
                raise ValidationError({"detail": "A published exam needs at least one question."})
            question.delete()
        return self.exam_response(pk)


class ExamQuestionImageView(TeacherView):
    def post(self, request, pk, question_id):
        question = self._question(pk, question_id)
        file = request.FILES.get('image')
        check_file(file, IMAGE_TYPES, MAX_IMAGE_BYTES)
        question.image = file
        question.save(update_fields=['image'])
        return self.exam_response(pk)

    def delete(self, request, pk, question_id):
        question = self._question(pk, question_id)
        question.image = None
        question.save(update_fields=['image'])
        return self.exam_response(pk)

    def _question(self, pk, question_id):
        exam = self.exam(pk, manage=True)
        if exam.attempts.exists():
            raise ValidationError({"detail": "Students have already started, so the picture cannot be changed."})
        return get_object_or_404(exam.questions, pk=question_id)


def student_rows(exam, user):
    """Every student of the exam this teacher may see, with where they are and their marks."""
    finish_overdue(exam.attempts.all())
    members = students_by_exam([exam], marking_batch_ids(user, exam))[exam.id]
    attempts = {}
    for a in visible_attempts(user, exam).order_by('number'):
        attempts.setdefault(a.student_id, []).append(a)
    labels = class_labels(list(LiveBatch.objects.filter(exams=exam).select_related('course')))
    ended = exam.phase(timezone.now()) == Exam.Phase.ENDED
    rows = []
    for sid, person in students_map(set(members) | set(attempts)).items():
        tries = attempts.get(sid, [])
        best = counting_attempt(tries)
        rows.append({
            "student_id": sid,
            "name": display_name(person),
            "classes": sorted(labels[b] for b in members.get(sid, ())),
            "state": _student_state(exam, best, ended),
            "attempt_id": best.id if best else None,
            "tries": len(tries),
            "score": best.score if best else None,
            "max_score": best.max_score if best else None,
            "percentage": best.percentage if best else None,
            "passed": best.passed if best else None,
            "absent": best.absent if best else False,
            "remarks": best.remarks if best else "",
            "submitted_at": best.submitted_at if best else None,
            "auto_submitted": best.auto_submitted if best else False,
        })
    return sorted(rows, key=lambda r: (r["name"].lower(), r["student_id"]))


def _student_state(exam, attempt, ended):
    if attempt is None:
        return "NOT_TAKEN" if ended and not exam.is_practical else "NOT_STARTED"
    return "ABSENT" if attempt.absent else attempt.status


class ExamStudentsView(TeacherView):
    def get(self, request, pk):
        return Response(student_rows(self.exam(pk), request.user))


class ExamPracticalMarksView(TeacherView):
    def post(self, request, pk):
        exam = self.exam(pk)
        if not exam.is_practical:
            raise ValidationError({"detail": "Marks are entered like this only for a practical or viva."})
        if exam.status != Exam.Status.PUBLISHED:
            raise ValidationError({"detail": "Publish the exam before entering marks."})
        serializer = PracticalRowSerializer(data=request.data.get('rows'), many=True)
        serializer.is_valid(raise_exception=True)
        rows = serializer.validated_data
        allowed = set(students_by_exam([exam], marking_batch_ids(request.user, exam))[exam.id]) | set(
            visible_attempts(request.user, exam).values_list('student_id', flat=True)
        )
        for row in rows:
            if row['student_id'] not in allowed:
                raise PermissionDenied("One of these students is not in your class.")
            if row['marks'] is not None and row['marks'] > exam.practical_marks:
                raise ValidationError({"detail": f"Marks cannot be more than {exam.practical_marks.normalize():f}."})
        save_practical(exam, rows, request.user)
        return Response(student_rows(exam, request.user))


class ExamPaperView(TeacherView):
    """One student's paper: read it, and mark its written answers."""

    def _attempt(self, pk):
        attempt = get_object_or_404(
            ExamAttempt.objects.select_related('exam', 'student').prefetch_related(
                Prefetch('exam__questions', queryset=ExamQuestion.objects.order_by('order', 'id'))
            ),
            pk=pk,
        )
        exam = get_object_or_404(conducted_exams(self.request.user), pk=attempt.exam_id)
        if not visible_attempts(self.request.user, exam).filter(pk=pk).exists():
            raise Http404
        return attempt

    def _paper(self, pk):
        attempt = self._attempt(pk)
        data = payloads.marking_paper(attempt, self.request)
        data["next_to_mark"] = (
            visible_attempts(self.request.user, attempt.exam)
            .filter(status=ExamAttempt.Status.SUBMITTED).exclude(pk=pk)
            .order_by('submitted_at', 'id').values_list('pk', flat=True).first()
        )
        return Response(data)

    def get(self, request, pk):
        self._attempt(pk)  # Permission first.
        finish_overdue(ExamAttempt.objects.filter(pk=pk))
        return self._paper(pk)

    def post(self, request, pk):
        attempt = self._attempt(pk)
        if attempt.status == ExamAttempt.Status.IN_PROGRESS:
            raise ValidationError({"detail": "The student is still writing this paper."})
        if attempt.exam.is_practical:
            raise ValidationError({"detail": "Enter practical marks in the students list."})
        serializer = MarksInputSerializer(data=request.data.get('answers', []), many=True)
        serializer.is_valid(raise_exception=True)
        questions = {q.id: q for q in attempt.exam.questions.all()}
        marks = {}
        for row in serializer.validated_data:
            question = questions.get(row['question_id'])
            if question is None:
                raise ValidationError({"detail": "One of these questions is not in this exam."})
            if row['marks'] is not None and row['marks'] > question.marks:
                raise ValidationError({
                    "detail": f"Marks for a question cannot be more than {question.marks.normalize():f}."
                })
            marks[question.id] = (row['marks'], row['feedback'])
        remarks = str(request.data.get('remarks', attempt.remarks) or '')[:2000]
        mark_written(pk, marks, remarks, request.user)
        return self._paper(pk)
