"""
Batch substitute teachers.

An admin can add substitute teachers to a live batch (LiveBatch.substitute_teachers)
besides its one assigned instructor. A substitute teacher of a batch:
  - sees the batch, its students and all its live classes;
  - can schedule classes in it: a class they schedule is created with them as the
    class's substitute_instructor, so Zoom hosting, the host Join link and teacher
    pay follow the existing per-class substitute rules;
  - can edit, start/host, mark attendance, write the report and attach a recording
    for the batch's classes, exactly like the batch's instructor.
Assigning/removing the batch's students and editing the batch itself stay with
admins and the batch's own instructor/mentor.
"""


def _authenticated(user):
    return bool(user and getattr(user, "is_authenticated", False))


def is_batch_substitute(user, batch):
    """True when `user` is one of the batch's substitute teachers."""
    if not batch or not _authenticated(user) or not getattr(batch, "pk", None):
        return False
    return batch.substitute_teachers.filter(pk=user.pk).exists()


def is_batch_teacher(user, batch):
    """The batch's assigned instructor or one of its substitute teachers."""
    if not batch or not _authenticated(user):
        return False
    return batch.instructor_id == user.id or is_batch_substitute(user, batch)


def teaches_live_class(user, live_class):
    """The class's instructor/substitute, or a teacher (instructor or substitute) of its batch."""
    if not live_class or not _authenticated(user):
        return False
    if user.id in (live_class.instructor_id, live_class.substitute_instructor_id):
        return True
    return is_batch_teacher(user, live_class.batch) if live_class.batch_id else False
