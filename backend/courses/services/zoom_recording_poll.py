"""
Zoom cloud recordings fetched from Zoom's API, without waiting for Zoom's
"recording.completed" webhook.

Zoom tells us a recording is ready only through that webhook. When it does not
arrive (or is turned away), a class keeps "Waiting for Zoom" until an admin
presses Sync now. poll_missing_recordings() runs every 30 minutes: it asks Zoom
for each recently ended Zoom class that has no recording yet and hands what it
finds to the same transfer task the webhook uses (process_zoom_recording_completed).

A series re-uses one meeting ID, and GET /meetings/{id}/recordings returns the
recording of the meeting's LATEST run only. A recording is therefore used for a
class only when it started inside that class's time window; the run of the class
is found via GET /past_meetings/{id}/instances and its recording fetched by run
UUID. This keeps another day's video off a class.
"""
import datetime
import json
import logging
import re

from django.db import connection
from django.db.models import Q
from django.utils import timezone

logger = logging.getLogger(__name__)

# Classes that started this long ago or less are checked automatically.
LOOKBACK = datetime.timedelta(hours=48)
# Zoom needs a few minutes after a class ends before the recording exists.
READY_AFTER = datetime.timedelta(minutes=10)
MAX_CLASSES_PER_RUN = 40
POLL_EVENT_SUFFIX = ':api-poll'
# The outcome reported for a class with several Zoom runs: the most useful one.
OUTCOME_PRIORITY = ('queued', 'would_queue', 'zoom_processing', 'already_queued')


class RecordingLookupError(Exception):
    """A permanent Zoom API answer (missing scope, unknown meeting) worth showing to an admin."""

    def __init__(self, message, stop_run=False):
        super().__init__(message)
        self.stop_run = stop_run  # the same answer would come for every class (e.g. missing scope)


def meeting_id_for(live_class):
    """Numeric Zoom meeting ID of the class, from the stored ID or its join/host link."""
    meeting_id = str(live_class.zoom_meeting_id or '').strip()
    if meeting_id:
        return meeting_id
    match = re.search(r'/(?:j|s|w)/(\d+)', f"{live_class.meeting_url or ''} {live_class.host_url or ''}")
    return match.group(1) if match else ''


def recording_start(data):
    from courses.tasks import recording_started_at
    return recording_started_at(data)


def _file_done(f):
    return bool(f.get('download_url')) and str(f.get('status') or 'completed').lower() == 'completed'


def files_ready(data):
    """True when Zoom has finished the class video (other files, e.g. a transcript, may still be in progress)."""
    return any(
        str(f.get('file_type', '')).upper() == 'MP4' and _file_done(f)
        for f in (data or {}).get('recording_files') or []
    )


def finished_files_only(data):
    """The recording with only the files Zoom has finished, so the transfer does not wait on the rest."""
    return dict(data, recording_files=[f for f in data.get('recording_files') or [] if _file_done(f)])


def _get_recording(identifier, headers):
    """Recording of one meeting run (or of a meeting ID's latest run), or None when Zoom has none."""
    from courses.services.zoom_attendance import _zoom_get, encode_zoom_uuid

    res = _zoom_get(f"https://api.zoom.us/v2/meetings/{encode_zoom_uuid(identifier)}/recordings", headers)
    if res.status_code == 200:
        return res.json() or None
    if res.status_code == 404:
        return None
    try:
        err = res.json() or {}
    except Exception:
        err = {}
    message = str(err.get('message') or '')
    if err.get('code') == 3301 or 'does not exist' in message.lower() or 'in progress' in message.lower():
        return None
    if err.get('code') == 4711 or 'scope' in message.lower():
        raise RecordingLookupError(
            "Zoom API token is missing 'recording:read:admin' scope. Please add 'Recording -> View all "
            "user recordings' in your Zoom App Marketplace app.",
            stop_run=True,
        )
    if res.status_code == 401:
        raise RecordingLookupError("Zoom refused our API login (HTTP 401).", stop_run=True)
    raise RecordingLookupError(message or f"Zoom API error (HTTP {res.status_code}).")


def find_class_recordings(live_class):
    """
    Zoom recordings ({uuid, start_time, recording_files, ...}) of the meeting runs
    that belong to this class, earliest first. Empty when Zoom has none (yet).
    Raises ZoomTransientError (429/5xx/network) or RecordingLookupError.
    """
    from courses.services.zoom_attendance import (
        ZoomAttendanceService, _zoom_get, encode_zoom_uuid, parse_zoom_timestamp,
    )
    from courses.services.zoom_meeting_runs import class_window

    meeting_id = meeting_id_for(live_class)
    if not meeting_id:
        raise RecordingLookupError("Could not find the Zoom meeting ID of this class.")
    headers = ZoomAttendanceService._zoom_headers()
    window_start, window_end = class_window(live_class)

    def in_window(at):
        return at is not None and window_start <= at <= window_end

    found = {}
    # The runs of this meeting that started during this class (a class restarted in
    # Zoom has several runs, each with its own recording).
    res = _zoom_get(f"https://api.zoom.us/v2/past_meetings/{encode_zoom_uuid(meeting_id)}/instances", headers)
    if res.status_code == 200:
        runs = []
        for inst in (res.json() or {}).get('meetings', []):
            start = parse_zoom_timestamp(inst.get('start_time')) if inst.get('start_time') else None
            if inst.get('uuid') and in_window(start):
                runs.append(inst['uuid'])
        for run_uuid in runs:
            data = _get_recording(run_uuid, headers)
            if data and data.get('recording_files') and in_window(recording_start(data)):
                found[data.get('uuid') or run_uuid] = data
    if not found:
        # Instances list unavailable or empty: the meeting ID's latest recording,
        # used only when it was recorded during this class.
        data = _get_recording(meeting_id, headers)
        if data and data.get('recording_files') and in_window(recording_start(data)):
            found[data.get('uuid') or meeting_id] = data
    return sorted(found.values(), key=lambda d: recording_start(d) or window_start)


def _has_record_function():
    """True when the database stores webhook events through fn_record_authenticated_webhook (production)."""
    if connection.vendor != 'postgresql':
        return False
    with connection.cursor() as cursor:
        cursor.execute("SELECT 1 FROM pg_proc WHERE proname = 'fn_record_authenticated_webhook' LIMIT 1")
        return cursor.fetchone() is not None


def _record_event(event_id, payload, live_class, meeting_uuid):
    """Stores the recording like a received webhook. Returns (event id, already existed)."""
    from courses.models import ZoomWebhookEvent

    if _has_record_function():
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT id, is_existing FROM fn_record_authenticated_webhook(%s, %s, %s::jsonb, %s, %s, %s, %s)",
                [event_id, 'recording.completed', json.dumps(payload), live_class.id, meeting_uuid, '', None],
            )
            row = cursor.fetchone()
        return row[0], bool(row[1])
    event, created = ZoomWebhookEvent.objects.get_or_create(
        event_id=event_id,
        defaults={
            'event_type': 'recording.completed',
            'payload': payload,
            'live_class': live_class,
            'meeting_uuid': meeting_uuid,
            'status': ZoomWebhookEvent.Status.RECEIVED,
        },
    )
    return event.id, not created


def _already_handled(meeting_uuid):
    """True when a recording.completed event for this run exists that is done or still retryable."""
    from courses.models import ZoomWebhookEvent

    for status, payload in ZoomWebhookEvent.objects.filter(
        event_type='recording.completed', meeting_uuid=meeting_uuid,
    ).values_list('status', 'payload'):
        if status != ZoomWebhookEvent.Status.FAILED:
            return True
        payload = payload if isinstance(payload, dict) else {}
        if not (payload.get('_terminal_failure') is True or payload.get('_retryable') is False):
            return True  # the 30-minute watchdog retries it
    return False


def candidate_classes(now=None, since=None, until=None):
    """Ended Zoom classes without a recording, newest first."""
    from courses.models import LiveClass

    now = now or timezone.now()
    since = since or (now - LOOKBACK)
    until = min(until or now, now)
    qs = (
        LiveClass.objects
        .filter(meeting_provider=LiveClass.MeetingProvider.ZOOM, is_recording_only=False)
        .filter(scheduled_start__gte=since, scheduled_start__lte=until - READY_AFTER)
        .exclude(status=LiveClass.ClassStatus.CANCELLED)
        .filter(Q(recording_url='') | Q(recording_url__isnull=True))
        .order_by('-scheduled_start')
    )
    return [
        lc for lc in qs
        if lc.scheduled_start + datetime.timedelta(minutes=lc.duration_minutes or 60) + READY_AFTER <= now
    ]


def poll_missing_recordings(now=None, since=None, until=None, limit=MAX_CLASSES_PER_RUN, apply=True):
    """
    Queues the Zoom recording of every ended class that has none yet. With
    apply=False nothing is stored or queued (preview). Returns
    {"checked": n, "results": [(class id, outcome), ...], "stopped": reason or ""}.
    Outcomes: queued, would_queue, already_queued, zoom_processing, no_recording,
    in_progress, error: <message>.
    """
    from courses.models import ZoomWebhookEvent
    from courses.services.zoom_attendance import ZoomTransientError

    results, stopped = [], ''
    classes = candidate_classes(now=now, since=since, until=until)[:limit]
    for live_class in classes:
        if ZoomWebhookEvent.objects.filter(
            event_type='recording.completed', live_class=live_class,
            status__in=[ZoomWebhookEvent.Status.RECEIVED, ZoomWebhookEvent.Status.PROCESSING],
        ).exists():
            results.append((live_class.id, 'in_progress'))
            continue
        try:
            recordings = find_class_recordings(live_class)
        except ZoomTransientError as exc:
            stopped = f"Zoom busy or unreachable ({exc}); the next run continues."
            break
        except RecordingLookupError as exc:
            results.append((live_class.id, f"error: {exc}"))
            if exc.stop_run:
                stopped = str(exc)
                break
            continue
        except Exception as exc:  # e.g. Zoom login failed
            logger.exception(f"[RecordingPoll] LiveClass #{live_class.id}: lookup failed.")
            stopped = f"{exc.__class__.__name__}: {exc}"
            break

        if not recordings:
            results.append((live_class.id, 'no_recording'))
            continue
        outcomes = set()
        for data in recordings:
            meeting_uuid = str(data.get('uuid') or '')
            if not files_ready(data):
                outcomes.add('zoom_processing')
                continue
            if not meeting_uuid or _already_handled(meeting_uuid):
                outcomes.add('already_queued')
                continue
            if not apply:
                outcomes.add('would_queue')
                continue
            payload = {
                'event': 'recording.completed',
                'event_ts': int(timezone.now().timestamp() * 1000),
                'payload': {'object': finished_files_only(data)},
                '_source': 'zoom_api_poll',
            }
            event_id, existed = _record_event(
                f"zoom:recording.completed:{meeting_uuid}{POLL_EVENT_SUFFIX}", payload, live_class, meeting_uuid,
            )
            if existed:
                outcomes.add('already_queued')
                continue
            from courses.tasks import process_zoom_recording_completed
            process_zoom_recording_completed.delay(event_id)
            outcomes.add('queued')
            logger.info(f"[RecordingPoll] LiveClass #{live_class.id}: queued Zoom recording (event #{event_id}).")
        outcome = next(o for o in OUTCOME_PRIORITY if o in outcomes or o == 'already_queued')
        results.append((live_class.id, outcome))
    return {"checked": len(results), "results": results, "stopped": stopped}
