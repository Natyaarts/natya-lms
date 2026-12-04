import logging
from zoneinfo import ZoneInfo

from celery import shared_task
from django.db import transaction

from notifications.models import NotificationType
from notifications.services import NotificationService

from .access import exam_student_ids, students_map
from .models import Exam, ExamAttempt

logger = logging.getLogger(__name__)
INDIA = ZoneInfo("Asia/Kolkata")


def _when(moment):
    local = moment.astimezone(INDIA)
    clock = local.strftime("%I:%M %p").lstrip("0")
    return f"{local.strftime('%a')} {local.day} {local.strftime('%b %Y')}, {clock} (India time)"


def _message(exam, event):
    if event == "results":
        return f"Results are out: {exam.title}", "Your marks are ready. Open Exams to see them."
    what = exam.get_kind_display()
    if event == "time_changed":
        return f"Time changed: {exam.title}", f"This {what.lower()} now starts on {_when(exam.starts_at)}."
    if exam.is_mock and not exam.ends_at:
        return f"New mock test: {exam.title}", f"You can practise any time from {_when(exam.starts_at)}."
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
    title, body = _message(exam, event)
    sent = 0
    for student in students_map(ids).values():
        try:
            NotificationService.create_notification(
                recipient=student,
                title=title[:255],
                body=body,
                notification_type=NotificationType.EXAM,
                action_url=f"/exams/{exam.id}",
                idempotency_key=f"exam:{exam.id}:{event}:{stamp}:{student.id}",
            )
            sent += 1
        except Exception:
            logger.exception("Exam %s: could not notify one student (%s)", exam_id, event)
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
