"""
Exams a teacher conducts for their live classes: MCQ tests, mock tests, written exams,
performance videos, singing/audio tests, assignments, practicals and vivas.

Separate from courses.Assessment (a quiz inside a recorded course's module, which counts
towards that course's completion and certificate). Nothing here touches either of those.
"""
import os
import re
import uuid
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models

ZERO = Decimal("0.00")


def _unique_name(folder, filename):
    """Phones call every photo image.jpg; two uploads at the same moment must never share a name."""
    return f"exams/{folder}/{uuid.uuid4().hex}{os.path.splitext(filename)[1].lower()[:10]}"


def question_image_path(instance, filename):
    return _unique_name("questions", filename)


def answer_file_path(instance, filename):
    return _unique_name("answers", filename)


class Exam(models.Model):
    class Kind(models.TextChoices):
        MCQ = "MCQ", "MCQ test"
        MOCK = "MOCK", "Mock test"
        WRITTEN = "WRITTEN", "Written exam"
        VIDEO = "VIDEO", "Performance video"
        AUDIO = "AUDIO", "Singing / audio test"
        ASSIGNMENT = "ASSIGNMENT", "Assignment / project"
        PRACTICAL = "PRACTICAL", "Practical"
        VIVA = "VIVA", "Viva / oral"

    # Taken live with the teacher, who enters each student's marks: no questions, no paper.
    LIVE_KINDS = (Kind.PRACTICAL, Kind.VIVA)
    # Students send in recordings or work by a last date, and the teacher marks them.
    SUBMISSION_KINDS = (Kind.VIDEO, Kind.AUDIO, Kind.ASSIGNMENT)

    class Status(models.TextChoices):
        DRAFT = "DRAFT", "Draft"
        PUBLISHED = "PUBLISHED", "Published"

    class Phase(models.TextChoices):
        """Where an exam is right now (worked out from status and times, never stored)."""
        DRAFT = "DRAFT", "Draft"
        UPCOMING = "UPCOMING", "Upcoming"
        OPEN = "OPEN", "Open now"
        ENDED = "ENDED", "Finished"

    title = models.CharField(max_length=200)
    kind = models.CharField(max_length=12, choices=Kind.choices)
    instructions = models.TextField(blank=True)
    batches = models.ManyToManyField('courses.LiveBatch', related_name='exams', blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, related_name='created_exams', on_delete=models.SET_NULL, null=True, blank=True,
    )

    status = models.CharField(max_length=10, choices=Status.choices, default=Status.DRAFT, db_index=True)
    starts_at = models.DateTimeField(null=True, blank=True, db_index=True)
    # Blank only for a mock test: it stays open until the teacher ends it.
    ends_at = models.DateTimeField(null=True, blank=True, db_index=True)
    duration_minutes = models.PositiveIntegerField(
        null=True, blank=True, validators=[MinValueValidator(1)],
        help_text="Time each student gets after pressing Start. Blank: until the exam ends.",
    )
    max_attempts = models.PositiveSmallIntegerField(default=1, help_text="0 means any number of tries.")

    practical_marks = models.DecimalField(
        max_digits=7, decimal_places=2, null=True, blank=True, validators=[MinValueValidator(Decimal("0.01"))],
        help_text="Total marks of a practical. Other exams add up their questions.",
    )
    pass_percentage = models.DecimalField(
        max_digits=5, decimal_places=2, default=Decimal("40.00"),
        validators=[MinValueValidator(ZERO), MaxValueValidator(Decimal("100.00"))],
    )
    negative_marks = models.DecimalField(
        max_digits=5, decimal_places=2, default=ZERO, validators=[MinValueValidator(ZERO)],
        help_text="Marks cut for each wrong choice answer.",
    )
    shuffle_questions = models.BooleanField(default=False)
    show_answers = models.BooleanField(default=True, help_text="Students see the right answers with their result.")
    instant_results = models.BooleanField(
        default=False, help_text="Students see their marks as soon as the paper is marked, without publishing.",
    )

    published_at = models.DateTimeField(null=True, blank=True)
    results_published_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-starts_at', '-id']

    def __str__(self):
        return f"{self.title} ({self.get_kind_display()})"

    @property
    def is_practical(self):
        """A practical or a viva: marks only, entered by the teacher."""
        return self.kind in self.LIVE_KINDS

    @property
    def is_mock(self):
        return self.kind == self.Kind.MOCK

    def phase(self, now):
        if self.status != self.Status.PUBLISHED:
            return self.Phase.DRAFT
        if self.starts_at and now < self.starts_at:
            return self.Phase.UPCOMING
        if self.ends_at and now >= self.ends_at:
            return self.Phase.ENDED
        return self.Phase.OPEN


# Where a blank is in a "fill in the blanks" question: three or more underscores.
BLANK_MARK = re.compile(r"_{3,}")


class ExamQuestion(models.Model):
    class Type(models.TextChoices):
        SINGLE = "SINGLE", "Choose one"
        MULTIPLE = "MULTIPLE", "Choose one or more"
        BLANK = "BLANK", "Fill in the blanks"
        MATCH = "MATCH", "Match the pairs"
        ORDER = "ORDER", "Put in order"
        NUMBER = "NUMBER", "Number answer"
        SHORT = "SHORT", "Short answer"
        LONG = "LONG", "Long answer"
        FILE = "FILE", "Upload photos or PDF"
        AUDIO = "AUDIO", "Audio answer"
        VIDEO = "VIDEO", "Video answer"

    CHOICE_TYPES = (Type.SINGLE, Type.MULTIPLE)
    # Marked by the computer when the paper is handed in.
    AUTO_TYPES = (Type.SINGLE, Type.MULTIPLE, Type.BLANK, Type.MATCH, Type.ORDER, Type.NUMBER)
    # Marked by the teacher.
    TEACHER_TYPES = (Type.SHORT, Type.LONG, Type.FILE, Type.AUDIO, Type.VIDEO)
    # The student answers with a recording.
    MEDIA_TYPES = (Type.AUDIO, Type.VIDEO)
    # The student may add files: photos or a PDF, or recordings.
    FILE_TYPES = (Type.LONG, Type.FILE, Type.AUDIO, Type.VIDEO)

    exam = models.ForeignKey(Exam, related_name='questions', on_delete=models.CASCADE)
    order = models.PositiveIntegerField(default=0)
    type = models.CharField(max_length=10, choices=Type.choices, default=Type.SINGLE)
    text = models.TextField()
    image = models.ImageField(upload_to=question_image_path, blank=True, null=True)
    marks = models.DecimalField(
        max_digits=6, decimal_places=2, default=Decimal("1.00"),
        validators=[MinValueValidator(Decimal("0.01")), MaxValueValidator(Decimal("1000.00"))],
    )
    # What the question needs besides its words. "correct", "answers", "match"/"match_id",
    # "value" and "tolerance" are the answer key: never sent to a student before their result,
    # and the order of a Put-in-order question is the key too (see payloads).
    #   SINGLE, MULTIPLE: [{"id": 1, "text": "...", "correct": true}]
    #   BLANK:  one per blank in the text: [{"id": 1, "answers": ["Bharata", "Bharata Muni"]}]
    #   MATCH:  [{"id": 1, "text": "left side", "match": "right side", "match_id": 37}]
    #   ORDER:  [{"id": 52, "text": "..."}], in the right order. The ids are random, so they
    #           give nothing away.
    #   NUMBER: [{"id": 1, "value": "3.5", "tolerance": "0"}]
    #   Other types: []
    options = models.JSONField(default=list, blank=True)
    explanation = models.TextField(blank=True)

    class Meta:
        ordering = ['order', 'id']

    def __str__(self):
        return f"{self.exam_id}: {self.text[:60]}"

    @property
    def is_choice(self):
        return self.type in self.CHOICE_TYPES

    @property
    def is_auto(self):
        return self.type in self.AUTO_TYPES

    @property
    def correct_ids(self):
        return {o["id"] for o in self.options if o.get("correct")}


class ExamAttempt(models.Model):
    """One student's paper. For a practical, the teacher's marks for that student."""
    class Status(models.TextChoices):
        IN_PROGRESS = "IN_PROGRESS", "Writing"
        SUBMITTED = "SUBMITTED", "To be marked"
        MARKED = "MARKED", "Marked"

    exam = models.ForeignKey(Exam, related_name='attempts', on_delete=models.PROTECT)
    student = models.ForeignKey(settings.AUTH_USER_MODEL, related_name='exam_attempts', on_delete=models.CASCADE)
    number = models.PositiveSmallIntegerField(default=1)
    status = models.CharField(max_length=12, choices=Status.choices, default=Status.IN_PROGRESS, db_index=True)
    started_at = models.DateTimeField()
    submitted_at = models.DateTimeField(null=True, blank=True)
    auto_submitted = models.BooleanField(default=False, help_text="Time ran out; saved answers were handed in.")
    absent = models.BooleanField(default=False, help_text="Practical only.")

    score = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    max_score = models.DecimalField(max_digits=8, decimal_places=2, null=True, blank=True)
    percentage = models.DecimalField(max_digits=5, decimal_places=2, null=True, blank=True)
    passed = models.BooleanField(null=True, blank=True)
    remarks = models.TextField(blank=True)
    marked_by = models.ForeignKey(
        settings.AUTH_USER_MODEL, related_name='marked_exam_attempts', on_delete=models.SET_NULL, null=True, blank=True,
    )
    marked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-started_at']
        constraints = [
            models.UniqueConstraint(fields=['exam', 'student', 'number'], name='unique_exam_attempt_number'),
            models.UniqueConstraint(
                fields=['exam', 'student'], condition=models.Q(status='IN_PROGRESS'),
                name='unique_exam_attempt_in_progress',
            ),
        ]

    def __str__(self):
        return f"Exam {self.exam_id} - student {self.student_id} - try {self.number} ({self.status})"

    def deadline(self):
        times = []
        if self.exam.ends_at:
            times.append(self.exam.ends_at)
        if self.exam.duration_minutes:
            times.append(self.started_at + timedelta(minutes=self.exam.duration_minutes))
        return min(times) if times else None


class ExamAnswer(models.Model):
    attempt = models.ForeignKey(ExamAttempt, related_name='answers', on_delete=models.CASCADE)
    question = models.ForeignKey(ExamQuestion, related_name='answers', on_delete=models.PROTECT)
    # Choice questions: the option ids chosen. Put in order: the item ids in the student's order.
    selected = models.JSONField(default=list, blank=True)
    # Typed answers, and the number of a Number question.
    text = models.TextField(blank=True)
    # Fill in the blanks: what was typed in each blank. Match the pairs: the match_id chosen for
    # each item on the left, in the question's order (null where nothing was chosen).
    response = models.JSONField(default=list, blank=True)
    # Null until marked. Choice answers are marked automatically when the paper is handed in.
    marks = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    feedback = models.TextField(blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['attempt', 'question'], name='unique_exam_answer'),
        ]

    def __str__(self):
        return f"Attempt {self.attempt_id} - question {self.question_id}"


class ExamAnswerFile(models.Model):
    answer = models.ForeignKey(ExamAnswer, related_name='files', on_delete=models.CASCADE)
    file = models.FileField(upload_to=answer_file_path)
    name = models.CharField(max_length=255)
    size = models.PositiveIntegerField(default=0)
    uploaded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['id']

    def __str__(self):
        return self.name


def question_types_for(kind):
    """The kinds of question an exam of this kind can have."""
    if kind == Exam.Kind.MCQ:
        return ExamQuestion.AUTO_TYPES
    if kind in Exam.SUBMISSION_KINDS:
        return ExamQuestion.TEACHER_TYPES
    if kind in Exam.LIVE_KINDS:
        return ()
    return tuple(ExamQuestion.Type)
