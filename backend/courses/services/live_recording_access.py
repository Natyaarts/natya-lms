"""
Student access to live-class recordings (separate from live-class access).

A student may play a live class's recording only when ALL of these hold:
  1. the student is assigned to the class's batch (LiveBatchStudent);
  2. the student's access to the class's course is not paused (CourseAccessPause);
  3. the class has a recording.
This is checked on every request to GET courses/live-classes/<id>/recording-access/,
which returns a short-lived playback URL or a 403. It is deliberately NOT the
live-class permission (LiveClassViewSet.get_queryset), and it does not touch the
earlier-platform recordings (courses.services.historical_recording_access).

HIDE_STUDENT_RECORDING_URLS (setting, default off): when on, LiveClassSerializer
stops sending recording_url to students (list, today, upcoming, history, detail);
they only get has_recording and must use the endpoint above. Teachers, mentors and
admins always keep recording_url. Off by default so the published Android app and
the website keep working until they use the endpoint.
"""
from django.conf import settings

NO_RECORDING_ACCESS_MESSAGE = "You don't have access to this recorded class."
NO_RECORDING_ACCESS_CODE = "recording_access_denied"

# Playback links are signed for 6 hours: long enough for a full class to stream.
PLAYBACK_URL_EXPIRES_IN = 6 * 60 * 60


def is_recording_manager(user):
    """Admins, teachers and mentors: their recording access is unchanged by this module."""
    return bool(
        user
        and getattr(user, "is_authenticated", False)
        and (
            user.is_superuser
            or user.is_staff
            or getattr(user, "is_teacher", False)
            or getattr(user, "is_mentor", False)
        )
    )


def hide_student_recording_urls():
    return bool(getattr(settings, "HIDE_STUDENT_RECORDING_URLS", False))


def student_can_play_recording(user, live_class):
    """True only when the student is in the class's batch, the course is not paused
    for them, and the class has a recording."""
    if not user or not getattr(user, "is_authenticated", False) or live_class is None:
        return False
    if not (live_class.recording_url or "").strip():
        return False
    if not live_class.batch_id:
        return False
    from courses.models import LiveBatchStudent
    from courses.services.course_pause import is_course_paused, live_class_course_id

    if not LiveBatchStudent.objects.filter(batch_id=live_class.batch_id, student=user).exists():
        return False
    if is_course_paused(user, live_class_course_id(live_class)):
        return False
    return True


def recording_playback_url(live_class):
    """Playback URL for a recording: private S3 objects are signed; other links as stored."""
    url = (live_class.recording_url or "").strip()
    if url and "amazonaws.com" in url and "?" not in url:
        try:
            from courses.services.recording import ZoomRecordingService

            signed = ZoomRecordingService.generate_presigned_download_url(url, expires_in=PLAYBACK_URL_EXPIRES_IN)
            if signed:
                return signed
        except Exception:
            pass
    return url
