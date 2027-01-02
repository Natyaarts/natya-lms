"""
What an attendance record means to people: the single place the website,
the mobile app and the attendance APIs get a student's attendance outcome.

  PRESENT / LATE  verified attendance (Zoom evidence meeting the rules, or a
                  teacher/admin decision);
  EXCUSED         a teacher/admin decision;
  ABSENT          only when confirmed: marked by a teacher/admin, or decided
                  by a finalized Zoom reconciliation (an identified student
                  below the threshold, or a no-show when every Zoom joiner was
                  identified);
  NOT_VERIFIED    not enough evidence to decide. Never shown as absent.

Older code created ABSENT rows as placeholders whenever a class list or an
attendance screen was opened, a class ended, a recording was synced or a
student tapped Join. Those rows are not changed in the database; they are
reported as NOT_VERIFIED when they carry one of those paths' fixed notes and
nothing confirms them (not a manual decision, never Zoom-finalized, no Zoom
sessions). Any other ABSENT is shown as ABSENT.
"""
from courses.models import Attendance

NOT_VERIFIED = Attendance.Status.NOT_VERIFIED


def _sessions_exist(att):
    cache = getattr(att, '_prefetched_objects_cache', None) or {}
    if 'sessions' in cache:
        return len(cache['sessions']) > 0
    return att.sessions.exists()


def has_attendance_evidence(att):
    """Zoom sessions (webhook, report or admin-linked) or an admin-entered duration."""
    return bool(att.is_duration_manual_override) or _sessions_exist(att)


# Notes written by the old automatic code paths, and by nothing else: the
# teacher Save always replaced the notes with the submitted text (before
# 2026-11-03 it had no manual flag, so the notes are what tells them apart).
LEGACY_PLACEHOLDER_NOTES = (
    "Did not attend the session",                         # opening lists / attendance screens, ending a class
    "Automatically marked ABSENT on session completion",  # recording sync
)
LEGACY_JOIN_NOTE_PREFIX = "Joined session link at "       # tapping Join (followed by HH:MM)


def is_legacy_placeholder_note(notes):
    notes = notes or ""
    return notes in LEGACY_PLACEHOLDER_NOTES or notes.startswith(LEGACY_JOIN_NOTE_PREFIX)


def is_unconfirmed_absent(att):
    """
    A stored ABSENT written by an old automatic placeholder path and never
    confirmed (not a manual decision, never Zoom-finalized, no Zoom sessions).
    Every other ABSENT -- including teacher decisions saved before the manual
    flag existed -- is a real ABSENT.
    """
    return (
        att.status == Attendance.Status.ABSENT
        and is_legacy_placeholder_note(att.notes)
        and not att.is_manual_override
        and att.reconciliation_status != 'RECONCILED'
        and not _sessions_exist(att)
    )


def display_status(att):
    """The outcome to show for a stored record (the stored value is never changed)."""
    if att is None:
        return NOT_VERIFIED
    if is_unconfirmed_absent(att):
        return NOT_VERIFIED
    return att.status


def suggested_status(att, metrics):
    """Threshold suggestion for the admin screen; no suggestion of ABSENT without any evidence."""
    if att is None or not has_attendance_evidence(att):
        return NOT_VERIFIED
    return metrics["suggested_status"]


def display_roster(live_class):
    """
    Students listed on attendance screens: the class's batch students who had
    joined it by the time the class ended, plus a one-day grace (the course enrollments only when the
    class has no batch), active accounts, teachers/staff/excluded accounts left
    out. Display only -- automatic ABSENT uses attendance_identity.class_roster.
    """
    from django.contrib.auth import get_user_model
    from courses.models import Enrollment, LiveBatchStudent
    from courses.services.attendance_identity import excluded_user_reason, joined_by_class_end

    if live_class.batch_id:
        ids = joined_by_class_end(
            LiveBatchStudent.objects.filter(batch_id=live_class.batch_id), live_class
        ).values_list("student_id", flat=True)
    elif live_class.course_id:
        ids = Enrollment.objects.filter(course_id=live_class.course_id).values_list("user_id", flat=True)
    else:
        return []
    users = get_user_model().objects.filter(pk__in=set(ids), is_active=True)
    return [u for u in users if not excluded_user_reason(u, live_class)]


def roster_without_records(live_class, existing_student_ids):
    """Roster students (display_roster) with no attendance record, for read-only display."""
    existing = set(existing_student_ids)
    return sorted((u for u in display_roster(live_class) if u.pk not in existing), key=lambda u: u.pk)


def student_display_name(user):
    return f"{user.first_name} {user.last_name}".strip() or user.username


def virtual_record(live_class, student):
    """
    API representation (AttendanceSerializer shape) of a roster student who has
    no attendance record: NOT_VERIFIED, nothing is written to the database.
    """
    metrics = live_class.calculate_attendance_metrics(0)
    return {
        'id': None,
        'live_class': live_class.id,
        'student': student.id,
        'student_name': student_display_name(student),
        'status': NOT_VERIFIED,
        'recorded_status': None,
        'duration_minutes': 0,
        'joined_at': None,
        'left_at': None,
        'marked_by': None,
        'marked_at': None,
        'notes': '',
        'attendance_percentage': metrics['attendance_percentage'],
        'suggested_status': NOT_VERIFIED,
    }
