"""Missing Zoom recordings are fetched from Zoom's API (no webhook needed), and a
series class only ever gets the recording of its own run."""
import urllib.parse
from datetime import timedelta
from io import StringIO
from unittest.mock import MagicMock, patch

from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone

from users.models import User
from courses.models import Course, LiveClass, ZoomWebhookEvent
from courses.services.recording import ZoomRecordingService
from courses.services.zoom_attendance import ZoomTransientError
from courses.services.zoom_recording_poll import candidate_classes, poll_missing_recordings
from courses.tasks import poll_zoom_cloud_recordings, process_zoom_recording_completed

MEETING_ID = '81234567890'


def _res(status, body=None):
    res = MagicMock()
    res.status_code = status
    res.json.return_value = body or {}
    return res


class FakeZoom:
    """Answers the Zoom API URLs the poller asks for."""

    def __init__(self, instances=None, recordings=None, latest=None, instances_status=200):
        self.instances = instances or []          # [(uuid, start)]
        self.recordings = recordings or {}        # uuid -> recording dict
        self.latest = latest                      # recording of /meetings/{meeting id}/recordings
        self.instances_status = instances_status
        self.calls = []

    def __call__(self, url, headers):
        self.calls.append(url)
        path = urllib.parse.unquote(urllib.parse.unquote(url.split('/v2/', 1)[1]))
        if path.startswith('past_meetings/'):
            if self.instances_status != 200:
                return _res(self.instances_status)
            return _res(200, {'meetings': [{'uuid': u, 'start_time': s.isoformat()} for u, s in self.instances]})
        ident = path[len('meetings/'):-len('/recordings')]
        if ident == MEETING_ID:
            return _res(200, self.latest) if self.latest else _res(404)
        return _res(200, self.recordings[ident]) if ident in self.recordings else _res(404)


def recording(uuid, start, status='completed', duration=60):
    return {
        'id': int(MEETING_ID), 'uuid': uuid, 'start_time': start.isoformat(), 'duration': duration,
        'total_size': 1000,
        'recording_files': [
            {'id': f'{uuid}-mp4', 'file_type': 'MP4', 'recording_type': 'shared_screen_with_speaker_view',
             'file_size': 1000, 'download_url': f'https://zoom.us/rec/dl/{uuid}', 'status': status,
             'recording_start': start.isoformat()},
            {'id': f'{uuid}-vtt', 'file_type': 'TRANSCRIPT', 'file_size': 10,
             'download_url': f'https://zoom.us/rec/dl/{uuid}.vtt', 'status': 'processing'},
        ],
    }


@override_settings(
    AWS_STORAGE_BUCKET_NAME='test-natya-recordings-bucket',
    AWS_S3_REGION_NAME='ap-south-1',
    AWS_ACCESS_KEY_ID='mock_key',
    AWS_SECRET_ACCESS_KEY='mock_secret',
)
class ZoomRecordingPollTests(TestCase):
    def setUp(self):
        self.teacher = User.objects.create_user(username='poll_teacher', password='x', is_teacher=True)
        self.course = Course.objects.create(
            title='Series course', description='', price=0,
            course_type=Course.CourseType.LIVE, is_published=True,
        )
        self.now = timezone.now().replace(microsecond=0)
        # A daily series sharing one meeting ID: yesterday's class ended, today's
        # class ran an hour ago... and tomorrow's is scheduled.
        self.yesterday = self.occurrence(self.now - timedelta(days=1, hours=2))
        self.today = self.occurrence(self.now - timedelta(hours=2))
        self.tomorrow = self.occurrence(self.now + timedelta(days=1))
        self.y_run = ('YesterdayRun==', self.yesterday.scheduled_start + timedelta(minutes=1))
        self.t_run = ('Today/Run//==', self.today.scheduled_start + timedelta(minutes=2))
        headers = patch('courses.services.zoom_attendance.ZoomAttendanceService._zoom_headers', return_value={})
        headers.start()
        self.addCleanup(headers.stop)
        delay = patch('courses.tasks.process_zoom_recording_completed.delay')
        self.delay = delay.start()
        self.addCleanup(delay.stop)

    def occurrence(self, start, **extra):
        fields = dict(
            course=self.course, instructor=self.teacher, title='Daily class',
            scheduled_start=start, duration_minutes=60,
            meeting_provider=LiveClass.MeetingProvider.ZOOM,
            meeting_url=f'https://zoom.us/j/{MEETING_ID}', zoom_meeting_id=MEETING_ID,
        )
        fields.update(extra)
        return LiveClass.objects.create(**fields)

    def zoom(self, **kwargs):
        fake = FakeZoom(**kwargs)
        p = patch('courses.services.zoom_attendance._zoom_get', side_effect=fake)
        p.start()
        self.addCleanup(p.stop)
        return fake

    def outcomes(self, summary):
        return dict(summary['results'])

    def queued_uuid(self, call_index=0):
        event = ZoomWebhookEvent.objects.get(id=self.delay.call_args_list[call_index].args[0])
        return event, event.payload['payload']['object']['uuid']

    # --- which classes are checked -------------------------------------------------

    def test_candidates_are_ended_zoom_classes_without_a_recording(self):
        n = iter(range(100))

        def other_teacher():  # one teacher cannot hold overlapping classes
            return User.objects.create_user(username=f'other_teacher_{next(n)}', password='x', is_teacher=True)

        self.occurrence(self.now - timedelta(hours=5), instructor=other_teacher(), status=LiveClass.ClassStatus.CANCELLED)
        self.occurrence(self.now - timedelta(hours=5), instructor=other_teacher(), recording_url='https://example.com/r.mp4')
        self.occurrence(self.now - timedelta(hours=5), instructor=other_teacher(), is_recording_only=True)
        self.occurrence(self.now - timedelta(minutes=30), instructor=other_teacher())           # still running
        self.occurrence(self.now - timedelta(days=3), instructor=other_teacher())               # older than 48 h
        self.occurrence(self.now - timedelta(hours=5), instructor=other_teacher(), meeting_provider=LiveClass.MeetingProvider.GOOGLE_MEET,
                        meeting_url='https://meet.google.com/abc-defg-hij', zoom_meeting_id='')
        self.assertEqual([lc.id for lc in candidate_classes(now=self.now)], [self.today.id, self.yesterday.id])

    # --- series: the class's own run, never another day's ------------------------

    def test_series_class_gets_its_own_run_not_the_latest(self):
        self.zoom(
            instances=[self.y_run, self.t_run],
            recordings={self.y_run[0]: recording(*self.y_run), self.t_run[0]: recording(*self.t_run)},
            latest=recording(*self.t_run),
        )
        summary = poll_missing_recordings(now=self.now)
        self.assertEqual(self.outcomes(summary), {self.today.id: 'queued', self.yesterday.id: 'queued'})
        by_class = {}
        for i in range(2):
            event, uuid = self.queued_uuid(i)
            by_class[event.live_class_id] = uuid
        self.assertEqual(by_class, {self.today.id: self.t_run[0], self.yesterday.id: self.y_run[0]})

    def test_latest_recording_of_another_day_is_never_used(self):
        # Instances list unavailable; the meeting ID's recording is today's run.
        self.zoom(instances_status=403, latest=recording(*self.t_run))
        summary = poll_missing_recordings(now=self.now)
        self.assertEqual(self.outcomes(summary), {self.today.id: 'queued', self.yesterday.id: 'no_recording'})
        event, uuid = self.queued_uuid()
        self.assertEqual((event.live_class_id, uuid), (self.today.id, self.t_run[0]))

    def test_unfinished_files_are_left_out_and_video_still_processing_waits(self):
        self.zoom(
            instances=[self.y_run, self.t_run],
            recordings={self.y_run[0]: recording(*self.y_run), self.t_run[0]: recording(*self.t_run, status='processing')},
        )
        summary = poll_missing_recordings(now=self.now)
        self.assertEqual(self.outcomes(summary), {self.today.id: 'zoom_processing', self.yesterday.id: 'queued'})
        event, _ = self.queued_uuid()
        files = event.payload['payload']['object']['recording_files']
        self.assertEqual([f['file_type'] for f in files], ['MP4'])  # the transcript still processing is not waited for

    def test_runs_are_queued_once(self):
        self.zoom(instances=[self.t_run], recordings={self.t_run[0]: recording(*self.t_run)})
        poll_missing_recordings(now=self.now)
        ZoomWebhookEvent.objects.update(status=ZoomWebhookEvent.Status.PROCESSED)
        summary = poll_missing_recordings(now=self.now)
        self.assertEqual(self.delay.call_count, 1)
        self.assertEqual(self.outcomes(summary)[self.today.id], 'already_queued')

    def test_a_received_webhook_is_left_to_the_webhook_path(self):
        self.zoom(instances=[self.t_run], recordings={self.t_run[0]: recording(*self.t_run)})
        ZoomWebhookEvent.objects.create(
            event_id='zoom:recording.completed:x:1', event_type='recording.completed', payload={},
            live_class=self.today, meeting_uuid=self.t_run[0], status=ZoomWebhookEvent.Status.RECEIVED,
        )
        summary = poll_missing_recordings(now=self.now)
        self.assertEqual(self.outcomes(summary)[self.today.id], 'in_progress')
        self.delay.assert_not_called()

    def test_a_webhook_that_failed_for_good_is_rescued(self):
        self.zoom(instances=[self.t_run], recordings={self.t_run[0]: recording(*self.t_run)})
        ZoomWebhookEvent.objects.create(
            event_id='zoom:recording.completed:x:1', event_type='recording.completed',
            payload={'_terminal_failure': True, '_failure_reason': 'live_class_not_found'},
            meeting_uuid=self.t_run[0], status=ZoomWebhookEvent.Status.FAILED,
        )
        summary = poll_missing_recordings(now=self.now)
        self.assertEqual(self.outcomes(summary)[self.today.id], 'queued')

    def test_preview_changes_nothing(self):
        self.zoom(instances=[self.t_run], recordings={self.t_run[0]: recording(*self.t_run)})
        summary = poll_missing_recordings(now=self.now, apply=False)
        self.assertEqual(self.outcomes(summary)[self.today.id], 'would_queue')
        self.assertFalse(ZoomWebhookEvent.objects.exists())
        self.delay.assert_not_called()

    # --- Zoom problems --------------------------------------------------------------

    def test_missing_scope_stops_the_run(self):
        p = patch('courses.services.zoom_attendance._zoom_get',
                  return_value=_res(400, {'code': 4711, 'message': 'Invalid access token, does not contain scopes'}))
        p.start()
        self.addCleanup(p.stop)
        summary = poll_missing_recordings(now=self.now)
        self.assertEqual(summary['checked'], 1)
        self.assertIn('scope', summary['stopped'])

    def test_zoom_busy_stops_the_run_quietly(self):
        p = patch('courses.services.zoom_attendance._zoom_get', side_effect=ZoomTransientError('Zoom API HTTP 429'))
        p.start()
        self.addCleanup(p.stop)
        summary = poll_missing_recordings(now=self.now)
        self.assertEqual(summary['checked'], 0)
        self.assertIn('429', summary['stopped'])

    # --- end to end: queued run is transferred onto the right class -------------------

    @patch('courses.services.recording.ZoomRecordingService.verify_s3_upload', return_value=(True, {}))
    @patch('courses.services.recording.ZoomRecordingService.stream_zoom_recording_to_s3', return_value=(True, 1000))
    def test_queued_recording_lands_on_the_class(self, _stream, _verify):
        self.zoom(instances=[self.y_run], recordings={self.y_run[0]: recording(*self.y_run)})
        poll_missing_recordings(now=self.now)
        event_id = self.delay.call_args.args[0]
        process_zoom_recording_completed.apply(args=(event_id,)).get()
        for lc in (self.yesterday, self.today, self.tomorrow):
            lc.refresh_from_db()
        self.assertIn(f'/live-classes/{self.yesterday.id}/', self.yesterday.recording_url)
        self.assertEqual(self.yesterday.status, LiveClass.ClassStatus.COMPLETED)
        self.assertFalse(self.today.recording_url)
        self.assertNotEqual(self.tomorrow.status, LiveClass.ClassStatus.COMPLETED)

    # --- the 30-minute task and the catch-up command ----------------------------------

    def test_task_runs_and_can_be_switched_off(self):
        self.zoom(instances=[self.t_run], recordings={self.t_run[0]: recording(*self.t_run)})
        result = poll_zoom_cloud_recordings.apply().get()
        self.assertEqual(result['counts'].get('queued'), 1)
        with override_settings(ZOOM_RECORDING_POLL_ENABLED=False):
            self.assertEqual(poll_zoom_cloud_recordings.apply().get(), {'skipped': 'disabled'})

    def test_command_previews_unless_apply(self):
        self.zoom(instances=[self.y_run], recordings={self.y_run[0]: recording(*self.y_run)})
        out = StringIO()
        since = timezone.localtime(self.yesterday.scheduled_start).date().isoformat()
        call_command('sync_missing_zoom_recordings', '--since', since, stdout=out)
        self.assertIn('would_queue', out.getvalue())
        self.assertFalse(ZoomWebhookEvent.objects.exists())
        call_command('sync_missing_zoom_recordings', '--since', since, '--apply', stdout=StringIO())
        self.assertEqual(self.delay.call_count, 1)

    # --- Sync now uses the class's own run --------------------------------------------

    def test_sync_now_downloads_the_classs_own_run(self):
        self.zoom(
            instances=[self.y_run, self.t_run],
            recordings={self.y_run[0]: recording(*self.y_run), self.t_run[0]: recording(*self.t_run)},
            latest=recording(*self.t_run),
        )
        with patch.object(ZoomRecordingService, 'download_and_save_to_s3', return_value='https://s3/x.mp4') as dl:
            ok, result = ZoomRecordingService.sync_meeting_recordings(self.yesterday)
        self.assertTrue(ok)
        self.assertEqual(dl.call_args.args, (self.yesterday.id, f'https://zoom.us/rec/dl/{self.y_run[0]}'))

    def test_sync_now_refuses_another_days_recording(self):
        self.zoom(instances_status=403, latest=recording(*self.t_run))
        with patch.object(ZoomRecordingService, 'download_and_save_to_s3') as dl:
            ok, message = ZoomRecordingService.sync_meeting_recordings(self.yesterday)
        self.assertFalse(ok)
        self.assertIn('No cloud recording', message)
        dl.assert_not_called()
