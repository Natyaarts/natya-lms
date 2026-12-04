"""
Who may conduct an exam, and which students it is for.

Both always follow the live batches of the exam, never a stored list:
  - admins see and manage every exam;
  - a teacher (a batch's instructor or substitute teacher) sees the exams of the classes
    they teach, marks those students, and manages an exam when they teach all its classes;
  - students are the batch's active students whose access to the course is not paused.
"""
from django.contrib.auth import get_user_model
from django.db.models import Q

from courses.models import CourseAccessPause, LiveBatch, LiveBatchStudent
from courses.services.class_lists import without_extra_batches
from courses.services.course_pause import paused_course_ids

from .models import Exam, ExamAttempt


def is_exam_admin(user):
    return bool(user.is_superuser or user.is_staff)


def taught_batches(user):
    """The classes whose exams this user conducts."""
    batches = LiveBatch.objects.order_by()
    if is_exam_admin(user):
        return batches
    return batches.filter(
        pk__in=LiveBatch.objects.filter(Q(instructor=user) | Q(substitute_teachers=user)).order_by().values("pk")
    )


def conducted_exams(user):
    """Exams this user can open on the teacher side."""
    if is_exam_admin(user):
        return Exam.objects.all()
    return Exam.objects.filter(
        pk__in=Exam.objects.filter(batches__in=taught_batches(user)).order_by().values("pk")
    )


def can_manage(user, exam):
    """Edit, publish and give out results: a teacher must teach every class of the exam."""
    if is_exam_admin(user):
        return True
    wanted = set(exam.batches.order_by().values_list("pk", flat=True))
    return bool(wanted) and wanted == set(
        taught_batches(user).filter(pk__in=wanted).values_list("pk", flat=True)
    )


def display_name(user):
    return user.get_full_name().strip() or user.username


def _paused_pairs(course_ids):
    return set(
        CourseAccessPause.objects.filter(course_id__in=course_ids, resumed_at__isnull=True)
        .values_list("course_id", "student_id")
    )


def class_rows(user, keep=()):
    """The classes a teacher (or admin) can set an exam for."""
    batches = list(taught_batches(user).select_related("course").order_by("id"))
    students, names = {}, {}
    for row in (
        LiveBatchStudent.objects.filter(batch_id__in=[b.id for b in batches], student__is_active=True)
        .select_related("student").order_by("id")
    ):
        students.setdefault(row.batch_id, set()).add(row.student_id)
        names[row.batch_id] = display_name(row.student)
    paused = _paused_pairs({b.course_id for b in batches})
    kept = without_extra_batches(batches, students, keep=set(keep))
    labels = class_labels(kept, names)
    rows = [
        {
            "id": b.id,
            "label": labels[b.id],
            "is_group": b.batch_type == LiveBatch.BatchType.GROUP,
            "student_count": sum((b.course_id, s) not in paused for s in students[b.id]),
        }
        for b in kept
    ]
    return sorted(rows, key=lambda r: (r["label"].lower(), r["id"]))


def class_labels(batches, student_names=None):
    """{batch id: name a teacher recognises}. One-to-one classes carry the student's name."""
    if student_names is None:
        student_names = {
            row.batch_id: display_name(row.student)
            for row in LiveBatchStudent.objects.filter(
                batch__in=[b for b in batches if b.batch_type == LiveBatch.BatchType.ONE_TO_ONE]
            ).select_related("student").order_by()
        }
    groups = {}
    for b in batches:
        if b.batch_type == LiveBatch.BatchType.GROUP:
            groups[b.course_id] = groups.get(b.course_id, 0) + 1
    labels = {}
    for b in batches:
        label = b.course.title
        if b.batch_type == LiveBatch.BatchType.ONE_TO_ONE:
            label = f"{label} - {student_names.get(b.id, 'one to one')}"
        elif groups[b.course_id] > 1:
            label = f"{label} - Batch #{b.id}"
        labels[b.id] = label
    return labels


def students_by_exam(exams, batch_ids=None):
    """
    {exam id: {student id: set of batch ids}}. batch_ids limits it to those classes (a
    teacher who takes only some of the exam's classes sees only those students).
    """
    links = list(
        Exam.batches.through.objects.filter(exam_id__in=[e.id for e in exams])
        .values_list("exam_id", "livebatch_id")
    )
    if batch_ids is not None:
        links = [(e, b) for e, b in links if b in batch_ids]
    members = {}
    for batch_id, course_id, student_id in (
        LiveBatchStudent.objects.filter(batch_id__in={b for _, b in links}, student__is_active=True)
        .order_by().values_list("batch_id", "batch__course_id", "student_id")
    ):
        members.setdefault(batch_id, []).append((course_id, student_id))
    paused = _paused_pairs({c for rows in members.values() for c, _ in rows})
    result = {e.id: {} for e in exams}
    for exam_id, batch_id in links:
        for course_id, student_id in members.get(batch_id, []):
            if (course_id, student_id) not in paused:
                result[exam_id].setdefault(student_id, set()).add(batch_id)
    return result


def exam_student_ids(exam):
    return set(students_by_exam([exam])[exam.id])


def marking_batch_ids(user, exam):
    """The exam's classes whose students this user may see; None means all of them."""
    if is_exam_admin(user):
        return None
    return set(taught_batches(user).filter(exams=exam).values_list("pk", flat=True))


def visible_attempts(user, exam):
    """Papers of this exam the teacher/admin may open."""
    attempts = ExamAttempt.objects.filter(exam=exam)
    batch_ids = marking_batch_ids(user, exam)
    if batch_ids is None or batch_ids == set(exam.batches.order_by().values_list("pk", flat=True)):
        return attempts  # Teaches every class: also papers of students who left since.
    return attempts.filter(
        student_id__in=LiveBatchStudent.objects.filter(batch_id__in=batch_ids).order_by().values("student_id")
    )


def exams_of_student(user):
    """Published exams of the student's classes, plus ones they have already taken."""
    paused = paused_course_ids(user)
    batch_ids = (
        LiveBatchStudent.objects.filter(student=user).exclude(batch__course_id__in=paused)
        .order_by().values("batch_id")
    )
    mine = Exam.objects.filter(batches__in=batch_ids).order_by().values("pk")
    taken = Exam.objects.filter(attempts__student=user).exclude(
        pk__in=Exam.objects.filter(batches__course_id__in=paused).order_by().values("pk")
    ).order_by().values("pk")
    return Exam.objects.filter(status=Exam.Status.PUBLISHED).filter(Q(pk__in=mine) | Q(pk__in=taken))


def is_exam_student(user, exam):
    """In one of the exam's classes now, with access to that course not paused."""
    return (
        LiveBatchStudent.objects.filter(batch__exams=exam, student=user)
        .exclude(batch__course_id__in=paused_course_ids(user)).exists()
    )


def students_map(ids):
    return get_user_model().objects.in_bulk(ids)
