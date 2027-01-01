import { describe, expect, it } from "vitest";
import {
  attendanceStatusLabel,
  attendanceStatusTone,
  isAttendanceDecision,
  isAttendedStatus,
  MANUAL_ATTENDANCE_STATUSES,
  normalizeAttendanceStatus,
} from "./attendanceStatus";

describe("attendance outcome labels", () => {
  it("treats missing or unknown attendance as Not verified, never Absent", () => {
    for (const raw of [undefined, null, "", "SOMETHING_NEW", 0]) {
      expect(normalizeAttendanceStatus(raw)).toBe("NOT_VERIFIED");
      expect(attendanceStatusLabel(raw)).toBe("Not verified");
      expect(attendanceStatusTone(raw)).toBe("neutral");
      expect(isAttendanceDecision(raw)).toBe(false);
    }
  });

  it("labels every outcome", () => {
    expect(["PRESENT", "LATE", "ABSENT", "EXCUSED", "NOT_VERIFIED"].map(attendanceStatusLabel)).toEqual([
      "Present", "Late", "Absent", "Excused", "Not verified",
    ]);
  });

  it("lets teachers choose only real decisions", () => {
    expect([...MANUAL_ATTENDANCE_STATUSES]).toEqual(["PRESENT", "LATE", "ABSENT", "EXCUSED"]);
    expect(isAttendanceDecision("NOT_VERIFIED")).toBe(false);
    expect(isAttendanceDecision("ABSENT")).toBe(true);
  });

  it("counts only PRESENT and LATE as attended", () => {
    expect(["PRESENT", "LATE", "ABSENT", "EXCUSED", "NOT_VERIFIED"].map(isAttendedStatus)).toEqual([
      true, true, false, false, false,
    ]);
  });
});
