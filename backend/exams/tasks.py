import logging
from datetime import timedelta
from zoneinfo import ZoneInfo

from celery import shared_task
from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from notifications.models import NotificationType
from notifications.services import NotificationService

from .access import exam_student_ids, students_map
from .models import Exam, ExamAttempt

logger = logging.getLogger(__name__)
INDIA = ZoneInfo("Asia/Kolkata")

# "Open now" goes out when an exam starts; after this long it is not news any more.
OPEN_NOTICE_WINDOW = timedelta(minutes=30)
# "Closing soon" goes out this long before the end, only for exams open at least LONG_EXAM
# (a one-hour test does not need it).
CLOSING_NOTICE = timedelta(hours=3)
LONG_EXAM = timedelta(hours=12)


def _when(moment):
    local = moment.astimezone(INDIA)
    clock = local.strftime("%I:%M %p").lstrip("0")
    return f"{local.strftime('%a')} {local.day} {local.strftime('%b %Y')}, {clock} (India time)"


def _message(exam, event):
    if event == "results":
        return f"Results are out: {exam.title}", "Your marks are ready. Open Exams to see them."
    what = exam.get_kind_display()
    if event == "open":
        until = f" It closes on {_when(exam.ends_at)}." if exam.ends_at else ""
        return f"Open now: {exam.title}", f"You can start this {what.lower()} now.{until}"
    if event == "closing":
        return f"Closing soon: {exam.title}", f"Submit it before {_when(exam.ends_at)}."
    if event == "time_changed":
        return f"Time changed: {exam.title}", f"This {what.lower()} now starts on {_when(exam.starts_at)}."
    if exam.is_mock and not exam.ends_at:
        return f"New mock test: {exam.title}", f"You can practise any time from {_when(exam.starts_at)}."
    if exam.kind in Exam.SUBMISSION_KINDS and exam.ends_at:
        return (
            f"New exam: {exam.title}",
            f"{what}: send it in between {_when(exam.starts_at)} and {_when(exam.ends_at)}. Open Exams for details.",
        )
    return f"New exam: {exam.title}", f"{what} on {_when(exam.starts_at)}. Open Exams for details."


@shared_task
def notify_exam_students(exam_id, event, stamp):
    """event: published, time_changed or results. stamp keeps a repeated run from notifying twice."""
    exam = Exam.objects.filter(pk=exam_id, status=Exam.Status.PUBLISHED).first()
    if not exam:
        return 0
    ids = exam_student_ids(exam)
    if event == "results":
        ids &= set(
            ExamAttempt.objects.filter(exam=exam, status=ExamAttempt.Status.MARKED)
            .values_list("student_id", flat=True)
        )
    return _send(exam, event, stamp, ids)


def _send(exam, event, stamp, ids):
    """How many students were told now (one told before is not told again)."""
    title, body = _message(exam, event)
    sent = 0
    for student in students_map(ids).values():
        try:
            _, created = NotificationService.create_notification(
                recipient=student,
                title=title[:255],
                body=body,
                notification_type=NotificationType.EXAM,
                action_url=f"/exams/{exam.id}",
                idempotency_key=f"exam:{exam.id}:{event}:{stamp}:{student.id}",
            )
            sent += int(created)
        except Exception:
            logger.exception("Exam %s: could not notify one student (%s)", exam.id, event)
    return sent


@shared_task
def send_exam_reminders():
    """
    Every few minutes (celery beat): "open now" when an exam starts, and "closing soon" before a
    long one ends, to students who still have to take it. Each student gets each notice once.
    """
    now = timezone.now()
    exams = Exam.objects.filter(status=Exam.Status.PUBLISHED).exclude(kind__in=Exam.LIVE_KINDS)
    sent = 0
    opening = exams.filter(
        starts_at__gt=now - OPEN_NOTICE_WINDOW, starts_at__lte=now,
        # Published after it started: the "new exam" notice already said so.
        published_at__lt=F('starts_at'),
    ).filter(Q(ends_at__isnull=True) | Q(ends_at__gt=now))
    for exam in opening:
        started = set(exam.attempts.values_list("student_id", flat=True))
        sent += _send(exam, "open", exam.starts_at.isoformat(), exam_student_ids(exam) - started)
    closing = exams.exclude(kind=Exam.Kind.MOCK).filter(ends_at__gt=now, ends_at__lte=now + CLOSING_NOTICE)
    for exam in closing:
        if exam.ends_at - exam.starts_at < LONG_EXAM:
            continue
        handed_in = set(
            exam.attempts.exclude(status=ExamAttempt.Status.IN_PROGRESS).values_list("student_id", flat=True)
        )
        sent += _send(exam, "closing", exam.ends_at.isoformat(), exam_student_ids(exam) - handed_in)
    return sent


def notify_later(exam, event, moment):
    """After the change is saved. A notification problem never fails the teacher's action."""
    stamp = moment.isoformat()

    def _enqueue():
        try:
            notify_exam_students.delay(exam.id, event, stamp)
        except Exception:
            logger.exception("Exam %s: could not queue notifications (%s)", exam.id, event)

    transaction.on_commit(_enqueue)
