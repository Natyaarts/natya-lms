"""Shared rule for lists of a teacher's classes (chat groups, exams)."""


def without_extra_batches(batches, students, keep=()):
    """
    Scheduling a class can leave an extra batch behind: same course, same teacher, and the
    same students or only some of them. Returns the batches that have students, without those.

    students: {batch id: set of student ids}. keep: batch ids never left out (already in use).
    """
    kept, seen = [], {}
    with_students = [b for b in batches if students.get(b.id)]
    # Batches in use first, then the fullest, then the oldest.
    for b in sorted(with_students, key=lambda b: (b.id not in keep, -len(students[b.id]), b.id)):
        twins = seen.setdefault((b.course_id, b.instructor_id, b.batch_type), [])
        if b.id not in keep and any(students[b.id] <= students[t] for t in twins):
            continue
        twins.append(b.id)
        kept.append(b)
    return kept
