// Attendance outcomes as shown to people. The backend decides the outcome
// (courses/services/attendance_outcome.py); this file only labels it.
//
// Keep in sync with mobile/src/utils/attendanceStatus.ts -- the mobile unit
// test imports both files and fails if they ever differ.
//
// Missing or unknown values are NOT_VERIFIED, never ABSENT: no evidence is
// not an absence.

export type AttendanceStatus = "PRESENT" | "LATE" | "ABSENT" | "EXCUSED" | "NOT_VERIFIED";
export type AttendanceTone = "success" | "warning" | "danger" | "info" | "neutral";

// Statuses a teacher or admin can choose by hand.
export const MANUAL_ATTENDANCE_STATUSES: readonly AttendanceStatus[] = ["PRESENT", "LATE", "ABSENT", "EXCUSED"];

const LABELS: Record<AttendanceStatus, string> = {
  PRESENT: "Present",
  LATE: "Late",
  ABSENT: "Absent",
  EXCUSED: "Excused",
  NOT_VERIFIED: "Not verified",
};

const TONES: Record<AttendanceStatus, AttendanceTone> = {
  PRESENT: "success",
  LATE: "warning",
  ABSENT: "danger",
  EXCUSED: "info",
  NOT_VERIFIED: "neutral",
};

export function normalizeAttendanceStatus(raw: unknown): AttendanceStatus {
  const value = typeof raw === "string" ? raw.trim().toUpperCase() : "";
  return value in LABELS ? (value as AttendanceStatus) : "NOT_VERIFIED";
}

export function attendanceStatusLabel(raw: unknown): string {
  return LABELS[normalizeAttendanceStatus(raw)];
}

export function attendanceStatusTone(raw: unknown): AttendanceTone {
  return TONES[normalizeAttendanceStatus(raw)];
}

// True only for a real decision (something that may be saved).
export function isAttendanceDecision(raw: unknown): boolean {
  return MANUAL_ATTENDANCE_STATUSES.includes(normalizeAttendanceStatus(raw));
}

// Attended (counts towards attendance) -- PRESENT and LATE only.
export function isAttendedStatus(raw: unknown): boolean {
  const s = normalizeAttendanceStatus(raw);
  return s === "PRESENT" || s === "LATE";
}
