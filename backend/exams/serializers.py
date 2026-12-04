"""Checks what a teacher sends in. What goes out is built in payloads.py."""
import random

from rest_framework import serializers

from .access import taught_batches
from .marking import parse_number, plain_number, same_words
from .models import BLANK_MARK, ZERO, Exam, ExamQuestion, question_types_for

_random = random.SystemRandom()

MAX_OPTIONS = 10
MAX_QUESTIONS = 200


def plural(n, word):
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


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
        if exam.is_practical:
            raise serializers.ValidationError(
                {"detail": "A practical or viva has no questions. Enter marks for each student."}
            )
        if qtype not in question_types_for(exam.kind):
            raise serializers.ValidationError({"type": wrong_type_message(exam)})

        if self.context.get('locked'):
            return self._answer_key_only(attrs, question)

        text = attrs.get('text', question.text if question else "")
        if 'options' in attrs or not question or 'type' in attrs or 'text' in attrs:
            raw = attrs.get('options', question.options if question else [])
            attrs['options'] = clean_options(qtype, raw, text)
        return attrs

    def _answer_key_only(self, attrs, question):
        """Students have started: only the answer key and the explanation can be corrected."""
        same = all(
            attrs.get(name, getattr(question, name)) == getattr(question, name) for name in ('type', 'text', 'marks')
        )
        new = attrs.get('options')
        if same and new is not None and question.is_auto:
            new = new_answer_key(question, new)
            same = new is not None
        if not same:
            raise serializers.ValidationError({
                "detail": "Students have already started, so only the right answer and the explanation can be changed."
            })
        if new is not None and question.is_auto:
            attrs['options'] = new
        else:
            attrs.pop('options', None)
        return attrs


def wrong_type_message(exam):
    if exam.kind == Exam.Kind.MCQ:
        return "An MCQ test can only have questions the computer marks."
    return f"A {exam.get_kind_display().lower()} can only have questions you mark yourself."


def _problem(message):
    return serializers.ValidationError({"options": message})


def _words(value, limit):
    return str(value if value is not None else "").strip()[:limit]


def _random_ids(count, taken=()):
    """Ids that say nothing about the right answer (the order of the ids is not the order of the answer)."""
    return _random.sample([n for n in range(10, 100) if n not in taken], count)


def clean_options(qtype, raw, text):
    """What a question of this type needs, checked and tidied. Raises with what to fix."""
    T = ExamQuestion.Type
    raw = [item for item in (raw or []) if isinstance(item, dict)]
    if qtype in ExamQuestion.CHOICE_TYPES:
        return _clean_choices(raw, qtype)
    if qtype == T.BLANK:
        return _clean_blanks(raw, text)
    if qtype == T.MATCH:
        return _clean_pairs(raw)
    if qtype == T.ORDER:
        items = _clean_items(raw)
        return [{"id": i, "text": words} for i, words in zip(_random_ids(len(items)), items)]
    if qtype == T.NUMBER:
        return _clean_number(raw)
    return []


def _clean_choices(raw, qtype):
    options, used = [], set()
    for item in raw:
        text = _words(item.get('text'), 500)
        if not text:
            continue
        options.append({"id": item.get('id'), "text": text, "correct": bool(item.get('correct'))})
    if len(options) < 2:
        raise _problem("Give at least two options.")
    if len(options) > MAX_OPTIONS:
        raise _problem(f"A question can have up to {MAX_OPTIONS} options.")
    right = sum(o["correct"] for o in options)
    if qtype == ExamQuestion.Type.SINGLE and right != 1:
        raise _problem("Tick the one right answer.")
    if qtype == ExamQuestion.Type.MULTIPLE and not right:
        raise _problem("Tick at least one right answer.")
    # Keep the ids of options that already had one; number the rest.
    for o in options:
        if type(o["id"]) is not int or o["id"] < 1 or o["id"] in used:
            o["id"] = None
        else:
            used.add(o["id"])
    for o in options:
        if o["id"] is None:
            o["id"] = next(n for n in range(1, MAX_OPTIONS + len(used) + 2) if n not in used)
            used.add(o["id"])
    return options


def _clean_blanks(raw, text):
    count = len(BLANK_MARK.findall(text or ""))
    if not count:
        raise serializers.ValidationError({"text": "Type ___ (three underscores) where each blank is."})
    if count > MAX_OPTIONS:
        raise serializers.ValidationError({"text": f"A question can have up to {MAX_OPTIONS} blanks."})
    if len(raw) != count:
        raise _problem(f"The question has {plural(count, 'blank')}. Give the right answer for each one.")
    blanks = []
    for number, item in enumerate(raw, start=1):
        given = item.get('answers')
        if isinstance(given, str):
            given = given.split("/")
        answers, seen = [], set()
        for answer in given if isinstance(given, list) else []:
            words = _words(answer, 200)
            if words and same_words(words) not in seen:
                seen.add(same_words(words))
                answers.append(words)
        if not answers:
            raise _problem(f"Blank {number}: type its right answer.")
        if len(answers) > MAX_OPTIONS:
            raise _problem(f"Blank {number}: give up to {MAX_OPTIONS} right answers.")
        blanks.append({"id": number, "answers": answers})
    return blanks


def _clean_pairs(raw):
    pairs = []
    for item in raw:
        left, right = _words(item.get('text'), 300), _words(item.get('match'), 300)
        if not left and not right:
            continue
        if not left or not right:
            raise _problem("Fill in both sides of each pair.")
        pairs.append((left, right))
    if len(pairs) < 2:
        raise _problem("Give at least two pairs.")
    if len(pairs) > MAX_OPTIONS:
        raise _problem(f"A question can have up to {MAX_OPTIONS} pairs.")
    if len({same_words(left) for left, _ in pairs}) < len(pairs):
        raise _problem("Each item on the left must be different.")
    if len({same_words(right) for _, right in pairs}) < len(pairs):
        raise _problem("Each answer on the right must be different.")
    match_ids = _random_ids(len(pairs))
    return [
        {"id": number, "text": left, "match": right, "match_id": match_id}
        for number, ((left, right), match_id) in enumerate(zip(pairs, match_ids), start=1)
    ]


def _clean_items(raw):
    items = [words for words in (_words(item.get('text'), 300) for item in raw) if words]
    if len(items) < 2:
        raise _problem("Give at least two items to put in order.")
    if len(items) > MAX_OPTIONS:
        raise _problem(f"A question can have up to {MAX_OPTIONS} items.")
    if len({same_words(words) for words in items}) < len(items):
        raise _problem("Each item must be different.")
    return items


def _clean_number(raw):
    item = raw[0] if raw else {}
    value = parse_number(item.get('value'))
    if value is None:
        raise _problem("Type the right number, like 12 or 3.5.")
    tolerance = parse_number(item.get('tolerance') or "0")
    if tolerance is None or tolerance < 0:
        raise _problem("The difference allowed must be 0 or more.")
    return [{"id": 1, "value": plain_number(value), "tolerance": plain_number(tolerance)}]


def new_answer_key(question, raw):
    """
    Students have started: a corrected answer key, or None if more than the key would change.
    Students keep seeing the same question, options, pairs and items.
    """
    T = ExamQuestion.Type
    old = question.options
    raw = [item for item in (raw or []) if isinstance(item, dict)]
    if question.is_choice:
        texts = [(o.get('id'), _words(o.get('text'), 500)) for o in raw]
        return _clean_choices(raw, question.type) if texts == [(o["id"], o["text"]) for o in old] else None
    if question.type == T.BLANK:
        return _clean_blanks(raw, question.text)
    if question.type == T.NUMBER:
        return _clean_number(raw)
    if question.type == T.ORDER:
        items = [(o.get('id'), _words(o.get('text'), 300)) for o in raw]
        if sorted(items, key=str) != sorted(((o["id"], o["text"]) for o in old), key=str):
            return None
        return [{"id": item_id, "text": words} for item_id, words in items]
    if question.type == T.MATCH:
        lefts = [(o.get('id'), _words(o.get('text'), 300)) for o in raw]
        rights = [_words(o.get('match'), 300) for o in raw]
        if lefts != [(o["id"], o["text"]) for o in old] or sorted(rights) != sorted(o["match"] for o in old):
            return None
        # Each answer on the right keeps its id; only which item it belongs to changes.
        ids = {o["match"]: o["match_id"] for o in old}
        return [
            {"id": item_id, "text": left, "match": right, "match_id": ids[right]}
            for (item_id, left), right in zip(lefts, rights)
        ]
    return None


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
