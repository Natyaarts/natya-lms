"""
Manual class recordings, for classes whose Zoom recording is missing.

An admin, or a teacher of the batch (its instructor or a substitute), uploads
a video for a batch and a date:

1. `start_upload` checks who may upload and returns a presigned S3 PUT link,
   so the browser sends the (often multi-GB) video straight to S3 -- not
   through our server, whose request limit is 100 MB -- plus a signed token
   naming the S3 key, batch/class and uploader.
2. After the upload, `finish_upload` checks the token and that the file is in
   S3, then either attaches it to one of the batch's classes that day, or
   adds a "recording only" class (LiveClass.is_recording_only) for that batch
   and date. The batch's students then see it in their class history and on
   their course page, through the same short-lived links as Zoom recordings
   (LiveClassSerializer presigns recording_url), and are notified.

A recording-only class has no Zoom meeting, so attendance automation never
touches it (zoom_attendance_catch_up_task skips classes without one).
"""
import logging
import os
import uuid

from django.conf import settings
from django.core import signing
from django.utils import timezone

logger = logging.getLogger(__name__)

VIDEO_TYPES = {
    'mp4': 'video/mp4',
    'm4v': 'video/x-m4v',
    'mov': 'video/quicktime',
    'webm': 'video/webm',
}
MAX_VIDEO_BYTES = 5 * 1024 ** 3  # one S3 PUT can carry up to 5 GB
UPLOAD_LINK_SECONDS = 6 * 3600   # time allowed to send the file
TOKEN_SALT = 'courses.manual-recording-upload'
TOKEN_MAX_AGE = 24 * 3600


class UploadError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.message = message
        self.status = status


def _is_admin(user):
    return bool(user and user.is_authenticated and (user.is_superuser or user.is_staff))


def can_upload_for_batch(user, batch):
    from courses.services.batch_teachers import is_batch_teacher
    return _is_admin(user) or is_batch_teacher(user, batch)


def can_upload_for_class(user, live_class):
    from courses.services.batch_teachers import teaches_live_class
    return _is_admin(user) or teaches_live_class(user, live_class)


def video_content_type(file_name):
    ext = os.path.splitext(file_name or '')[1].lower().lstrip('.')
    return ext, VIDEO_TYPES.get(ext)


def _bucket():
    from courses.services.recording import ZoomRecordingService
    if not ZoomRecordingService.is_s3_active():
        raise UploadError("Video uploads need S3 storage, which is not set up on this server.", status=503)
    return settings.AWS_STORAGE_BUCKET_NAME


def _client():
    from courses.services.recording import ZoomRecordingService
    return ZoomRecordingService._get_presign_client()


def object_url(key):
    region = getattr(settings, 'AWS_S3_REGION_NAME', '') or 'ap-south-1'
    return f"https://{_bucket()}.s3.{region}.amazonaws.com/{key}"


def start_upload(user, *, batch=None, live_class=None, file_name='', file_size=0):
    """Checks permission and the file, and returns {upload_url, upload_token, content_type, expires_in}."""
    if live_class is not None:
        if live_class.status == live_class.ClassStatus.CANCELLED:
            raise UploadError("This class was cancelled. Choose another class or add a recording without one.")
        if not can_upload_for_class(user, live_class):
            raise UploadError("Only admins and this class's teachers can upload its recording.", status=403)
        batch = live_class.batch
    elif batch is None:
        raise UploadError("Choose a batch.")
    elif not can_upload_for_batch(user, batch):
        raise UploadError("Only admins and this batch's teachers can upload its recordings.", status=403)

    ext, content_type = video_content_type(file_name)
    if not content_type:
        raise UploadError("Upload an MP4, MOV, M4V or WebM video.")
    try:
        size = int(file_size or 0)
    except (TypeError, ValueError):
        size = 0
    if size <= 0:
        raise UploadError("This video file is empty.")
    if size > MAX_VIDEO_BYTES:
        raise UploadError("This video is larger than 5 GB. Please compress it and try again.")

    if live_class is not None:
        key = f"recordings/live-classes/{live_class.id}/manual_{uuid.uuid4().hex[:12]}.{ext}"
    else:
        key = f"recordings/manual/batch_{batch.id}/{uuid.uuid4().hex}.{ext}"
    bucket = _bucket()
    upload_url = _client().generate_presigned_url(
        'put_object',
        Params={'Bucket': bucket, 'Key': key, 'ContentType': content_type},
        ExpiresIn=UPLOAD_LINK_SECONDS,
    )
    token = signing.dumps(
        {'k': key, 'b': batch.id if batch else None, 'c': live_class.id if live_class else None, 'u': user.id, 's': size},
        salt=TOKEN_SALT,
    )
    return {
        'upload_url': upload_url,
        'upload_token': token,
        'content_type': content_type,
        'expires_in': UPLOAD_LINK_SECONDS,
    }


def read_token(token, user):
    try:
        data = signing.loads(token or '', salt=TOKEN_SALT, max_age=TOKEN_MAX_AGE)
    except signing.SignatureExpired:
        raise UploadError("This upload has expired. Please upload the video again.")
    except signing.BadSignature:
        raise UploadError("This upload could not be verified. Please upload the video again.")
    if data.get('u') != user.id:
        raise UploadError("This upload belongs to another account.", status=403)
    return data


def uploaded_size(key):
    """Size of the uploaded object, or None if it isn't in S3."""
    try:
        head = _client().head_object(Bucket=_bucket(), Key=key)
    except UploadError:
        raise
    except Exception:
        return None
    return int(head.get('ContentLength') or 0)


def notify_batch_students(live_class):
    """Same notice as attaching a recording link (LiveClassViewSet.recording)."""
    if not live_class.batch_id:
        return
    from notifications.models import NotificationType
    from notifications.services import NotificationService
    course_title = live_class.course.title if live_class.course_id else ''
    for lbs in live_class.batch.students.filter(student__is_active=True).select_related('student'):
        try:
            NotificationService.create_notification(
                recipient=lbs.student,
                title=f"Recording available: {live_class.title}",
                body=f"The recording for your live class in {course_title} is now available.",
                notification_type=NotificationType.LIVE_CLASS,
                action_url="/live-classes",
                idempotency_key=f"liveclass:{live_class.id}:recording:{lbs.student.id}",
            )
        except Exception:
            logger.warning("manual recording notice failed for live_class=%s", live_class.id)


def finish_upload(user, token, *, live_class_id=None, scheduled_start=None, duration_minutes=None, title=''):
    """
    Attaches the uploaded video to a class (the one named when the upload
    started, or `live_class_id` of the same batch), or adds a recording-only
    class for the batch at `scheduled_start`. Returns the LiveClass.
    """
    from courses.models import LiveBatch, LiveClass

    data = read_token(token, user)
    key = data['k']
    size = uploaded_size(key)
    if not size:
        raise UploadError("The video did not reach storage. Please upload it again.")

    now = timezone.now()
    url = object_url(key)
    target_id = data.get('c') or live_class_id
    if target_id:
        live_class = LiveClass.objects.select_related('batch', 'course').filter(pk=target_id).first()
        if live_class is None:
            raise UploadError("That class no longer exists.", status=404)
        if not data.get('c') and live_class.batch_id != data.get('b'):
            raise UploadError("That class is not in the batch this video was uploaded for.")
        if live_class.status == LiveClass.ClassStatus.CANCELLED:
            raise UploadError("That class was cancelled.")
        if not can_upload_for_class(user, live_class):
            raise UploadError("Only admins and this class's teachers can upload its recording.", status=403)
        fields = {
            'recording_url': url,
            'recording_uploaded_at': now,
            'recording_status': LiveClass.RecordingStatus.COMPLETED,
        }
        if live_class.status in (LiveClass.ClassStatus.SCHEDULED, LiveClass.ClassStatus.LIVE) and live_class.scheduled_start <= now:
            fields['status'] = LiveClass.ClassStatus.COMPLETED
        # update(), not save(): save() re-validates the whole class, and older
        # classes whose teacher no longer matches their batch would refuse.
        LiveClass.objects.filter(pk=live_class.pk).update(**fields)
        live_class.refresh_from_db()
    else:
        batch = LiveBatch.objects.select_related('course', 'instructor').filter(pk=data.get('b')).first()
        if batch is None:
            raise UploadError("That batch no longer exists.", status=404)
        if not can_upload_for_batch(user, batch):
            raise UploadError("Only admins and this batch's teachers can upload its recordings.", status=403)
        if scheduled_start is None:
            raise UploadError("Choose the date of this recording.")
        if scheduled_start > now:
            raise UploadError("The recording date can't be in the future.")
        try:
            minutes = int(duration_minutes or 60)
        except (TypeError, ValueError):
            minutes = 60
        minutes = max(1, min(minutes, 24 * 60))
        live_class = LiveClass(
            batch=batch,
            course=batch.course,
            instructor=batch.instructor,
            title=(title or '').strip()[:255] or f"{batch.course.title} - class recording",
            scheduled_start=scheduled_start,
            duration_minutes=minutes,
            meeting_provider=LiveClass.MeetingProvider.OTHER,
            meeting_url='',
            status=LiveClass.ClassStatus.COMPLETED,
            is_recording_only=True,
            recording_url=url,
            recording_uploaded_at=now,
            recording_status=LiveClass.RecordingStatus.COMPLETED,
        )
        live_class.save()

    logger.info("manual recording attached live_class=%s key=%s bytes=%s by user=%s", live_class.id, key, size, user.id)
    notify_batch_students(live_class)
    return live_class
