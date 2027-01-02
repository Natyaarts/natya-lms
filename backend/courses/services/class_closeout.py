"""
Closing a class: after a class ends its teacher must confirm attendance and
write the class report (or say the class did not happen). Required only for
classes starting on or after settings.CLASS_CLOSEOUT_REQUIRED_FROM.

Deadline: midnight (India time) of the day the class ends, and never less
than MIN_HOURS_TO_CLOSE after the end. A late close-out is still accepted;
it is only marked late.
"""
import datetime
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from courses.models import Attendance, ClassCloseout, LiveBatchStudent, LiveClass, LiveClassReport

DEADLINE_TZ = ZoneInfo("Asia/Kolkata")
MIN_HOURS_TO_CLOSE = 2
STATUSES = list(Attendance.MANUAL_STATUSES)  # what a teacher can choose (never NOT_VERIFIED)
REPORT_FIELDS = ("topics_covered", "student_engagement", "engagement_notes", "homework_instructions", "areas_of_improvement")
ENGAGEMENTS = [s for s, _ in LiveClassReport.EngagementLevel.choices]


class CloseoutError(Exception):
    """A problem the teacher can fix; the message is shown as is."""


def required_from():
    value = getattr(settings, "CLASS_CLOSEOUT_REQUIRED_FROM", "") or ""
    if isinstance(value, datetime.datetime):
        return value
    parsed = parse_datetime(str(value).strip()) if str(value).strip() else None
    if parsed and timezone.is_naive(parsed):
        parsed = timezone.make_aware(parsed, DEADLINE_TZ)
    return parsed


def class_end(lc):
    return lc.scheduled_start + datetime.timedelta(minutes=lc.duration_minutes or 60)


def deadline(lc):
    end = class_end(lc)
    local_end = end.astimezone(DEADLINE_TZ)
    midnight = datetime.datetime.combine(local_end.date() + datetime.timedelta(days=1), datetime.time.min, DEADLINE_TZ)
    return max(midnight, end + datetime.timedelta(hours=MIN_HOURS_TO_CLOSE))


def responsible_teacher_id(lc):
    """Who has to close the class: the substitute when there is one, else the class (or batch) teacher."""
    if lc.substitute_instructor_id:
        return lc.substitute_instructor_id
    if lc.instructor_id:
        return lc.instructor_id
    return lc.batch.instructor_id if lc.batch_id and lc.batch else None


def _responsible_q(user_id):
    return (
        Q(substitute_instructor_id=user_id)
        | Q(substitute_instructor__isnull=True, instructor_id=user_id)
        | Q(substitute_instructor__isnull=True, instructor__isnull=True, batch__instructor_id=user_id)
    )


def requires_closeout(lc, now=None):
    start = required_from()
    if not start or lc.scheduled_start < start:
        return False
    if lc.status == LiveClass.ClassStatus.CANCELLED or lc.is_recording_only:
        return False
    return class_end(lc) <= (now or timezone.now())


def open_classes(now=None):
    """Classes that need closing and are not closed yet (all teachers)."""
    now = now or timezone.now()
    start = required_from()
    if not start:
        return LiveClass.objects.none()
    qs = (
        LiveClass.objects.filter(scheduled_start__gte=start, scheduled_start__lte=now, is_recording_only=False)
        .exclude(status=LiveClass.ClassStatus.CANCELLED)
        .exclude(closeout__closed_at__isnull=False)
        .exclude(closeout__excused_at__isnull=False)
        .select_related("course", "batch", "instructor", "substitute_instructor")
        .order_by("scheduled_start")
    )
    return [lc for lc in qs if class_end(lc) <= now]


def pending_for(user, now=None):
    now = now or timezone.now()
    start = required_from()
    if not start or not user or not user.is_authenticated:
        return []
    qs = (
        LiveClass.objects.filter(_responsible_q(user.id), scheduled_start__gte=start, scheduled_start__lte=now, is_recording_only=False)
        .exclude(status=LiveClass.ClassStatus.CANCELLED)
        .exclude(closeout__closed_at__isnull=False)
        .exclude(closeout__excused_at__isnull=False)
        .select_related("course", "batch")
        .order_by("scheduled_start")
    )
    return [lc for lc in qs if class_end(lc) <= now]


def class_summary(lc, now=None):
    now = now or timezone.now()
    due = deadline(lc)
    co = ClassCloseout.objects.filter(live_class=lc).first()
    return {
        "id": lc.id,
        "title": lc.title,
        "course_title": lc.course.title if lc.course_id else "",
        "batch_name": getattr(lc.batch, "name", "") if lc.batch_id else "",
        "scheduled_start": lc.scheduled_start,
        "ends_at": class_end(lc),
        "deadline": due,
        "overdue": now > due,
        "has_report": LiveClassReport.objects.filter(live_class=lc).exists(),
        "closed_at": co.closed_at if co else None,
        "not_held": bool(co and co.not_held),
        "excused": bool(co and co.excused_at),
        "makeup_start": co.makeup_class.scheduled_start if co and co.makeup_class_id else None,
    }


def _name(user):
    full = f"{user.first_name or ''} {user.last_name or ''}".strip()
    return full or user.username


def roster(lc):
    """Students of the class (batch students + anyone with an attendance row) with their current status. No writes."""
    rows = {a.student_id: a for a in Attendance.objects.filter(live_class=lc).select_related("student")}
    people = {}
    if lc.batch_id:
        from courses.services.attendance_identity import joined_by_class_end
        for lbs in joined_by_class_end(LiveBatchStudent.objects.filter(batch_id=lc.batch_id), lc).select_related("student"):
            if lbs.student:
                people[lbs.student_id] = lbs.student
    for sid, a in rows.items():
        people.setdefault(sid, a.student)
    out = []
    for sid, user in people.items():
        a = rows.get(sid)
        had_evidence = bool(a and (
            a.is_manual_override or a.duration_minutes or a.joined_at or a.first_joined_at
            or a.reconciliation_status == 'RECONCILED'
        ))
        out.append({
            "student": sid,
            "name": _name(user),
            "status": a.status if a and had_evidence else None,
            "minutes": a.duration_minutes if a else 0,
            "from_zoom": bool(a and not a.is_manual_override and had_evidence),
            "notes": a.notes if a and a.is_manual_override else "",
        })
    out.sort(key=lambda r: r["name"].lower())
    return out


def can_close(user, lc):
    if not user or not user.is_authenticated:
        return False
    if user.is_superuser or user.is_staff:
        return True
    from courses.services.batch_teachers import teaches_live_class
    return teaches_live_class(user, lc)


def _validate_report(report):
    report = report or {}
    topics = (report.get("topics_covered") or "").strip()
    if not topics:
        raise CloseoutError("Write what was covered in the class.")
    engagement = report.get("student_engagement")
    if engagement not in ENGAGEMENTS:
        raise CloseoutError("Choose how engaged the students were.")
    clean = {"topics_covered": topics, "student_engagement": engagement}
    for f in ("engagement_notes", "homework_instructions", "areas_of_improvement"):
        clean[f] = (report.get(f) or "").strip()
    return clean


def _validate_attendance(lc, attendance):
    if not isinstance(attendance, list):
        raise CloseoutError("Attendance is missing.")
    expected = {r["student"] for r in roster(lc)}
    given = {}
    for rec in attendance:
        if not isinstance(rec, dict):
            raise CloseoutError("Attendance is not in the right format.")
        try:
            sid = int(rec.get("student"))
        except (TypeError, ValueError):
            raise CloseoutError("Attendance has an unknown student.")
        if sid not in expected:
            raise CloseoutError("Attendance has a student who is not in this class.")
        if rec.get("status") not in STATUSES:
            raise CloseoutError("Choose Present, Late, Absent or Excused for every student.")
        given[sid] = {"status": rec["status"], "notes": (rec.get("notes") or "").strip()[:500]}
    missing = expected - set(given)
    if missing:
        raise CloseoutError(f"Mark attendance for every student ({len(missing)} not marked).")
    return given


def submit(lc, user, attendance, report, now=None):
    """Save attendance + report and close the class, all or nothing."""
    now = now or timezone.now()
    if not can_close(user, lc):
        raise PermissionError("Only the class teacher or an admin can close this class.")
    if lc.status == LiveClass.ClassStatus.CANCELLED:
        raise CloseoutError("This class was cancelled.")
    if class_end(lc) > now:
        raise CloseoutError("You can close the class after it ends.")
    clean_report = _validate_report(report)
    marks = _validate_attendance(lc, attendance)

    with transaction.atomic():
        existing = {a.student_id: a for a in Attendance.objects.select_for_update().filter(live_class=lc)}
        changes = 0
        for sid, mark in marks.items():
            a = existing.get(sid)
            if a is None:
                Attendance.objects.create(
                    live_class=lc, student_id=sid, status=mark["status"], notes=mark["notes"],
                    marked_by=user, is_manual_override=True,
                )
                if mark["status"] in (Attendance.Status.PRESENT, Attendance.Status.LATE):
                    changes += 1
                continue
            if a.status != mark["status"]:
                changes += 1
            a.status = mark["status"]
            if mark["notes"]:
                a.notes = mark["notes"]
            a.marked_by = user
            a.is_manual_override = True
            a.save()

        rep, created = LiveClassReport.objects.get_or_create(
            live_class=lc, defaults={**clean_report, "teacher": user},
        )
        if not created:
            for f, v in clean_report.items():
                setattr(rep, f, v)
            if not rep.teacher_id:
                rep.teacher = user
            rep.save()

        co, _ = ClassCloseout.objects.select_for_update().get_or_create(live_class=lc)
        co.teacher = user
        co.closed_at = now
        co.was_late = now > deadline(lc)
        co.attendance_changes = changes
        co.not_held = False
        co.not_held_reason = ""
        co.makeup_class = None
        co.save()
    return co


def _makeup(lc, user, makeup_class_id, now):
    if makeup_class_id in (None, ""):
        return None
    try:
        makeup = LiveClass.objects.get(pk=int(makeup_class_id))
    except (TypeError, ValueError, LiveClass.DoesNotExist):
        raise CloseoutError("The make-up class was not found.")
    same_group = makeup.batch_id == lc.batch_id if lc.batch_id else makeup.course_id == lc.course_id
    if makeup.pk == lc.pk or not same_group:
        raise CloseoutError("The make-up class must be for the same batch.")
    if makeup.status == LiveClass.ClassStatus.CANCELLED or makeup.scheduled_start <= now:
        raise CloseoutError("The make-up class must be in the future.")
    if not can_close(user, makeup):
        raise PermissionError("You cannot use that class as the make-up class.")
    return makeup


def mark_not_held(lc, user, reason, now=None, makeup_class_id=None):
    now = now or timezone.now()
    if not can_close(user, lc):
        raise PermissionError("Only the class teacher or an admin can close this class.")
    reason = (reason or "").strip()
    if len(reason) < 5:
        raise CloseoutError("Write why the class did not happen.")
    if class_end(lc) > now:
        raise CloseoutError("You can close the class after it ends.")
    makeup = _makeup(lc, user, makeup_class_id, now)
    with transaction.atomic():
        co, _ = ClassCloseout.objects.select_for_update().get_or_create(live_class=lc)
        co.teacher = user
        co.closed_at = now
        co.was_late = now > deadline(lc)
        co.not_held = True
        co.not_held_reason = reason[:1000]
        if makeup is not None:
            co.makeup_class = makeup
        co.save()
    return co


def excuse(lc, admin, reason, now=None):
    reason = (reason or "").strip()
    if not reason:
        raise CloseoutError("Write why this class does not need closing.")
    with transaction.atomic():
        co, _ = ClassCloseout.objects.select_for_update().get_or_create(live_class=lc)
        co.excused_at = now or timezone.now()
        co.excused_by = admin
        co.excuse_reason = reason[:1000]
        co.save()
    return co


def reopen(lc):
    """Admin: ask the teacher to close the class again."""
    ClassCloseout.objects.filter(live_class=lc).update(
        closed_at=None, excused_at=None, excused_by=None, excuse_reason="", not_held=False, not_held_reason="",
        was_late=False, makeup_class=None,
    )


def counts_as_closed_for_pay(lc):
    """Payroll: a class is payable once closed (and held) or excused. Classes before the start date always count."""
    if not requires_closeout(lc):
        return True
    co = ClassCloseout.objects.filter(live_class=lc).first()
    return bool(co and (co.excused_at or (co.closed_at and not co.not_held)))
