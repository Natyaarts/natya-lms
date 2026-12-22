"""
Fetches missing Zoom recordings from Zoom's API for ended classes in a date range.

Preview by default (nothing stored or queued); --apply queues the transfers,
which run on the recordings worker exactly like a received webhook.

    python manage.py sync_missing_zoom_recordings --since 2026-12-01
    python manage.py sync_missing_zoom_recordings --since 2026-12-01 --apply
"""
import datetime
from collections import Counter

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from courses.models import LiveClass
from courses.services.zoom_recording_poll import poll_missing_recordings


def _day(value, end=False):
    try:
        day = datetime.date.fromisoformat(value)
    except ValueError:
        raise CommandError(f"Not a date (YYYY-MM-DD): {value}")
    at = datetime.datetime.combine(day, datetime.time.max if end else datetime.time.min)
    return timezone.make_aware(at)


class Command(BaseCommand):
    help = "Fetch missing Zoom recordings from Zoom's API (preview unless --apply)."

    def add_arguments(self, parser):
        parser.add_argument('--since', required=True, help='First class date, YYYY-MM-DD (local time).')
        parser.add_argument('--until', help='Last class date, YYYY-MM-DD (default: now).')
        parser.add_argument('--limit', type=int, default=300)
        parser.add_argument('--apply', action='store_true', help='Queue the transfers (default: preview only).')

    def handle(self, *args, **opts):
        since = _day(opts['since'])
        until = _day(opts['until'], end=True) if opts.get('until') else None
        summary = poll_missing_recordings(since=since, until=until, limit=opts['limit'], apply=opts['apply'])
        classes = LiveClass.objects.in_bulk([class_id for class_id, _ in summary['results']])
        for class_id, outcome in summary['results']:
            lc = classes.get(class_id)
            when = timezone.localtime(lc.scheduled_start).strftime('%d %b %H:%M') if lc else '?'
            title = (lc.title if lc else '')[:45]
            self.stdout.write(f"#{class_id:<6} {when}  {title:<45}  {outcome}")
        counts = Counter(outcome.split(':', 1)[0] for _, outcome in summary['results'])
        self.stdout.write(f"\nChecked {summary['checked']} class(es): {dict(counts)}")
        if summary['stopped']:
            self.stdout.write(self.style.WARNING(f"Stopped early: {summary['stopped']}"))
        if not opts['apply']:
            self.stdout.write("Preview only. Run again with --apply to fetch the recordings.")
