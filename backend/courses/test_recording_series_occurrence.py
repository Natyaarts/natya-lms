"""A Zoom recording of a recurring series must attach to the occurrence that was
recorded, never to the latest scheduled one (often next week's class)."""
from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone

from users.models import User
from courses.models import Course, LiveClass, ZoomWebhookEvent
from courses.tasks import process_zoom_recording_completed, recording_started_at

MEETING_ID = '81234567890'


@override_settings(
    AWS_STORAGE_BUCKET_NAME='test-natya-recordings-bucket',
    AWS_S3_REGION_NAME='ap-south-1',
    AWS_ACCESS_KEY_ID='mock_key',
    AWS_SECRET_ACCESS_KEY='mock_secret',
)
class RecordingSeriesOccurrenceTests(TestCase):
    def setUp(self):
        teacher = User.objects.create_user(username='series_teacher', password='x', is_teacher=True)
        course = Course.objects.create(
            title='Series course', description='', price=0,
            course_type=Course.CourseType.LIVE, is_published=True,
        )
        now = timezone.now().replace(microsecond=0)

        def occurrence(start, status=LiveClass.ClassStatus.SCHEDULED):
            return LiveClass.objects.create(
                course=course, instructor=teacher, title='Weekly class',
                scheduled_start=start, duration_minutes=60,
                meeting_provider=LiveClass.MeetingProvider.ZOOM,
                meeting_url=f'https://zoom.us/j/{MEETING_ID}', zoom_meeting_id=MEETING_ID,
                status=status,
            )

        self.held = occurrence(now - timedelta(hours=3))
        self.next_week = occurrence(now + timedelta(days=7))
        self.recorded_at = self.held.scheduled_start + timedelta(minutes=2)

    def _event(self, obj, live_class=None):
        return ZoomWebhookEvent.objects.create(
            event_id=f'zoom:recording.completed:{obj["uuid"]}:1',
            event_type='recording.completed',
            live_class=live_class,
            payload={'event': 'recording.completed', 'download_token': 't', 'object': obj},
            status=ZoomWebhookEvent.Status.RECEIVED,
        )

    def _object(self, **extra):
        obj = {
            'id': int(MEETING_ID), 'uuid': 'SessionUUID==', 'duration': 60, 'total_size': 1000,
            'recording_files': [{
                'id': 'f1', 'file_type': 'MP4', 'recording_type': 'shared_screen_with_speaker_view',
                'file_size': 1000, 'download_url': 'https://zoom.us/rec/dl/f1',
                'recording_start': self.recorded_at.isoformat(),
            }],
        }
        obj.update(extra)
        return obj

    @patch('courses.services.recording.ZoomRecordingService.verify_s3_upload', return_value=(True, {}))
    @patch('courses.services.recording.ZoomRecordingService.stream_zoom_recording_to_s3', return_value=(True, 1000))
    def test_recording_goes_to_the_held_class_not_next_week(self, _stream, _verify):
        event = self._event(self._object(start_time=self.recorded_at.isoformat()))
        process_zoom_recording_completed.apply(args=(event.id,)).get()

        self.held.refresh_from_db()
        self.next_week.refresh_from_db()
        self.assertTrue(self.held.recording_url)
        self.assertEqual(self.held.status, LiveClass.ClassStatus.COMPLETED)
        self.assertFalse(self.next_week.recording_url)
        self.assertEqual(self.next_week.status, LiveClass.ClassStatus.SCHEDULED)

    @patch('courses.services.recording.ZoomRecordingService.verify_s3_upload', return_value=(True, {}))
    @patch('courses.services.recording.ZoomRecordingService.stream_zoom_recording_to_s3', return_value=(True, 1000))
    def test_wrong_class_stored_on_the_event_is_corrected(self, _stream, _verify):
        # Events received before the fix were stored against the latest occurrence.
        event = self._event(self._object(), live_class=self.next_week)
        process_zoom_recording_completed.apply(args=(event.id,)).get()

        self.held.refresh_from_db()
        self.next_week.refresh_from_db()
        self.assertTrue(self.held.recording_url)
        self.assertEqual(self.next_week.status, LiveClass.ClassStatus.SCHEDULED)

    def test_recording_started_at(self):
        self.assertEqual(recording_started_at(self._object(start_time=self.recorded_at.isoformat())), self.recorded_at)
        self.assertEqual(recording_started_at(self._object()), self.recorded_at)  # from the file
        self.assertIsNone(recording_started_at({'recording_files': []}))
