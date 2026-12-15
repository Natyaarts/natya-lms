"""
Filters for the admin "Live class history" list
(GET /api/courses/live-classes/history/). Every filter is optional and they
combine with AND. An unknown value is refused (400) instead of being ignored,
so a typo never silently lists every class.

  date_from, date_to  YYYY-MM-DD, inclusive, as calendar days in `tz` (the
                      admin's IANA time zone; default and fallback
                      Asia/Kolkata -- the server itself runs in UTC)
  q                   words; each must match the class title, course, batch
                      ("Group Batch #894" -> "group", "batch", "894"), or the
                      teacher, substitute or mentor name. Case, spacing and
                      common punctuation are ignored ("g182" finds "G 182 CMS").
  teacher             user id: the class's teacher or substitute (or the
                      batch's teacher when the class has none)
  mentor              user id: the batch's mentor
  provider            ZOOM | GOOGLE_MEET | TEAMS | OTHER | UPLOADED (a video
                      uploaded by hand, no live meeting)
  has_recording       true | false
  report              shared | in_review | missing
  attendance          attended (someone present or late) | none |
                      to_identify (Zoom joiners not yet matched to a student)
  class_type          series | single
  batch_type          GROUP | ONE_TO_ONE
  sort                newest (default) | oldest

`course` and `batch` are applied by LiveClassViewSet.get_queryset.
"""
import datetime as dt
import re
import zoneinfo

from django.db.models import Exists, OuterRef, Q, Value
from django.db.models.functions import Lower, Replace
from rest_framework.exceptions import ValidationError

from courses.models import Attendance, LiveBatch, LiveClass, UnmatchedZoomParticipant

DEFAULT_ZONE = "Asia/Kolkata"
UPLOADED = "UPLOADED"
MAX_SEARCH_WORDS = 8

# Characters that search ignores, on both sides (query words and the text searched).
_IGNORED = " -.,_()/#:&'"
_WORD_SPLIT = re.compile(r"[\s\-.,_()/#:&']+")
_PEOPLE = ("instructor", "substitute_instructor", "batch__instructor", "batch__mentor")


def search_words(text):
    """Lower-cased words with the ignored characters removed (at most 8, 60 chars each)."""
    return [w[:60] for w in _WORD_SPLIT.split((text or "").lower()) if w][:MAX_SEARCH_WORDS]


def _squashed(field):
    expr = Lower(field)
    for ch in _IGNORED:
        expr = Replace(expr, Value(ch), Value(""))
    return expr


def _zone(name):
    # The admin's time zone; an unknown name falls back to India time.
    for candidate in ((name or "").strip(), DEFAULT_ZONE):
        if not candidate:
            continue
        try:
            return zoneinfo.ZoneInfo(candidate)
        except (zoneinfo.ZoneInfoNotFoundError, ValueError, OSError):
            continue
    return dt.timezone(dt.timedelta(hours=5, minutes=30))


def _choice(params, key, allowed, upper=False):
    raw = (params.get(key) or "").strip()
    value = raw.upper() if upper else raw.lower()
    if value and value not in allowed:
        raise ValidationError({key: [f"Use one of: {', '.join(sorted(allowed))}."]})
    return value


def _user_id(params, key):
    raw = (params.get(key) or "").strip()
    if raw and not raw.isdigit():
        raise ValidationError({key: ["Use the user's ID."]})
    return int(raw) if raw else None


def apply_history_filters(queryset, params):
    """`queryset` filtered and ordered by the history query parameters (see module docstring)."""
    days = {}
    for key in ("date_from", "date_to"):
        raw = (params.get(key) or "").strip()
        if not raw:
            continue
        try:
            days[key] = dt.date.fromisoformat(raw)
        except ValueError:
            raise ValidationError({key: ["Use the date format YYYY-MM-DD."]})
    if days:
        zone = _zone(params.get("tz"))
        if "date_from" in days:
            queryset = queryset.filter(
                scheduled_start__gte=dt.datetime.combine(days["date_from"], dt.time.min, tzinfo=zone))
        if "date_to" in days:
            queryset = queryset.filter(
                scheduled_start__lt=dt.datetime.combine(days["date_to"] + dt.timedelta(days=1), dt.time.min, tzinfo=zone))

    teacher = _user_id(params, "teacher")
    if teacher:
        queryset = queryset.filter(
            Q(instructor_id=teacher) | Q(substitute_instructor_id=teacher)
            | Q(instructor__isnull=True, batch__instructor_id=teacher))

    mentor = _user_id(params, "mentor")
    if mentor:
        queryset = queryset.filter(batch__mentor_id=mentor)

    provider = _choice(params, "provider", set(LiveClass.MeetingProvider.values) | {UPLOADED}, upper=True)
    if provider == UPLOADED:
        queryset = queryset.filter(is_recording_only=True)
    elif provider:
        queryset = queryset.filter(meeting_provider=provider, is_recording_only=False)

    recording = _choice(params, "has_recording", {"true", "false", "1", "0", "yes", "no"})
    if recording in ("true", "1", "yes"):
        queryset = queryset.exclude(recording_url="")
    elif recording:
        queryset = queryset.filter(recording_url="")

    report = _choice(params, "report", {"shared", "in_review", "missing"})
    if report == "shared":
        queryset = queryset.filter(report__is_visible_to_students=True)
    elif report == "in_review":
        queryset = queryset.filter(report__isnull=False, report__is_visible_to_students=False)
    elif report == "missing":
        queryset = queryset.filter(report__isnull=True)

    attendance = _choice(params, "attendance", {"attended", "none", "to_identify"})
    present = Attendance.objects.filter(
        live_class=OuterRef("pk"), status__in=[Attendance.Status.PRESENT, Attendance.Status.LATE])
    if attendance == "attended":
        queryset = queryset.filter(Exists(present))
    elif attendance == "none":
        # An uploaded video is not a class anyone could attend.
        queryset = queryset.filter(~Exists(present), is_recording_only=False)
    elif attendance == "to_identify":
        queryset = queryset.filter(Exists(UnmatchedZoomParticipant.objects.filter(
            live_class=OuterRef("pk"), status=UnmatchedZoomParticipant.Status.PENDING)))

    class_type = _choice(params, "class_type", {"series", "single"})
    if class_type:
        queryset = queryset.filter(recurrence_rule__isnull=(class_type == "single"))

    batch_type = _choice(params, "batch_type", set(LiveBatch.BatchType.values), upper=True)
    if batch_type:
        queryset = queryset.filter(batch__batch_type=batch_type)

    words = search_words(params.get("q"))
    if words:
        queryset = queryset.alias(_q_title=_squashed("title"), _q_course=_squashed("course__title"))
        for word in words:
            condition = (
                Q(_q_title__contains=word) | Q(_q_course__contains=word)
                | Q(batch__batch_type__icontains=word)
            )
            for person in _PEOPLE:
                for part in ("first_name", "last_name", "username"):
                    condition |= Q(**{f"{person}__{part}__icontains": word})
            if word.isdigit():
                condition |= Q(batch_id=int(word))
            if word in ("batch", "batches"):
                # Every row with a batch shows "... Batch #<id>".
                condition |= Q(batch__isnull=False)
            queryset = queryset.filter(condition)

    sort = _choice(params, "sort", {"newest", "oldest"})
    if sort == "oldest":
        return queryset.order_by("scheduled_start", "id")
    return queryset.order_by("-scheduled_start", "-id")
