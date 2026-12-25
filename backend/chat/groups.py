"""
Class group chats: one per GROUP live batch.

Who belongs is always worked out from the batch itself, never from a stored list:
  - teachers: the batch's instructor, its mentor and its substitute teachers;
  - students: active students of the batch whose access to the course is not paused.
ConversationParticipant rows only hold read/mute state, so they are kept in step with
the batch here. Admins/staff already in a group are never removed from it.
"""
from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Count, F, Q

from courses.models import CourseAccessPause, LiveBatch, LiveBatchStudent
from courses.services.class_lists import without_extra_batches
from courses.services.course_pause import is_course_paused, paused_student_ids

from .models import Conversation, ConversationParticipant, ConversationType, Message

GROUP_TYPES = (ConversationType.BATCH_GROUP, ConversationType.COURSE_GROUP)


def _batch_groups():
    return Conversation.objects.filter(conversation_type=ConversationType.BATCH_GROUP)


def is_chat_admin(user):
    return bool(user.is_superuser or user.is_staff)


def admin_sender_label(user):
    """
    How others see an admin (not a teacher or mentor) who writes in a chat:
    their name with "(Admin)", so students know who answered.
    """
    if not user or not is_chat_admin(user) or user.is_teacher or user.is_mentor:
        return None
    name = (user.get_full_name() or "").strip()
    return f"{name} (Admin)" if name else "Natya Admin"


def is_team_member(user):
    """Admins, teachers and mentors (they already see student details elsewhere)."""
    return bool(
        user and user.is_authenticated
        and (is_chat_admin(user) or user.is_teacher or user.is_mentor)
    )


def _taught_by(user, prefix=""):
    return (
        Q(**{f"{prefix}instructor": user})
        | Q(**{f"{prefix}mentor": user})
        | Q(**{f"{prefix}substitute_teachers": user})
    )


def _taught_batches(user):
    return LiveBatch.objects.filter(_taught_by(user)).order_by()


def is_batch_chat_teacher(user, batch):
    return _taught_batches(user).filter(pk=batch.pk).exists()


def is_batch_chat_member(user, batch):
    if is_batch_chat_teacher(user, batch):
        return True
    return (
        LiveBatchStudent.objects.filter(batch=batch, student=user).exists()
        and not is_course_paused(user, batch.course_id)
    )


def shares_batch(user_a, user_b):
    """One of them teaches a live batch the other is a student of."""
    return (
        LiveBatchStudent.objects.filter(_taught_by(user_b, "batch__"), student=user_a).exists()
        or LiveBatchStudent.objects.filter(_taught_by(user_a, "batch__"), student=user_b).exists()
    )


def batch_contacts(user):
    """(students of the batches this user teaches, teachers of the batches they study in)."""
    people = get_user_model().objects.filter(is_active=True).exclude(pk=user.pk).select_related(
        "mentor_profile", "teacher_profile"
    )
    students = people.filter(
        pk__in=LiveBatchStudent.objects.filter(batch__in=_taught_batches(user).values("pk"))
        .order_by()
        .values("student_id")
    )
    teacher_ids = set()
    for row in (
        LiveBatch.objects.filter(
            pk__in=LiveBatchStudent.objects.filter(student=user).order_by().values("batch_id")
        )
        .order_by()
        .values_list("instructor_id", "mentor_id", "substitute_teachers")
    ):
        teacher_ids.update(row)
    teacher_ids.discard(None)
    return students, people.filter(pk__in=teacher_ids)


def can_access_conversation(user, conversation):
    """Read/send permission for one conversation (admins may oversee every one)."""
    if is_chat_admin(user):
        return True
    if conversation.conversation_type == ConversationType.BATCH_GROUP and conversation.batch_id:
        return is_batch_chat_member(user, conversation.batch)
    return conversation.participants.filter(user=user).exists()


def unread_counts(user):
    """{conversation id: messages from others this user has not read yet}."""
    rows = (
        Message.objects.filter(is_deleted=False)
        .exclude(sender=user)
        # Messages from people this user blocked are hidden, so not counted either.
        .exclude(sender__blocked_by__blocker=user)
        .filter(
            # One filter() call, so every condition is on this user's own participant row.
            Q(conversation__participants__user=user)
            & (
                Q(conversation__participants__last_read_at__isnull=True)
                | Q(created_at__gt=F("conversation__participants__last_read_at"))
            )
        )
        .order_by()
        .values("conversation_id")
        .annotate(unread=Count("id", distinct=True))
    )
    return {row["conversation_id"]: row["unread"] for row in rows}


def _batch_member_ids(batch):
    """(teacher ids, student ids) of the batch's group, active accounts only."""
    teacher_ids = set(batch.substitute_teachers.values_list("id", flat=True))
    teacher_ids.update(i for i in (batch.instructor_id, batch.mentor_id) if i)
    student_ids = set(
        LiveBatchStudent.objects.filter(batch=batch).order_by().values_list("student_id", flat=True)
    ) - paused_student_ids(batch.course_id)
    active = set(
        get_user_model().objects.filter(is_active=True, pk__in=teacher_ids | student_ids)
        .values_list("id", flat=True)
    )
    return teacher_ids & active, (student_ids - teacher_ids) & active


def sync_batch_conversation(conversation):
    """Make the group's participants match its batch (called on open and before each send)."""
    if conversation.conversation_type != ConversationType.BATCH_GROUP or not conversation.batch_id:
        return
    teacher_ids, student_ids = _batch_member_ids(conversation.batch)
    wanted = teacher_ids | student_ids
    rows = list(
        conversation.participants.order_by().values_list("user_id", "user__is_staff", "user__is_superuser")
    )
    stale = [uid for uid, staff, superuser in rows if uid not in wanted and not (staff or superuser)]
    if stale:
        conversation.participants.filter(user_id__in=stale).delete()
    missing = wanted - {uid for uid, _, _ in rows}
    if missing:
        ConversationParticipant.objects.bulk_create(
            [
                ConversationParticipant(conversation=conversation, user_id=uid, is_admin=uid in teacher_ids)
                for uid in sorted(missing)
            ],
            ignore_conflicts=True,
        )


def sync_user_groups(user):
    """Add/remove this user in the existing class groups so their list matches their batches."""
    if is_chat_admin(user):
        return
    groups = _batch_groups().filter(batch__isnull=False).order_by()
    studied = (
        LiveBatchStudent.objects.filter(student=user)
        .exclude(
            batch__course_id__in=CourseAccessPause.objects.filter(
                student=user, resumed_at__isnull=True
            ).values("course_id")
        )
        .order_by()
    )
    # Two queries when nothing changed (this runs each time the chat page refreshes).
    wanted = dict(
        groups.filter(
            Q(batch_id__in=_taught_batches(user).values("pk")) | Q(batch_id__in=studied.values("batch_id"))
        ).values_list("id", "batch_id")
    )
    mine = set(groups.filter(participants__user=user).values_list("id", flat=True))
    stale = mine - set(wanted)
    if stale:
        ConversationParticipant.objects.filter(user=user, conversation_id__in=stale).delete()
    missing = set(wanted) - mine
    if missing:
        taught = set(
            _taught_batches(user).filter(pk__in={wanted[cid] for cid in missing}).values_list("pk", flat=True)
        )
        ConversationParticipant.objects.bulk_create(
            [
                ConversationParticipant(conversation_id=cid, user=user, is_admin=wanted[cid] in taught)
                for cid in missing
            ],
            ignore_conflicts=True,
        )


def open_batch_conversation(batch, user):
    """The batch's one group chat, created on first use. Returns (conversation, created)."""
    with transaction.atomic():
        # Lock the batch so two teachers opening it together cannot create two groups.
        LiveBatch.objects.select_for_update().order_by().get(pk=batch.pk)
        conversation = _batch_groups().filter(batch=batch).order_by("created_at").first()
        created = conversation is None
        if created:
            title = batch.course.title
            if _batch_groups().filter(batch__course_id=batch.course_id).exists():
                # A second group in the same course needs its own name.
                title = f"{title[:220]} - Batch #{batch.pk}"
            conversation = Conversation.objects.create(
                conversation_type=ConversationType.BATCH_GROUP,
                batch=batch,
                course=batch.course,
                title=title[:255],
                created_by=user,
            )
        sync_batch_conversation(conversation)
        if created:
            ConversationParticipant.objects.get_or_create(conversation=conversation, user=user)
    return conversation, created


def teacher_groups(user):
    """
    The classes this user teaches that have students, for the Chat page.

    An accidental extra batch (see without_extra_batches) is not offered as a second group
    unless somebody already opened it.
    """
    batches = list(
        LiveBatch.objects.filter(pk__in=_taught_batches(user).values("pk")).select_related("course").order_by("id")
    )
    batch_ids = [b.id for b in batches]
    students = {}
    for batch_id, student_id in (
        LiveBatchStudent.objects.filter(batch_id__in=batch_ids, student__is_active=True)
        .order_by()
        .values_list("batch_id", "student_id")
    ):
        students.setdefault(batch_id, set()).add(student_id)
    paused = {}
    for course_id, student_id in CourseAccessPause.objects.filter(
        course_id__in={b.course_id for b in batches}, resumed_at__isnull=True
    ).order_by().values_list("course_id", "student_id"):
        paused.setdefault(course_id, set()).add(student_id)
    conversations = {
        batch_id: str(cid)
        for batch_id, cid in _batch_groups().filter(batch_id__in=batch_ids)
        .order_by("-created_at")
        .values_list("batch_id", "id")
    }

    kept = without_extra_batches(batches, students, keep=conversations)

    groups_in_course = {}
    for b in kept:
        if b.batch_type == LiveBatch.BatchType.GROUP:
            groups_in_course[b.course_id] = groups_in_course.get(b.course_id, 0) + 1

    rows = []
    for b in kept:
        is_group = b.batch_type == LiveBatch.BatchType.GROUP
        label = b.course.title
        if is_group and groups_in_course[b.course_id] > 1:
            label = f"{label} - Batch #{b.id}"
        rows.append({
            "batch_id": b.id,
            "course_id": b.course_id,
            "course_title": b.course.title,
            "label": label,
            "is_group": is_group,
            "student_count": len(students[b.id] - paused.get(b.course_id, set())),
            "student_ids": sorted(students[b.id]),
            "conversation_id": conversations.get(b.id) if is_group else None,
        })
    rows.sort(key=lambda r: (r["course_title"].lower(), r["batch_id"]))
    return rows
