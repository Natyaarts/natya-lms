"""
Attendance outcomes: PRESENT / LATE / EXCUSED, ABSENT only when confirmed, and
NOT_VERIFIED when the evidence is insufficient.

Missing attendance evidence, or a Zoom joiner who could not be identified, must
never turn into ABSENT; opening class lists or attendance screens must never
create attendance records or batch memberships.

Uses the reliability-test harness (real endpoints, real reconcile task; only
Zoom's HTTP API is replaced by fixtures in Zoom's documented shape).
"""
import datetime
from unittest import mock

from django.test import override_settings
from rest_framework.test import APIClient

from courses.models import (
    Attendance, Enrollment, LiveBatch, LiveBatchStudent, LiveClass, LiveClassRegistrant, UnmatchedZoomParticipant,
)
from courses.services.zoom_attendance import ZoomAttendanceService
from courses.test_zoom_attendance_reliability import User, _Base

NV = Attendance.Status.NOT_VERIFIED


class _Outcome(_Base):
    def setUp(self):
        super().setUp()
        LiveClass.objects.filter(pk=self.lc.pk).update(status=LiveClass.ClassStatus.COMPLETED)
        self.lc.refresh_from_db()
        self.admin = User.objects.create_user(username="nv_admin", password="x", is_staff=True, is_superuser=True)
        LiveClassRegistrant.objects.create(live_class=self.lc, student=self.s1, registrant_id="reg-s1", email="e@x.test")
        self.report_rows = [self.row(uid="1", name="a", join=self.at(0), leave=self.at(60), registrant_id="reg-s1")]

    def api(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client

    def attendance_api(self, user, live_class=None):
        res = self.api(user).get(f"/api/courses/live-classes/{(live_class or self.lc).id}/attendance/")
        self.assertEqual(res.status_code, 200, res.content)
        return {row["student"]: row for row in res.data}

    def guest_row(self):
        return self.row(uid="9", name="Phone", join=self.at(0), leave=self.at(60))


class NoEvidenceTests(_Outcome):
    # 1. No attendance evidence -> NOT VERIFIED
    def test_no_evidence_is_not_verified_and_nothing_is_written(self):
        rows = self.attendance_api(self.teacher)
        self.assertEqual({sid: r["status"] for sid, r in rows.items()}, {self.s1.id: NV, self.s2.id: NV, self.s3.id: NV})
        self.assertTrue(all(r["id"] is None and r["suggested_status"] == NV for r in rows.values()))
        self.assertEqual(Attendance.objects.filter(live_class=self.lc).count(), 0)

        own = self.attendance_api(self.s2)
        self.assertEqual(list(own), [self.s2.id])  # a student sees only their own outcome
        self.assertEqual(own[self.s2.id]["status"], NV)
        self.assertEqual(Attendance.objects.filter(live_class=self.lc).count(), 0)

    def test_tapping_join_is_not_attendance_and_not_absence(self):
        LiveClass.objects.filter(pk=self.lc.pk).update(status=LiveClass.ClassStatus.LIVE)
        self.lc.refresh_from_db()
        self.tap_join(self.s2, "reg-s2")
        self.assertEqual(self.att(self.s2).status, NV)

    def test_live_attendance_panel_lists_roster_as_not_verified(self):
        res = self.api(self.teacher).get(f"/api/courses/live-classes/{self.lc.id}/attendance/live/")
        self.assertEqual(res.status_code, 200, res.content)
        statuses = {s["student_id"]: (s["status"], s["suggested_status"]) for s in res.data["students"]}
        self.assertEqual(statuses, {s.id: (NV, NV) for s in (self.s1, self.s2, self.s3)})
        self.assertEqual(res.data["total_enrolled"], 3)
        self.assertEqual(Attendance.objects.filter(live_class=self.lc).count(), 0)


class ZoomOutcomeTests(_Outcome):
    # 2. Verified Zoom attendance -> PRESENT when the configured rules are met
    def test_verified_zoom_attendance_is_present(self):
        self.reconcile()
        self.assertEqual(self.att(self.s1).status, Attendance.Status.PRESENT)
        self.assertEqual(self.attendance_api(self.s1)[self.s1.id]["status"], Attendance.Status.PRESENT)

    def test_identified_student_below_threshold_is_still_absent(self):
        LiveClassRegistrant.objects.create(live_class=self.lc, student=self.s2, registrant_id="reg-s2", email="f@x.test")
        self.report_rows.append(self.row(uid="2", name="b", join=self.at(0), leave=self.at(20), registrant_id="reg-s2"))
        self.reconcile()
        self.assertEqual(self.att(self.s2).status, Attendance.Status.ABSENT)  # existing threshold rule kept

    # 3. Unmatched Zoom participant -> NOT VERIFIED, not ABSENT
    def test_unidentified_joiner_keeps_no_shows_not_verified(self):
        self.tap_join_placeholder = Attendance.objects.create(live_class=self.lc, student=self.s2, status=NV)
        self.report_rows.append(self.guest_row())
        result = self.reconcile()
        c = result["classification"]
        self.assertTrue(c["final"])
        self.assertFalse(c["absences_confirmed"])
        self.assertEqual((c["unidentified_joiners"], c["no_show_absent"]), (1, 0))

        self.assertEqual(self.att(self.s1).status, Attendance.Status.PRESENT)
        a2 = self.att(self.s2)
        self.assertEqual((a2.status, a2.reconciliation_status), (NV, "PENDING"))  # not stamped as reconciled
        self.assertIsNone(self.att(self.s3))  # no record created
        rows = self.attendance_api(self.teacher)
        self.assertEqual((rows[self.s2.id]["status"], rows[self.s3.id]["status"]), (NV, NV))

    def test_absences_confirmed_once_every_joiner_is_identified(self):
        self.report_rows.append(self.guest_row())
        self.reconcile()
        guest = UnmatchedZoomParticipant.objects.get(live_class=self.lc)
        ZoomAttendanceService.ignore_unmatched_participant(guest.id, self.admin)  # e.g. a parent's phone
        for s in (self.s2, self.s3):
            a = self.att(s)
            self.assertEqual((a.status, a.reconciliation_status), (Attendance.Status.ABSENT, "RECONCILED"))
        from users.models import AdminAuditLog
        self.assertTrue(AdminAuditLog.objects.filter(action="ZOOM_ATTENDANCE_ABSENCES_CONFIRMED",
                                                     target_id=str(self.lc.id)).exists())

    def test_linking_the_unidentified_joiner_makes_them_present_and_confirms_the_rest(self):
        self.report_rows.append(self.guest_row())
        self.reconcile()
        guest = UnmatchedZoomParticipant.objects.get(live_class=self.lc)
        ZoomAttendanceService.link_unmatched_participant(guest.id, self.s3.id, self.admin)
        self.assertEqual(self.att(self.s3).status, Attendance.Status.PRESENT)
        self.assertEqual(self.att(self.s2).status, Attendance.Status.ABSENT)

    def test_complete_report_with_everyone_identified_confirms_no_shows(self):
        result = self.reconcile()
        self.assertTrue(result["classification"]["absences_confirmed"])
        self.assertEqual(result["classification"]["no_show_absent"], 2)
        self.assertEqual(self.att(self.s3).status, Attendance.Status.ABSENT)

    def test_historical_classes_never_get_absences_from_missing_evidence(self):
        legacy = Attendance.objects.create(live_class=self.lc, student=self.s2, status=Attendance.Status.ABSENT,
                                           notes="Did not attend the session")
        with override_settings(ZOOM_ATTENDANCE_AUTOMATION_START=self.at(24 * 60).isoformat()):
            result = ZoomAttendanceService.apply_meeting_report(self.lc, self.report_rows)  # e.g. manual Sync
            guest_free = ZoomAttendanceService.confirm_no_shows_if_conclusive(self.lc)
        self.assertTrue(result["classification"]["final"])
        self.assertEqual((result["classification"]["no_show_absent"], guest_free), (0, 0))
        legacy.refresh_from_db()
        self.assertEqual((legacy.status, legacy.reconciliation_status), (Attendance.Status.ABSENT, "PENDING"))
        self.assertIsNone(self.att(self.s3))
        self.assertEqual(self.attendance_api(self.teacher)[self.s2.id]["status"], NV)


class ManualDecisionTests(_Outcome):
    def post(self, records):
        return self.api(self.teacher).post(f"/api/courses/live-classes/{self.lc.id}/attendance/", records, format="json")

    # 4. Teacher manually marks ABSENT -> ABSENT
    def test_teacher_marks_absent(self):
        res = self.post([{"student": self.s2.id, "status": "ABSENT"}])
        self.assertEqual(res.status_code, 200, res.content)
        self.reconcile()
        a = self.att(self.s2)
        self.assertEqual((a.status, a.is_manual_override), (Attendance.Status.ABSENT, True))
        self.assertEqual(self.attendance_api(self.s2)[self.s2.id]["status"], Attendance.Status.ABSENT)

    # 5. Teacher manually marks PRESENT -> PRESENT
    def test_teacher_marks_present_even_without_zoom_evidence(self):
        self.post([{"student": self.s3.id, "status": "PRESENT"}])
        self.reconcile()
        self.assertEqual(self.att(self.s3).status, Attendance.Status.PRESENT)
        self.assertEqual(self.attendance_api(self.s3)[self.s3.id]["status"], Attendance.Status.PRESENT)

    def test_missing_or_not_verified_status_is_never_saved_as_absent(self):
        res = self.post([{"student": self.s2.id}, {"student": self.s3.id, "status": NV},
                         {"student": self.s1.id, "status": "LATE"}])
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual([r["student"] for r in res.data], [self.s1.id])
        self.assertIsNone(self.att(self.s2))
        self.assertIsNone(self.att(self.s3))
        self.assertEqual(self.att(self.s1).status, Attendance.Status.LATE)

    # 6. EXCUSED records remain EXCUSED
    def test_excused_stays_excused_through_reconciliation_and_confirmation(self):
        Attendance.objects.create(live_class=self.lc, student=self.s2, status=Attendance.Status.EXCUSED)
        self.report_rows.append(self.guest_row())
        self.reconcile()
        guest = UnmatchedZoomParticipant.objects.get(live_class=self.lc)
        ZoomAttendanceService.ignore_unmatched_participant(guest.id, self.admin)
        self.assertEqual(self.att(self.s2).status, Attendance.Status.EXCUSED)
        self.assertEqual(self.attendance_api(self.s2)[self.s2.id]["status"], Attendance.Status.EXCUSED)


@override_settings(ENABLE_ZOOM_ATTENDANCE_V2=False)
class OpeningScreensTests(_Outcome):
    """7. Opening attendance screens and class lists does not create false ABSENT records."""

    def test_lists_and_attendance_screens_create_no_records(self):
        expired = self.make_class(self.at(-24 * 60), status=LiveClass.ClassStatus.SCHEDULED)  # auto-completed on list
        with mock.patch("courses.services.recording.ZoomRecordingService.auto_sync_live_class_recording"):
            for user in (self.admin, self.teacher, self.s1):
                client = self.api(user)
                for path in ("/api/courses/live-classes/", "/api/courses/live-classes/today/",
                             "/api/courses/live-classes/upcoming/", "/api/courses/live-classes/history/"):
                    self.assertEqual(client.get(path).status_code, 200, path)
                for lc in (self.lc, expired):
                    client.get(f"/api/courses/live-classes/{lc.id}/attendance/")
                    client.get(f"/api/courses/live-classes/{lc.id}/attendance/live/")
        expired.refresh_from_db()
        self.assertEqual(expired.status, LiveClass.ClassStatus.COMPLETED)
        self.assertEqual(Attendance.objects.count(), 0)

    def test_ending_a_class_creates_no_records(self):
        live = self.make_class(self.at(-30), status=LiveClass.ClassStatus.LIVE, provider=LiveClass.MeetingProvider.OTHER,
                               store_id=False)
        res = self.api(self.admin).post(f"/api/courses/live-classes/{live.id}/end/")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(Attendance.objects.filter(live_class=live).count(), 0)

    def test_viewing_attendance_never_adds_course_students_to_a_batch(self):
        empty_batch = LiveBatch.objects.create(course=self.course, instructor=self.teacher,
                                               batch_type=LiveBatch.BatchType.GROUP)
        enrolled = User.objects.create_user(username="nv_enrolled", password="x")
        Enrollment.objects.create(user=enrolled, course=self.course)
        lc = LiveClass.objects.create(batch=empty_batch, course=self.course, instructor=self.teacher, title="Empty",
                                      meeting_url="https://example.test/m", scheduled_start=self.at(-120),
                                      duration_minutes=60, status=LiveClass.ClassStatus.COMPLETED)
        self.api(self.admin).get(f"/api/courses/live-classes/{lc.id}/attendance/")
        self.api(self.admin).get(f"/api/courses/live-classes/{lc.id}/attendance/live/")
        self.assertFalse(LiveBatchStudent.objects.filter(batch=empty_batch).exists())
        self.assertEqual(Attendance.objects.filter(live_class=lc).count(), 0)


class ExistingRecordsTests(_Outcome):
    """8. Existing attendance records are preserved (displayed, never rewritten)."""

    def test_old_records_keep_their_database_values(self):
        legacy = Attendance.objects.create(live_class=self.lc, student=self.s1, status=Attendance.Status.ABSENT,
                                           notes="Did not attend the session")
        manual = Attendance.objects.create(live_class=self.lc, student=self.s2, status=Attendance.Status.ABSENT,
                                           is_manual_override=True)
        finalized = Attendance.objects.create(live_class=self.lc, student=self.s3, status=Attendance.Status.ABSENT,
                                              reconciliation_status="RECONCILED")
        before = list(Attendance.objects.order_by("id").values())

        rows = self.attendance_api(self.teacher)
        self.attendance_api(self.s1)
        self.api(self.teacher).get(f"/api/courses/live-classes/{self.lc.id}/attendance/live/")
        self.api(self.teacher).get("/api/courses/live-classes/history/")

        self.assertEqual(before, list(Attendance.objects.order_by("id").values()))
        # An unconfirmed legacy placeholder is shown as NOT VERIFIED; confirmed absences stay ABSENT.
        self.assertEqual((rows[legacy.student_id]["status"], rows[legacy.student_id]["recorded_status"]),
                         (NV, Attendance.Status.ABSENT))
        self.assertEqual(rows[manual.student_id]["status"], Attendance.Status.ABSENT)
        self.assertEqual(rows[finalized.student_id]["status"], Attendance.Status.ABSENT)


class SameOutcomeEverywhereTests(_Outcome):
    """9. The website and the mobile app read the same API value (labels: frontend + mobile parity test)."""

    def test_student_and_admin_views_report_the_same_outcome(self):
        Attendance.objects.create(live_class=self.lc, student=self.s1, status=Attendance.Status.ABSENT,
                                  notes="Did not attend the session")  # legacy placeholder
        Attendance.objects.create(live_class=self.lc, student=self.s2, status=Attendance.Status.EXCUSED)
        admin_rows = self.attendance_api(self.teacher)
        live = {s["student_id"]: s["status"] for s in self.api(self.teacher).get(
            f"/api/courses/live-classes/{self.lc.id}/attendance/live/").data["students"]}
        for s in (self.s1, self.s2, self.s3):
            own = self.attendance_api(s)[s.id]["status"]
            self.assertEqual(own, admin_rows[s.id]["status"])
            self.assertEqual(own, live[s.id])
        self.assertEqual([admin_rows[s.id]["status"] for s in (self.s1, self.s2, self.s3)],
                         [NV, Attendance.Status.EXCUSED, NV])


class RecordingSyncTests(_Outcome):
    """Recording synchronization never creates attendance records (Zoom download and S3 upload mocked)."""

    def _sync(self):
        from courses.services.recording import ZoomRecordingService

        download = mock.MagicMock(status_code=200, headers={"content-type": "video/mp4"}, text="")
        download.iter_content.return_value = [b"\x00" * 4096]
        download.__enter__.return_value = download
        download.__exit__.return_value = False
        with mock.patch("courses.services.recording.requests.get", return_value=download) as get, \
             mock.patch.object(ZoomRecordingService, "upload_file_to_s3",
                               return_value="https://s3.example.test/recordings/rec.mp4") as upload:
            url = ZoomRecordingService.download_and_save_to_s3(
                self.lc.id, "https://zoom.example.test/rec/download/abc", download_token="tok")
        self.assertEqual(get.call_count, 1)
        self.assertEqual(upload.call_count, 1)
        return url

    def test_recording_sync_creates_no_attendance_records(self):
        url = self._sync()
        self.assertEqual(url, "https://s3.example.test/recordings/rec.mp4")
        self.lc.refresh_from_db()
        self.assertEqual(self.lc.recording_url, url)  # the sync itself really ran
        self.assertEqual(Attendance.objects.filter(live_class=self.lc).count(), 0)
        rows = self.attendance_api(self.teacher)
        self.assertEqual({r["status"] for r in rows.values()}, {NV})

    def test_recording_sync_leaves_existing_records_unchanged(self):
        Attendance.objects.create(live_class=self.lc, student=self.s1, status=Attendance.Status.ABSENT,
                                  is_manual_override=True, marked_by=self.teacher)
        Attendance.objects.create(live_class=self.lc, student=self.s2, status=Attendance.Status.EXCUSED)
        before = list(Attendance.objects.order_by("id").values())
        self._sync()
        self.assertEqual(before, list(Attendance.objects.order_by("id").values()))
        self.assertIsNone(self.att(self.s3))


class LegacyAbsentDisplayTests(_Outcome):
    """
    Old automatic placeholders (identified only by their fixed system notes) are
    shown as NOT VERIFIED; every other ABSENT -- including teacher decisions saved
    before the manual flag existed (2026-11-03) -- stays ABSENT. Nothing is written.
    """

    def outcome(self, **fields):
        Attendance.objects.filter(live_class=self.lc, student=self.s1).delete()
        att = Attendance.objects.create(live_class=self.lc, student=self.s1, status=Attendance.Status.ABSENT,
                                        marked_by=self.teacher, **fields)
        before = list(Attendance.objects.filter(pk=att.pk).values())
        shown = self.attendance_api(self.teacher)[self.s1.id]
        self.assertEqual(before, list(Attendance.objects.filter(pk=att.pk).values()))  # database value unchanged
        self.assertEqual(shown["recorded_status"], Attendance.Status.ABSENT)
        return shown["status"]

    # The three exact legacy automatic patterns
    def test_list_or_screen_placeholder_is_not_verified(self):
        self.assertEqual(self.outcome(notes="Did not attend the session"), NV)

    def test_recording_sync_placeholder_is_not_verified(self):
        self.assertEqual(self.outcome(notes="Automatically marked ABSENT on session completion"), NV)

    def test_join_placeholder_is_not_verified(self):
        self.assertEqual(self.outcome(notes="Joined session link at 18:02"), NV)

    # Genuine teacher-marked historical ABSENT records
    def test_teacher_absent_saved_before_the_manual_flag_existed_stays_absent(self):
        # The pre-2026-11-03 teacher Save: update_or_create(status=ABSENT, notes=<submitted or ''>), no flag.
        self.assertEqual(self.outcome(notes=""), Attendance.Status.ABSENT)

    def test_teacher_absent_with_a_teacher_note_stays_absent(self):
        self.assertEqual(self.outcome(notes="Informed the teacher she was unwell"), Attendance.Status.ABSENT)

    def test_teacher_absent_after_the_manual_flag_stays_absent_even_with_a_placeholder_note(self):
        # Teacher re-marked an old placeholder without typing a note: the note stays, the flag is set.
        self.assertEqual(self.outcome(notes="Did not attend the session", is_manual_override=True),
                         Attendance.Status.ABSENT)

    def test_zoom_finalized_absent_with_a_placeholder_note_stays_absent(self):
        self.assertEqual(self.outcome(notes="Did not attend the session", reconciliation_status="RECONCILED"),
                         Attendance.Status.ABSENT)

    def test_near_miss_notes_are_not_treated_as_placeholders(self):
        for notes in ("did not attend the session", "Did not attend the session.", "Joined session at 18:02",
                      "Recorded via Zoom webhook"):
            self.assertEqual(self.outcome(notes=notes), Attendance.Status.ABSENT, notes)


class HistoryTotalsTests(_Outcome):
    """The admin history badge counts the eligible roster, not just the records."""

    def badge(self, user=None):
        d = self.api(user or self.admin).get(f"/api/courses/live-classes/{self.lc.id}/").data
        return d["attendance_present_count"], d["attendance_total_count"]

    def history_badge(self):
        res = self.api(self.admin).get("/api/courses/live-classes/history/?page_size=100")
        rows = res.data.get("results", res.data)
        row = next(r for r in rows if r["id"] == self.lc.id)
        return row["attendance_present_count"], row["attendance_total_count"]

    def test_three_student_batch_with_one_record(self):
        Attendance.objects.create(live_class=self.lc, student=self.s1, status=Attendance.Status.PRESENT)
        self.assertEqual(self.badge(), (1, 3))
        self.assertEqual(self.history_badge(), (1, 3))
        self.assertEqual(Attendance.objects.filter(live_class=self.lc).count(), 1)  # nothing created

    def test_no_records_counts_the_eligible_roster(self):
        self.assertEqual(self.badge(), (0, 3))

    def test_ineligible_batch_members_are_not_counted(self):
        Attendance.objects.create(live_class=self.lc, student=self.s1, status=Attendance.Status.PRESENT)
        mentor = User.objects.create_user(username="nv_mentor", password="x", is_mentor=True)
        self.batch.mentor = mentor
        self.batch.save(update_fields=["mentor"])
        staff = User.objects.create_user(username="nv_staff", password="x", is_staff=True)
        protected = User.objects.create_user(username="nv_protected", password="x")
        inactive = User.objects.create_user(username="nv_inactive", password="x", is_active=False)
        for u in (self.teacher, mentor, staff, protected, inactive):
            LiveBatchStudent.objects.create(batch=self.batch, student=u)
        with override_settings(ZOOM_ATTENDANCE_EXCLUDED_USER_IDS=frozenset({protected.id})):
            self.assertEqual(self.badge(), (1, 3))

    def test_records_above_the_roster_are_still_counted(self):
        # e.g. a student removed from the batch after the class keeps their record
        former = User.objects.create_user(username="nv_former", password="x")
        for s in (self.s1, self.s2, self.s3, former):
            Attendance.objects.create(live_class=self.lc, student=s, status=Attendance.Status.PRESENT)
        self.assertEqual(self.badge(), (4, 4))
