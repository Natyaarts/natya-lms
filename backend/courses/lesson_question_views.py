"""
Questions on recorded-course videos.

Student (needs access to the course, same rule as watching the video):
  GET  /api/courses/lessons/<id>/questions/
  POST /api/courses/lessons/<id>/questions/<question id>/answer/   {"option_ids": [..]}
  POST /api/courses/lessons/<id>/complete/

Admins and the course's own teachers:
  GET    /api/courses/lesson-questions/?course=<id>
  POST   /api/courses/lesson-questions/
  PATCH  /api/courses/lesson-questions/<id>/
  DELETE /api/courses/lesson-questions/<id>/
  POST   /api/courses/lesson-questions/reorder/    {"lesson": id, "ids": [..]}
"""
from django.db import transaction
from django.db.models import Count, Max, Q, Sum
from django.shortcuts import get_object_or_404
from rest_framework import permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle
from rest_framework.views import APIView

from .models import Course, LessonQuestion, LessonQuestionOption, VideoLesson
from .services import lesson_questions as service
from .services.materials import can_manage_course_materials

MIN_OPTIONS, MAX_OPTIONS = 2, 6


class LessonAnswerThrottle(UserRateThrottle):
    scope = 'lesson_answer'
    rate = '60/min'


# ---- student ----------------------------------------------------------------

class _StudentLessonView(APIView):
    permission_classes = [permissions.IsAuthenticated]

    def handle(self, request, pk, action):
        lesson = get_object_or_404(VideoLesson.objects.select_related('module__course'), pk=pk)
        course = lesson.module.course
        from .services.access import user_has_course_access
        if not user_has_course_access(request.user, course) and not request.user.is_superuser:
            from .services.course_pause import is_course_paused, paused_response
            if is_course_paused(request.user, course.id):
                return paused_response()
            return Response({"detail": "You do not have access to this course."}, status=status.HTTP_403_FORBIDDEN)
        try:
            return Response(action(lesson))
        except service.QuestionError as exc:
            return Response({"detail": exc.message, "code": exc.code}, status=status.HTTP_400_BAD_REQUEST)


class LessonQuestionsView(_StudentLessonView):
    def get(self, request, pk):
        return self.handle(request, pk, lambda lesson: service.student_state(lesson, request.user))


class LessonAnswerView(_StudentLessonView):
    throttle_classes = [LessonAnswerThrottle]

    def post(self, request, pk, question_id):
        def answer(lesson):
            correct, state = service.answer_question(lesson, request.user, question_id, request.data.get('option_ids'))
            return {'correct': correct, 'state': state}
        return self.handle(request, pk, answer)


class LessonCompleteView(_StudentLessonView):
    def post(self, request, pk):
        return self.handle(request, pk, lambda lesson: service.complete_lesson(lesson, request.user))


# ---- admin ------------------------------------------------------------------

class _OptionSerializer(serializers.ModelSerializer):
    id = serializers.IntegerField(required=False)

    class Meta:
        model = LessonQuestionOption
        fields = ['id', 'text', 'is_correct']


class LessonQuestionSerializer(serializers.ModelSerializer):
    options = _OptionSerializer(many=True)
    # How students are doing with this question.
    students_correct = serializers.IntegerField(read_only=True, default=0)
    wrong_tries = serializers.SerializerMethodField()

    class Meta:
        model = LessonQuestion
        fields = ['id', 'lesson', 'text', 'hint', 'watch_from', 'watch_to', 'options', 'students_correct', 'wrong_tries']

    def get_wrong_tries(self, obj):
        return getattr(obj, 'wrong_total', None) or 0

    def validate_options(self, options):
        if not MIN_OPTIONS <= len(options) <= MAX_OPTIONS:
            raise serializers.ValidationError(f"Give {MIN_OPTIONS} to {MAX_OPTIONS} answers.")
        if len({o['text'].strip().lower() for o in options}) != len(options):
            raise serializers.ValidationError("Two answers are the same.")
        if not any(o.get('is_correct') for o in options):
            raise serializers.ValidationError("Mark the correct answer.")
        if all(o.get('is_correct') for o in options):
            raise serializers.ValidationError("At least one answer must be wrong.")
        return options

    def validate(self, attrs):
        def value(name):
            return attrs[name] if name in attrs else getattr(self.instance, name, None)
        start, end = value('watch_from'), value('watch_to')
        if end is not None and start is None:
            raise serializers.ValidationError({'watch_from': "Set where the part starts."})
        if end is not None and end <= start:
            raise serializers.ValidationError({'watch_to': "The end must be after the start."})
        return attrs

    def _save_options(self, question, options):
        """Keeps the ids of options that are still there, so saved answers keep their meaning."""
        existing = {o.id: o for o in question.options.all()}
        kept = set()
        for order, data in enumerate(options):
            option = existing.get(data.get('id')) or LessonQuestionOption(question=question)
            option.text, option.is_correct, option.order = data['text'], bool(data.get('is_correct')), order
            option.save()
            kept.add(option.id)
        question.options.exclude(id__in=kept).delete()

    @transaction.atomic
    def create(self, validated):
        options = validated.pop('options')
        last = LessonQuestion.objects.filter(lesson=validated['lesson']).aggregate(m=Max('order'))['m']
        question = LessonQuestion.objects.create(order=0 if last is None else last + 1, **validated)
        self._save_options(question, options)
        return question

    @transaction.atomic
    def update(self, question, validated):
        options = validated.pop('options', None)
        validated.pop('lesson', None)  # a question never moves to another video
        question = super().update(question, validated)
        if options is not None:
            self._save_options(question, options)
        return question


class LessonQuestionViewSet(viewsets.GenericViewSet):
    permission_classes = [permissions.IsAuthenticated]
    serializer_class = LessonQuestionSerializer

    def get_queryset(self):
        return LessonQuestion.objects.select_related('lesson__module__course').prefetch_related('options').annotate(
            students_correct=Count('student_answers', filter=Q(student_answers__is_correct=True)),
            wrong_total=Sum('student_answers__wrong_tries'),
        )

    def _require_manager(self, course_id):
        if not can_manage_course_materials(self.request.user, course_id):
            raise PermissionDenied("Only admins and this course's teachers can change its questions.")

    def _own(self, pk):
        question = get_object_or_404(self.get_queryset(), pk=pk)
        self._require_manager(question.lesson.module.course_id)
        return question

    def _saved(self, question, code=status.HTTP_200_OK):
        return Response(self.get_serializer(self.get_queryset().get(pk=question.pk)).data, status=code)

    def list(self, request):
        try:
            course_id = int(request.query_params.get('course', ''))
        except ValueError:
            raise ValidationError({'course': "Give a course id."})
        self._require_manager(course_id)
        rows = self.get_queryset().filter(lesson__module__course_id=course_id).order_by('lesson_id', 'order', 'id')
        return Response(self.get_serializer(rows, many=True).data)

    def create(self, request):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        course = serializer.validated_data['lesson'].module.course
        self._require_manager(course.id)
        if course.course_type != Course.CourseType.RECORDED:
            raise ValidationError({'lesson': "Questions can be added to recorded courses only."})
        return self._saved(serializer.save(), status.HTTP_201_CREATED)

    def partial_update(self, request, pk=None):
        serializer = self.get_serializer(self._own(pk), data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        return self._saved(serializer.save())

    def destroy(self, request, pk=None):
        self._own(pk).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['post'])
    def reorder(self, request):
        lesson = get_object_or_404(VideoLesson.objects.select_related('module'), pk=request.data.get('lesson'))
        self._require_manager(lesson.module.course_id)
        questions = {q.id: q for q in LessonQuestion.objects.filter(lesson=lesson)}
        ids = request.data.get('ids')
        if not isinstance(ids, list) or sorted(map(str, ids)) != sorted(map(str, questions)):
            raise ValidationError({'ids': "The questions have changed. Please reload."})
        with transaction.atomic():
            for order, qid in enumerate(ids):
                LessonQuestion.objects.filter(pk=qid).update(order=order)
        return Response(status=status.HTTP_204_NO_CONTENT)
