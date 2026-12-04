"""Checks what a teacher sends in. What goes out is built in payloads.py."""
from rest_framework import serializers

from .access import taught_batches
from .models import ZERO, Exam, ExamQuestion

MAX_OPTIONS = 10
MAX_QUESTIONS = 200


class ExamInputSerializer(serializers.ModelSerializer):
    batch_ids = serializers.ListField(child=serializers.IntegerField(), required=False, allow_empty=False)

    class Meta:
        model = Exam
        fields = [
            'title', 'kind', 'instructions', 'batch_ids', 'starts_at', 'ends_at', 'duration_minutes',
            'max_attempts', 'practical_marks', 'pass_percentage', 'negative_marks', 'shuffle_questions',
            'show_answers', 'instant_results',
        ]

    # Once a student has started, these would change the exam under them.
    LOCKED_FIELDS = ('negative_marks', 'shuffle_questions', 'practical_marks', 'starts_at')

    def validate_title(self, value):
        if not value.strip():
            raise serializers.ValidationError("Please enter a name for the exam.")
        return value.strip()

    def validate_batch_ids(self, value):
        user = self.context['request'].user
        wanted = set(value)
        allowed = set(taught_batches(user).filter(pk__in=wanted).values_list('pk', flat=True))
        if wanted - allowed:
            raise serializers.ValidationError("You can only choose classes you teach.")
        return sorted(wanted)

    def validate(self, attrs):
        exam = self.instance
        kind = exam.kind if exam else attrs['kind']
        if exam and attrs.get('kind', kind) != kind:
            raise serializers.ValidationError({"kind": "The type of an exam cannot be changed. Make a new exam."})
        if not exam and not attrs.get('batch_ids'):
            raise serializers.ValidationError({"batch_ids": "Choose at least one class."})

        started = bool(exam and exam.attempts.exists())
        if started:
            for field in self.LOCKED_FIELDS:
                if field in attrs and attrs[field] != getattr(exam, field):
                    raise serializers.ValidationError(
                        {field: "This cannot be changed because students have already started."}
                    )
            if 'batch_ids' in attrs and set(exam.batches.values_list('pk', flat=True)) - set(attrs['batch_ids']):
                raise serializers.ValidationError(
                    {"batch_ids": "A class cannot be removed because students have already started."}
                )

        def value(name):
            return attrs[name] if name in attrs else getattr(exam, name, None)

        starts_at, ends_at = value('starts_at'), value('ends_at')
        if starts_at and ends_at and ends_at <= starts_at:
            raise serializers.ValidationError({"ends_at": "The end must be after the start."})
        if exam and exam.status == Exam.Status.PUBLISHED:
            problem = publish_problem(exam, attrs)
            if problem:
                raise serializers.ValidationError({"detail": problem})
        return attrs


def publish_problem(exam, changes=None):
    """Why this exam cannot be shown to students yet, or None."""
    def value(name):
        return (changes or {}).get(name, getattr(exam, name))

    if not value('starts_at'):
        return "Set the date and time the exam starts."
    if not value('ends_at') and not exam.is_mock:
        return "Set the date and time the exam ends."
    if exam.is_practical:
        return None if value('practical_marks') else "Set the total marks."
    if not exam.questions.exists():
        return "Add at least one question."
    return None


class QuestionInputSerializer(serializers.ModelSerializer):
    options = serializers.ListField(child=serializers.DictField(), required=False)

    class Meta:
        model = ExamQuestion
        fields = ['type', 'text', 'marks', 'options', 'explanation']

    def validate_text(self, value):
        if not value.strip():
            raise serializers.ValidationError("Please type the question.")
        return value.strip()

    def validate(self, attrs):
        question = self.instance
        exam = self.context['exam']
        qtype = attrs.get('type') or (question.type if question else ExamQuestion.Type.SINGLE)
        choice = qtype in ExamQuestion.CHOICE_TYPES
        if exam.is_practical:
            raise serializers.ValidationError({"detail": "A practical has no questions. Enter marks for each student."})
        if exam.kind == Exam.Kind.MCQ and not choice:
            raise serializers.ValidationError({"type": "An MCQ test can only have choice questions."})

        if self.context.get('locked'):
            return self._answer_key_only(attrs, question)

        if not choice:
            attrs['options'] = []
        elif 'options' in attrs or not question or 'type' in attrs:
            attrs['options'] = self._clean_options(attrs.get('options', question.options if question else []), qtype)
        return attrs

    @staticmethod
    def _clean_options(raw, qtype):
        options, used = [], set()
        for item in raw:
            text = str(item.get('text', '')).strip()
            if not text:
                continue
            options.append({"id": item.get('id'), "text": text[:500], "correct": bool(item.get('correct'))})
        if len(options) < 2:
            raise serializers.ValidationError({"options": "Give at least two options."})
        if len(options) > MAX_OPTIONS:
            raise serializers.ValidationError({"options": f"A question can have up to {MAX_OPTIONS} options."})
        right = sum(o["correct"] for o in options)
        if qtype == ExamQuestion.Type.SINGLE and right != 1:
            raise serializers.ValidationError({"options": "Tick the one right answer."})
        if qtype == ExamQuestion.Type.MULTIPLE and not right:
            raise serializers.ValidationError({"options": "Tick at least one right answer."})
        # Keep the ids of options that already had one; number the rest.
        for o in options:
            if not isinstance(o["id"], int) or o["id"] < 1 or o["id"] in used:
                o["id"] = None
            else:
                used.add(o["id"])
        for o in options:
            if o["id"] is None:
                o["id"] = next(n for n in range(1, MAX_OPTIONS + len(used) + 2) if n not in used)
                used.add(o["id"])
        return options

    def _answer_key_only(self, attrs, question):
        """Students have started: only the right answer and its explanation can be corrected."""
        same = all(
            attrs.get(name, getattr(question, name)) == getattr(question, name) for name in ('type', 'text', 'marks')
        )
        new = attrs.get('options')
        if new is not None:
            texts = [(o.get('id'), str(o.get('text', '')).strip()) for o in new]
            same = same and texts == [(o["id"], o["text"]) for o in question.options]
        if not same:
            raise serializers.ValidationError({
                "detail": "Students have already started, so only the right answer and the explanation can be changed."
            })
        if new is not None and question.is_choice:
            attrs['options'] = self._clean_options(new, question.type)
        else:
            attrs.pop('options', None)
        return attrs


class MarksInputSerializer(serializers.Serializer):
    """One written answer's marks."""
    question_id = serializers.IntegerField()
    marks = serializers.DecimalField(max_digits=6, decimal_places=2, min_value=ZERO, allow_null=True)
    feedback = serializers.CharField(required=False, allow_blank=True, max_length=2000, default="")


class PracticalRowSerializer(serializers.Serializer):
    student_id = serializers.IntegerField()
    marks = serializers.DecimalField(max_digits=7, decimal_places=2, min_value=ZERO, allow_null=True, default=None)
    absent = serializers.BooleanField(default=False)
    remarks = serializers.CharField(required=False, allow_blank=True, max_length=2000, default="")
