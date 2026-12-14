"""
Class times in a student's own time zone, for live-class notifications.

Students do not store a time zone, so it comes from the country code of their phone
number (phonenumbers' time-zone data). Countries spanning several zones use the
zone most of our students live in (PREFERRED_ZONE); anything unknown -- no phone,
an unparsable number -- falls back to India time, as before.
"""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import phonenumbers
from phonenumbers import timezone as phone_timezones

DEFAULT_ZONE = "Asia/Kolkata"

# Region -> zone where phonenumbers returns several zones, a wrong one, or none.
PREFERRED_ZONE = {
    "GB": "Europe/London",
    "IE": "Europe/Dublin",
    "AU": "Australia/Sydney",
    "NZ": "Pacific/Auckland",
    "NO": "Europe/Oslo",
    "ES": "Europe/Madrid",
    "IT": "Europe/Rome",
    "JP": "Asia/Tokyo",
    "MY": "Asia/Kuala_Lumpur",
    "PT": "Europe/Lisbon",
    "IN": DEFAULT_ZONE,
}


def zone_for_phone(phone_number) -> str:
    """IANA time-zone name for a phone number; India time when it cannot be told."""
    text = (phone_number or "").strip()
    if not text:
        return DEFAULT_ZONE
    try:
        number = phonenumbers.parse(text if text.startswith("+") else "+" + text, None)
    except phonenumbers.NumberParseException:
        return DEFAULT_ZONE
    # A number the library calls invalid (a digit short, a reserved range) still names its
    # country through the country code; use that country's zone rather than India's.
    region = phonenumbers.region_code_for_number(number) or phonenumbers.region_code_for_country_code(
        number.country_code
    )
    if region in PREFERRED_ZONE:
        return PREFERRED_ZONE[region]
    candidates = list(phone_timezones.time_zones_for_number(number))
    if region and region != "ZZ":
        example = phonenumbers.example_number(region)
        if example is not None:
            candidates += list(phone_timezones.time_zones_for_number(example))
    for zone in candidates:
        if zone == "Etc/Unknown":
            continue
        try:
            ZoneInfo(zone)
            return zone
        except Exception:
            continue
    return DEFAULT_ZONE


def _zone_label(local: datetime, zone: str) -> str:
    """'IST', 'GMT', 'CET', 'EST'... or 'GMT+4' when the zone has no letter abbreviation.
    'IST' is kept only for India (Ireland's summer time is also called IST)."""
    abbr = local.strftime("%Z")
    if abbr.isalpha() and not (abbr == "IST" and zone != DEFAULT_ZONE):
        return abbr
    offset = local.utcoffset() or timedelta(0)
    minutes = int(offset.total_seconds() // 60)
    sign = "+" if minutes >= 0 else "-"
    hours, mins = divmod(abs(minutes), 60)
    return f"GMT{sign}{hours}" + (f":{mins:02d}" if mins else "")


def format_class_time(dt: datetime, zone: str = DEFAULT_ZONE, with_date: bool = True) -> str:
    """e.g. 'Dec 15, 2026, 6:00 PM IST' or 'Dec 15, 2026, 4:30 PM GMT+4';
    with_date=False gives just '6:00 PM IST'."""
    if dt is None:
        return ""
    local = dt.astimezone(ZoneInfo(zone))
    hour = local.strftime("%I").lstrip("0") or "12"
    clock = f"{hour}:{local.strftime('%M %p')} {_zone_label(local, zone)}"
    return f"{local.strftime('%b %d, %Y')}, {clock}" if with_date else clock


def class_time_for(user, dt: datetime, with_date: bool = True) -> str:
    """The class time as this user should read it (their phone's country)."""
    return format_class_time(dt, zone_for_phone(getattr(user, "phone_number", None)), with_date=with_date)
