"""
Study materials attached to a course's modules (ModuleMaterial).

Who may manage (upload, rename, delete): admins, and teachers/mentors of that
course -- a CourseInstructor of any role, a teacher/mentor/substitute of one of
its live batches, or a legacy teacher enrolled in their own course.

Who may open: those managers, and students with access to the course -- the
same rule as its lessons (accessible_course_ids_for_user: enrolment/
subscription, billing restrictions, admin pauses) -- plus, for live courses,
students placed in one of its live batches (unless an admin paused that
course for them).

Files are private: a student only ever gets a link that expires after
LINK_SECONDS, created after the check above.
"""
import os
from urllib.parse import quote

from django.db.models import Q

LINK_SECONDS = 15 * 60

_KIND_BY_EXT = {
    'pdf': 'pdf',
    'jpg': 'image', 'jpeg': 'image', 'png': 'image', 'webp': 'image', 'gif': 'image',
    'doc': 'document', 'docx': 'document', 'txt': 'document',
    'ppt': 'slides', 'pptx': 'slides',
    'xls': 'spreadsheet', 'xlsx': 'spreadsheet',
    'mp3': 'audio', 'm4a': 'audio', 'wav': 'audio',
}

_CONTENT_TYPE_BY_EXT = {
    'pdf': 'application/pdf',
    'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'png': 'image/png', 'webp': 'image/webp', 'gif': 'image/gif',
    'doc': 'application/msword',
    'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'ppt': 'application/vnd.ms-powerpoint',
    'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'xls': 'application/vnd.ms-excel',
    'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'txt': 'text/plain; charset=utf-8',
    'mp3': 'audio/mpeg', 'm4a': 'audio/mp4', 'wav': 'audio/wav',
}


def file_extension(name):
    return os.path.splitext(name or '')[1].lower().lstrip('.')


def material_kind(name):
    return _KIND_BY_EXT.get(file_extension(name), 'file')


def content_type_for(name):
    """Decided from the (whitelisted) extension, never from what the uploader claimed."""
    return _CONTENT_TYPE_BY_EXT.get(file_extension(name), 'application/octet-stream')


def _is_admin(user):
    return bool(user and user.is_authenticated and (user.is_superuser or user.is_staff))


def can_manage_course_materials(user, course_id):
    if not user or not getattr(user, 'is_authenticated', False) or not course_id:
        return False
    if _is_admin(user):
        return True
    if not (getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False)):
        return False
    from courses.models import CourseInstructor, Enrollment, LiveBatch

    if CourseInstructor.objects.filter(course_id=course_id, user=user).exists():
        return True
    if LiveBatch.objects.filter(course_id=course_id).filter(
        Q(instructor=user) | Q(mentor=user) | Q(substitute_teachers=user)
    ).exists():
        return True
    # Legacy teachers enrolled in their own course (same fallback as lesson editing).
    return bool(getattr(user, 'is_teacher', False) and Enrollment.objects.filter(course_id=course_id, user=user).exists())


def material_course_ids_for_user(user, content_access_ids=None):
    """
    Courses whose materials this (non-admin) user may list and open -- a few
    queries in total, for the course pages' serializer context.

    content_access_ids: the user's full lesson-access course ids
    (accessible_course_ids_for_user | instructor_course_ids_for_user), when
    the caller already has them -- saves recomputing them.
    """
    if not user or not getattr(user, 'is_authenticated', False):
        return set()
    from courses.models import LiveBatch, LiveBatchStudent
    from courses.services.access import accessible_course_ids_for_user, instructor_course_ids_for_user
    from courses.services.course_pause import paused_course_ids

    if content_access_ids is None:
        content_access_ids = accessible_course_ids_for_user(user) | instructor_course_ids_for_user(user)
    ids = set(content_access_ids)
    if getattr(user, 'is_teacher', False) or getattr(user, 'is_mentor', False):
        ids |= set(
            LiveBatch.objects.filter(Q(instructor=user) | Q(mentor=user) | Q(substitute_teachers=user))
            .values_list('course_id', flat=True)
        )
    batch_course_ids = set(LiveBatchStudent.objects.filter(student=user).values_list('batch__course_id', flat=True))
    extra = batch_course_ids - ids
    if extra:
        # Only then is the pause lookup needed (content access already leaves paused courses out).
        ids |= extra - paused_course_ids(user)
    ids.discard(None)
    return ids


def can_open_course_materials(user, course):
    if not user or not getattr(user, 'is_authenticated', False):
        return False
    if can_manage_course_materials(user, course.id):
        return True
    from courses.models import LiveBatchStudent
    from courses.services.access import user_has_course_access, instructor_course_ids_for_user
    from courses.services.course_pause import is_course_paused

    if course.id in instructor_course_ids_for_user(user):
        return True
    if user_has_course_access(user, course):
        return True
    return (
        LiveBatchStudent.objects.filter(student=user, batch__course=course).exists()
        and not is_course_paused(user, course.id)
    )


def _content_disposition(material, download):
    name = material.file_name or os.path.basename(material.file.name)
    ascii_name = name.encode('ascii', 'ignore').decode('ascii').replace('"', '').replace('\\', '') or 'material'
    kind = 'attachment' if download else 'inline'
    return f"{kind}; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(name)}"


def material_link(material, download=False, request=None):
    """A link to the file that expires after LINK_SECONDS (a plain media URL with local disk storage)."""
    storage = material.file.storage
    if hasattr(storage, 'bucket_name'):
        return storage.url(
            material.file.name,
            parameters={
                'ResponseContentDisposition': _content_disposition(material, download),
                'ResponseContentType': content_type_for(material.file_name or material.file.name),
            },
            expire=LINK_SECONDS,
        )
    url = material.file.url
    return request.build_absolute_uri(url) if request is not None else url
