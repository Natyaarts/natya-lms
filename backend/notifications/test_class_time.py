from datetime import datetime, timezone as dt_timezone
from types import SimpleNamespace

from django.test import SimpleTestCase

from notifications.class_time import class_time_for, format_class_time, zone_for_phone

# 12:30 UTC on a winter day = 6:00 PM in India.
WINTER = datetime(2026, 12, 15, 12, 30, tzinfo=dt_timezone.utc)
# 12:30 UTC on a summer day (European/US daylight saving in force).
SUMMER = datetime(2026, 7, 15, 12, 30, tzinfo=dt_timezone.utc)


class ZoneForPhoneTests(SimpleTestCase):
    def test_known_countries(self):
        cases = {
            "+919876543210": "Asia/Kolkata",
            "+971501234567": "Asia/Dubai",
            "+447400123456": "Europe/London",
            "+353871234567": "Europe/Dublin",
            "+61412345678": "Australia/Sydney",
            "+966501234567": "Asia/Riyadh",
            "+97455123456": "Asia/Qatar",
            "+4915112345678": "Europe/Berlin",
        }
        for phone, zone in cases.items():
            with self.subTest(phone=phone):
                self.assertEqual(zone_for_phone(phone), zone)

    def test_number_without_plus_is_read_as_international(self):
        self.assertEqual(zone_for_phone("971501234567"), "Asia/Dubai")

    def test_invalid_number_still_uses_its_country(self):
        # Reserved UK drama range / a UAE number a digit short: not valid, country still known.
        self.assertEqual(zone_for_phone("+447700900123"), "Europe/London")
        self.assertEqual(zone_for_phone("+9715012345"), "Asia/Dubai")
        self.assertEqual(zone_for_phone("+12125550199"), "America/New_York")

    def test_unknown_numbers_fall_back_to_india(self):
        for phone in (None, "", "   ", "abc", "+0000"):
            with self.subTest(phone=phone):
                self.assertEqual(zone_for_phone(phone), "Asia/Kolkata")


class FormatClassTimeTests(SimpleTestCase):
    def test_india(self):
        self.assertEqual(format_class_time(WINTER, "Asia/Kolkata"), "Dec 15, 2026, 6:00 PM IST")

    def test_uae_has_no_letter_abbreviation(self):
        self.assertEqual(format_class_time(WINTER, "Asia/Dubai"), "Dec 15, 2026, 4:30 PM GMT+4")

    def test_uk_winter_and_summer(self):
        self.assertEqual(format_class_time(WINTER, "Europe/London"), "Dec 15, 2026, 12:30 PM GMT")
        self.assertEqual(format_class_time(SUMMER, "Europe/London"), "Jul 15, 2026, 1:30 PM BST")

    def test_irish_summer_time_is_not_shown_as_ist(self):
        self.assertEqual(format_class_time(SUMMER, "Europe/Dublin"), "Jul 15, 2026, 1:30 PM GMT+1")

    def test_date_changes_across_the_world(self):
        late = datetime(2026, 12, 15, 18, 0, tzinfo=dt_timezone.utc)  # 11:30 PM India
        self.assertEqual(format_class_time(late, "Australia/Sydney"), "Dec 16, 2026, 5:00 AM AEDT")
        self.assertEqual(format_class_time(late, "America/Toronto"), "Dec 15, 2026, 1:00 PM EST")

    def test_half_hour_offset_label(self):
        self.assertEqual(format_class_time(WINTER, "Asia/Kathmandu"), "Dec 15, 2026, 6:15 PM GMT+5:45")

    def test_class_time_for_uses_the_users_phone(self):
        self.assertEqual(class_time_for(SimpleNamespace(phone_number="+971501234567"), WINTER),
                         "Dec 15, 2026, 4:30 PM GMT+4")
        self.assertEqual(class_time_for(SimpleNamespace(phone_number=None), WINTER),
                         "Dec 15, 2026, 6:00 PM IST")

    def test_time_only(self):
        self.assertEqual(format_class_time(WINTER, "Asia/Kolkata", with_date=False), "6:00 PM IST")
        self.assertEqual(class_time_for(SimpleNamespace(phone_number="+447400123456"), WINTER, with_date=False),
                         "12:30 PM GMT")
