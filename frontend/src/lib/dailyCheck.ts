// Admin "Daily Check": one India day of classes -- which still miss the
// teacher's attendance, the class report or the recording, and how every
// student came out. The server works it out (courses/services/daily_followup.py);
// this file fetches it and filters it for the cards.

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export type ClassState = "finished" | "live" | "upcoming" | "cancelled" | "not_held" | "excused";

export interface DailyStudent {
  id: number;
  name: string;
  phone: string;
  status: string;
  minutes: number;
  by_teacher: boolean;
  in_batch: boolean;
}

export interface DailyClass {
  id: number;
  title: string;
  course_id: number | null;
  course_title: string;
  batch_id: number | null;
  batch_label: string;
  teacher_id: number | null;
  teacher_name: string;
  teacher_phone: string;
  mentor_name: string;
  scheduled_start: string;
  duration_minutes: number;
  status: string;
  state: ClassState;
  attendance_added: boolean;
  attendance_by: string;
  attendance_at: string | null;
  report_added: boolean;
  report_by: string;
  report_at: string | null;
  has_recording: boolean;
  recording_status: string;
  not_held_reason: string;
  excuse_reason: string;
  students: DailyStudent[];
  counts: { students: number; present: number; late: number; absent: number; not_verified: number; excused: number };
}

export interface DailyTeacher {
  teacher_id: number | null;
  name: string;
  phone: string;
  classes: number;
  finished: number;
  attendance_missing: number;
  report_missing: number;
}

export interface DailyWeekDay {
  date: string;
  classes: number;
  finished: number;
  complete?: number;
  attendance_missing: number;
  report_missing: number;
}

export interface DailySummary {
  classes: number;
  finished: number;
  complete?: number;
  live: number;
  upcoming: number;
  cancelled: number;
  not_held: number;
  excused: number;
  attendance_missing: number;
  report_missing: number;
  recording_missing: number;
  students: number;
  students_present: number;
  students_absent: number;
  students_not_verified: number;
  students_excused: number;
}

export interface DailyCheck {
  date: string;
  today: string;
  timezone: string;
  generated_at: string;
  summary: DailySummary;
  classes: DailyClass[];
  teachers: DailyTeacher[];
  week: DailyWeekDay[];
}

export async function fetchDailyCheck(date: string): Promise<DailyCheck> {
  const res = await fetch(`${API}/api/courses/admin/daily-check/?date=${encodeURIComponent(date)}`, {
    credentials: "include",
  });
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.json())?.detail || "";
    } catch {}
    throw new Error(detail || `Could not load the daily check (error ${res.status}).`);
  }
  return res.json();
}

export type DailyCard = "all" | "attendance" | "report" | "recording" | "not_verified" | "absent" | "not_held";

export const STUDENT_CARDS: readonly DailyCard[] = ["not_verified", "absent"];

export function isStudentCard(card: DailyCard): boolean {
  return STUDENT_CARDS.includes(card);
}

export interface StudentRow extends DailyStudent {
  cls: DailyClass;
}

function matchesText(words: string[], ...fields: (string | null | undefined)[]): boolean {
  if (!words.length) return true;
  const hay = fields.filter(Boolean).join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}

function searchTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

// teacher: undefined = everyone, null = classes with no teacher, number = that teacher.
export function classesForCard(
  data: DailyCheck,
  card: DailyCard,
  teacher?: number | null,
  query = "",
): DailyClass[] {
  const words = searchTerms(query);
  return data.classes.filter((c) => {
    if (teacher !== undefined && c.teacher_id !== teacher) return false;
    const due = c.state === "finished";
    if (card === "attendance" && !(due && !c.attendance_added)) return false;
    if (card === "report" && !(due && !c.report_added)) return false;
    if (card === "recording" && !(due && !c.has_recording)) return false;
    if (card === "not_held" && !["cancelled", "not_held", "excused"].includes(c.state)) return false;
    return matchesText(
      words, c.title, c.course_title, c.batch_label, c.teacher_name, c.mentor_name,
      ...c.students.map((s) => `${s.name} ${s.phone}`),
    );
  });
}

export function studentsForCard(
  data: DailyCheck,
  card: DailyCard,
  teacher?: number | null,
  query = "",
): StudentRow[] {
  const wanted = card === "absent" ? "ABSENT" : "NOT_VERIFIED";
  const words = searchTerms(query);
  const rows: StudentRow[] = [];
  for (const c of data.classes) {
    if (teacher !== undefined && c.teacher_id !== teacher) continue;
    for (const s of c.students) {
      if (s.status !== wanted) continue;
      if (!matchesText(words, s.name, s.phone, c.title, c.course_title, c.batch_label, c.teacher_name)) continue;
      rows.push({ ...s, cls: c });
    }
  }
  return rows;
}

export function shiftDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

const TIME_FMT = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true,
});
const DATE_TIME_FMT = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true,
});

export function istTime(iso: string | null | undefined): string {
  return iso ? TIME_FMT.format(new Date(iso)).toLowerCase() : "";
}

export function istDateTime(iso: string | null | undefined): string {
  return iso ? DATE_TIME_FMT.format(new Date(iso)).replace(/\b(AM|PM)\b/g, (m) => m.toLowerCase()) : "";
}

export function classEnd(c: DailyClass): string {
  return new Date(new Date(c.scheduled_start).getTime() + (c.duration_minutes || 60) * 60000).toISOString();
}

export function dayLabel(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" })
    .format(new Date(Date.UTC(y, m - 1, d)));
}

const STATE_LABEL: Record<ClassState, string> = {
  finished: "Finished",
  live: "In progress",
  upcoming: "Upcoming",
  cancelled: "Cancelled",
  not_held: "Did not happen",
  excused: "Excused",
};

export function classStateLabel(state: ClassState): string {
  return STATE_LABEL[state] || state;
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: (string | number | null | undefined)[][]): string {
  return rows.map((r) => r.map(csvCell).join(",")).join("\n");
}

export function classCsv(date: string, classes: DailyClass[]): string {
  return toCsv([
    ["Date", "Time (IST)", "Class", "Course", "Batch", "Teacher", "Teacher phone", "Mentor", "State",
      "Students", "Present", "Late", "Absent", "Not verified", "Attendance", "Report", "Recording"],
    ...classes.map((c) => [
      date, istTime(c.scheduled_start), c.title, c.course_title, c.batch_label, c.teacher_name, c.teacher_phone,
      c.mentor_name, classStateLabel(c.state), c.counts.students, c.counts.present, c.counts.late, c.counts.absent,
      c.counts.not_verified,
      c.state !== "finished" ? "" : c.attendance_added ? `Added by ${c.attendance_by || "teacher"}` : "Not added",
      c.state !== "finished" ? "" : c.report_added ? `Added by ${c.report_by || "teacher"}` : "Not added",
      c.state !== "finished" ? "" : c.has_recording ? "Yes" : "No",
    ]),
  ]);
}

export function studentCsv(date: string, rows: StudentRow[]): string {
  return toCsv([
    ["Date", "Time (IST)", "Student", "Phone", "Status", "Minutes", "Class", "Course", "Batch", "Teacher", "Teacher phone"],
    ...rows.map((r) => [
      date, istTime(r.cls.scheduled_start), r.name, r.phone, r.status === "ABSENT" ? "Absent" : "Not verified",
      r.minutes, r.cls.title, r.cls.course_title, r.cls.batch_label, r.cls.teacher_name, r.cls.teacher_phone,
    ]),
  ]);
}

// "+919961237152" -> "+91 99612 37152"; other numbers are left as they are.
export function formatPhone(raw: string | null | undefined): string {
  const p = (raw || "").replace(/\s+/g, "");
  const m = /^\+91(\d{5})(\d{5})$/.exec(p);
  return m ? `+91 ${m[1]} ${m[2]}` : (raw || "").trim();
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
