"""
Admin "Daily Check": for one day (India time), which classes still miss the
teacher's attendance, the class report or the recording, and how every
student of each finished class came out. Read-only: nothing is written.

A class counts once it has finished (COMPLETED, or its scheduled end has
passed). "Attendance added" means a teacher or admin saved attendance for at
least one student (the save sets is_manual_override), or the teacher closed
the class. A class the teacher said did not happen, or that an admin excused,
is not counted as missing anything.
"""
from collections import defaultdict
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings
from django.contrib.auth import get_user_model

from courses.models import (
    Attendance, CourseInstructor, Enrollment, LiveBatchStudent, LiveClass, LiveClassReport,
)
from courses.services.attendance_identity import excluded_user_reason, roster_cutoff
from courses.services.attendance_outcome import display_status

DAY_TZ = ZoneInfo("Asia/Kolkata")
WEEK_DAYS = 7


def day_bounds(day):
    start = datetime.combine(day, time.min, tzinfo=DAY_TZ)
    return start, start + timedelta(days=1)


def _name(user):
    if not user:
        return ""
    return f"{user.first_name or ''} {user.last_name or ''}".strip() or user.username


def _teacher(lc):
    if lc.substitute_instructor_id:
        return lc.substitute_instructor
    if lc.instructor_id:
        return lc.instructor
    return lc.batch.instructor if lc.batch_id and lc.batch else None


def _batch_label(batch):
    if not batch:
        return ""
    kind = "One-to-One" if batch.batch_type == "ONE_TO_ONE" else "Group"
    return f"{kind} Batch #{batch.id}"


def _finished(lc, now):
    if lc.status == LiveClass.ClassStatus.COMPLETED:
        return True
    return lc.scheduled_start + timedelta(minutes=lc.duration_minutes or 60) <= now


def _state(lc, now):
    closeout = getattr(lc, "closeout", None)
    if lc.status == LiveClass.ClassStatus.CANCELLED:
        return "cancelled"
    if closeout is not None and closeout.not_held and closeout.closed_at:
        return "not_held"
    if closeout is not None and closeout.excused_at:
        return "excused"
    if _finished(lc, now):
        return "finished"
    if lc.status == LiveClass.ClassStatus.LIVE or lc.scheduled_start <= now:
        return "live"
    return "upcoming"


def _classes(start, end):
    return list(
        LiveClass.objects.filter(scheduled_start__gte=start, scheduled_start__lt=end)
        .select_related(
            "course", "batch", "batch__instructor", "batch__mentor",
            "instructor", "substitute_instructor", "report", "report__teacher", "closeout", "closeout__teacher",
        )
        .prefetch_related("batch__substitute_teachers")
        .order_by("scheduled_start", "id")
    )


def _teacher_attendance(class_ids):
    """class id -> (marked_by user or None, latest marked_at) for teacher/admin-saved rows."""
    out = {}
    rows = (
        Attendance.objects.filter(live_class_id__in=class_ids, is_manual_override=True)
        .select_related("marked_by").order_by("marked_at")
    )
    for att in rows:
        out[att.live_class_id] = (att.marked_by, att.marked_at)
    return out


def _rosters(classes):
    """class id -> [users], same rules as attendance_outcome.display_roster, in bulk."""
    User = get_user_model()
    batch_ids = {lc.batch_id for lc in classes if lc.batch_id}
    course_ids = {lc.course_id for lc in classes if not lc.batch_id and lc.course_id}
    # batch id -> [(student id, joined at)]; each class keeps only students who had joined
    # by its end (see roster_cutoff).
    members = defaultdict(list)
    for b, s, joined in LiveBatchStudent.objects.filter(batch_id__in=batch_ids).values_list("batch_id", "student_id", "created_at"):
        members[b].append((s, joined))
    by_course = defaultdict(set)
    for c, u in Enrollment.objects.filter(course_id__in=course_ids).values_list("course_id", "user_id"):
        by_course[c].add(u)
    staff_by_course = defaultdict(set)
    for c, u in CourseInstructor.objects.filter(
        course_id__in={lc.course_id for lc in classes}
    ).values_list("course_id", "user_id"):
        staff_by_course[c].add(u)
    batch_students = [{s for s, _ in rows} for rows in members.values()]
    wanted = set().union(*batch_students, *by_course.values()) if (batch_students or by_course) else set()
    users = {u.pk: u for u in User.objects.filter(pk__in=wanted, is_active=True)}
    out = {}
    for lc in classes:
        staff = {lc.instructor_id, lc.substitute_instructor_id} | staff_by_course.get(lc.course_id, set())
        if lc.batch_id and lc.batch:
            staff |= {lc.batch.instructor_id, lc.batch.mentor_id}
            staff |= {u.pk for u in lc.batch.substitute_teachers.all()}  # prefetched
        staff.discard(None)
        lc._teaching_staff_ids = staff  # read by excluded_user_reason
        if lc.batch_id:
            cutoff = roster_cutoff(lc)
            ids = {s for s, joined in members.get(lc.batch_id, []) if cutoff is None or joined <= cutoff}
        else:
            ids = by_course.get(lc.course_id, set())
        out[lc.id] = sorted(
            (users[i] for i in ids if i in users and not excluded_user_reason(users[i], lc)),
            key=lambda u: _name(u).lower(),
        )
    return out


def _students(lc, roster, records):
    """Every roster student plus anyone with a record, with the outcome shown to people."""
    rows = []
    seen = set()
    for att in records:
        seen.add(att.student_id)
        rows.append({
            "id": att.student_id,
            "name": _name(att.student),
            "phone": att.student.phone_number or "",
            "status": display_status(att),
            "minutes": att.duration_minutes or 0,
            "by_teacher": bool(att.is_manual_override),
            "in_batch": any(u.pk == att.student_id for u in roster),
        })
    for u in roster:
        if u.pk in seen:
            continue
        rows.append({
            "id": u.pk, "name": _name(u), "phone": u.phone_number or "",
            "status": Attendance.Status.NOT_VERIFIED, "minutes": 0, "by_teacher": False, "in_batch": True,
        })
    rows.sort(key=lambda r: r["name"].lower())
    return rows


def _iso(dt):
    return dt.isoformat() if dt else None


def build_day(day, now):
    start, end = day_bounds(day)
    classes = _classes(start, end)
    ids = [lc.id for lc in classes]
    teacher_att = _teacher_attendance(ids)
    finished = [lc for lc in classes if _state(lc, now) == "finished"]
    rosters = _rosters(finished) if finished else {}
    records = defaultdict(list)
    for att in (
        Attendance.objects.filter(live_class_id__in=[lc.id for lc in finished])
        .select_related("student").prefetch_related("sessions")
    ):
        records[att.live_class_id].append(att)

    summary = defaultdict(int)
    teachers = {}
    out = []
    for lc in classes:
        state = _state(lc, now)
        teacher = _teacher(lc)
        report = getattr(lc, "report", None)
        closeout = getattr(lc, "closeout", None)
        marked = teacher_att.get(lc.id)
        attendance_added = bool(marked) or bool(closeout and closeout.closed_at and not closeout.not_held)
        due = state == "finished"
        item = {
            "id": lc.id,
            "title": lc.title,
            "course_id": lc.course_id,
            "course_title": lc.course.title if lc.course_id else "",
            "batch_id": lc.batch_id,
            "batch_label": _batch_label(lc.batch),
            "teacher_id": teacher.pk if teacher else None,
            "teacher_name": _name(teacher),
            "teacher_phone": (teacher.phone_number or "") if teacher else "",
            "mentor_name": _name(lc.batch.mentor) if lc.batch_id and lc.batch and lc.batch.mentor_id else "",
            "scheduled_start": _iso(lc.scheduled_start),
            "duration_minutes": lc.duration_minutes,
            "status": lc.status,
            "state": state,
            "attendance_added": attendance_added,
            "attendance_by": _name(marked[0]) if marked else (_name(closeout.teacher) if attendance_added and closeout else ""),
            "attendance_at": _iso(marked[1]) if marked else (_iso(closeout.closed_at) if attendance_added and closeout else None),
            "report_added": report is not None,
            "report_by": _name(report.teacher) if report else "",
            "report_at": _iso(report.created_at) if report else None,
            "has_recording": bool(lc.recording_url),
            "recording_status": lc.recording_status,
            "not_held_reason": closeout.not_held_reason if state == "not_held" else "",
            "excuse_reason": closeout.excuse_reason if state == "excused" else "",
            "students": [],
            "counts": {"students": 0, "present": 0, "late": 0, "absent": 0, "not_verified": 0, "excused": 0},
        }
        summary["classes"] += 1
        summary[state] += 1
        if due:
            students = _students(lc, rosters.get(lc.id, []), records.get(lc.id, []))
            item["students"] = students
            c = item["counts"]
            c["students"] = len(students)
            for s in students:
                key = s["status"].lower()
                if key in c:
                    c[key] += 1
            summary["students"] += c["students"]
            summary["students_present"] += c["present"] + c["late"]
            summary["students_absent"] += c["absent"]
            summary["students_not_verified"] += c["not_verified"]
            summary["students_excused"] += c["excused"]
            if not attendance_added:
                summary["attendance_missing"] += 1
            if not item["report_added"]:
                summary["report_missing"] += 1
            if not item["has_recording"]:
                summary["recording_missing"] += 1
            if attendance_added and item["report_added"]:
                summary["complete"] += 1
        key = item["teacher_id"] or 0
        t = teachers.setdefault(key, {
            "teacher_id": item["teacher_id"], "name": item["teacher_name"] or "No teacher",
            "phone": item["teacher_phone"], "classes": 0, "finished": 0,
            "attendance_missing": 0, "report_missing": 0,
        })
        t["classes"] += 1
        if due:
            t["finished"] += 1
            t["attendance_missing"] += 0 if attendance_added else 1
            t["report_missing"] += 0 if item["report_added"] else 1
        out.append(item)

    teacher_rows = sorted(
        teachers.values(),
        key=lambda t: (-(t["attendance_missing"] + t["report_missing"]), t["name"].lower()),
    )
    keys = (
        "classes", "finished", "complete", "live", "upcoming", "cancelled", "not_held", "excused",
        "attendance_missing", "report_missing", "recording_missing",
        "students", "students_present", "students_absent", "students_not_verified", "students_excused",
    )
    return {
        "date": day.isoformat(),
        "timezone": "Asia/Kolkata",
        "generated_at": _iso(now),
        "summary": {k: summary.get(k, 0) for k in keys},
        "classes": out,
        "teachers": teacher_rows,
        "week": build_week(day, now),
    }


def build_week(last_day, now):
    """Class-level counts for the 7 days ending on last_day (cheap: no student rows)."""
    first = last_day - timedelta(days=WEEK_DAYS - 1)
    start, _ = day_bounds(first)
    _, end = day_bounds(last_day)
    classes = list(
        LiveClass.objects.filter(scheduled_start__gte=start, scheduled_start__lt=end)
        .select_related("closeout")
    )
    ids = [lc.id for lc in classes]
    manual = set(
        Attendance.objects.filter(live_class_id__in=ids, is_manual_override=True)
        .values_list("live_class_id", flat=True).distinct()
    )
    reported = set(LiveClassReport.objects.filter(live_class_id__in=ids).values_list("live_class_id", flat=True))
    days = {
        (first + timedelta(days=i)).isoformat(): {"classes": 0, "finished": 0, "complete": 0, "attendance_missing": 0, "report_missing": 0}
        for i in range(WEEK_DAYS)
    }
    for lc in classes:
        d = days.get(lc.scheduled_start.astimezone(DAY_TZ).date().isoformat())
        if d is None:
            continue
        state = _state(lc, now)
        if state == "cancelled":
            continue
        d["classes"] += 1
        if state != "finished":
            continue
        d["finished"] += 1
        closeout = getattr(lc, "closeout", None)
        closed = bool(closeout and closeout.closed_at and not closeout.not_held)
        has_att = lc.id in manual or closed
        if not has_att:
            d["attendance_missing"] += 1
        if lc.id not in reported:
            d["report_missing"] += 1
        if has_att and lc.id in reported:
            d["complete"] += 1
    return [{"date": k, **v} for k, v in days.items()]
