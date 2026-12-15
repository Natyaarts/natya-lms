// Admin "Live class history": the filters, their server query and the
// choices offered for course / batch / teacher / mentor.
// GET /api/courses/live-classes/history/ applies them on the server
// (backend courses/services/class_history_filters.py), so every completed
// class can be found, not only the latest page.

import { compareText } from "@/lib/textSearch";

export type DatePreset = "all" | "today" | "yesterday" | "last7" | "last30" | "this_month" | "last_month" | "custom";
export type RecordingFilter = "all" | "with" | "without";
export type ReportFilter = "all" | "shared" | "in_review" | "missing";
export type AttendanceFilter = "all" | "attended" | "none" | "to_identify";
export type ClassTypeFilter = "all" | "series" | "single";
export type HistorySort = "newest" | "oldest";

export type AdminHistoryFilters = {
  q: string;
  datePreset: DatePreset;
  dateFrom: string; // YYYY-MM-DD, used when datePreset === "custom"
  dateTo: string;
  course: string; // id; "" = all
  batch: string;
  teacher: string;
  mentor: string;
  provider: string; // "" | ZOOM | GOOGLE_MEET | TEAMS | OTHER | UPLOADED
  recording: RecordingFilter;
  report: ReportFilter;
  attendance: AttendanceFilter;
  classType: ClassTypeFilter;
  batchType: string; // "" | GROUP | ONE_TO_ONE
  sort: HistorySort;
};

export const EMPTY_ADMIN_HISTORY_FILTERS: AdminHistoryFilters = {
  q: "",
  datePreset: "all",
  dateFrom: "",
  dateTo: "",
  course: "",
  batch: "",
  teacher: "",
  mentor: "",
  provider: "",
  recording: "all",
  report: "all",
  attendance: "all",
  classType: "all",
  batchType: "",
  sort: "newest",
};

type Choice<T extends string> = { value: T; label: string };

export const DATE_PRESET_OPTIONS: Choice<DatePreset>[] = [
  { value: "all", label: "All dates" },
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "last7", label: "Last 7 days" },
  { value: "last30", label: "Last 30 days" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "custom", label: "Custom range…" },
];
export const PROVIDER_OPTIONS: Choice<string>[] = [
  { value: "", label: "All providers" },
  { value: "ZOOM", label: "Zoom" },
  { value: "GOOGLE_MEET", label: "Google Meet" },
  { value: "TEAMS", label: "Microsoft Teams" },
  { value: "OTHER", label: "Other link" },
  { value: "UPLOADED", label: "Uploaded video" },
];
export const RECORDING_OPTIONS: Choice<RecordingFilter>[] = [
  { value: "all", label: "Any recording" },
  { value: "with", label: "Has recording" },
  { value: "without", label: "No recording" },
];
export const REPORT_OPTIONS: Choice<ReportFilter>[] = [
  { value: "all", label: "Any report" },
  { value: "shared", label: "Shared with students" },
  { value: "in_review", label: "In review" },
  { value: "missing", label: "No report" },
];
export const ATTENDANCE_OPTIONS: Choice<AttendanceFilter>[] = [
  { value: "all", label: "Any attendance" },
  { value: "attended", label: "Someone attended" },
  { value: "none", label: "Nobody attended" },
  { value: "to_identify", label: "Zoom joiners to identify" },
];
export const CLASS_TYPE_OPTIONS: Choice<ClassTypeFilter>[] = [
  { value: "all", label: "Series and one-off" },
  { value: "series", label: "Series classes" },
  { value: "single", label: "One-off classes" },
];
export const BATCH_TYPE_OPTIONS: Choice<string>[] = [
  { value: "", label: "Any batch type" },
  { value: "GROUP", label: "Group" },
  { value: "ONE_TO_ONE", label: "One-to-One" },
];
export const SORT_OPTIONS: Choice<HistorySort>[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
];

function isoDate(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

// Inclusive local-date range for the selected preset ("" = open end).
export function dateRangeFor(f: AdminHistoryFilters, now: Date = new Date()): { from: string; to: string } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  switch (f.datePreset) {
    case "today":
      return { from: isoDate(new Date(y, m, d)), to: isoDate(new Date(y, m, d)) };
    case "yesterday":
      return { from: isoDate(new Date(y, m, d - 1)), to: isoDate(new Date(y, m, d - 1)) };
    case "last7":
      return { from: isoDate(new Date(y, m, d - 6)), to: isoDate(new Date(y, m, d)) };
    case "last30":
      return { from: isoDate(new Date(y, m, d - 29)), to: isoDate(new Date(y, m, d)) };
    case "this_month":
      return { from: isoDate(new Date(y, m, 1)), to: isoDate(new Date(y, m + 1, 0)) };
    case "last_month":
      return { from: isoDate(new Date(y, m - 1, 1)), to: isoDate(new Date(y, m, 0)) };
    case "custom": {
      const [a, b] = [f.dateFrom, f.dateTo];
      // A reversed custom range is read the right way round instead of finding nothing.
      return a && b && a > b ? { from: b, to: a } : { from: a, to: b };
    }
    default:
      return { from: "", to: "" };
  }
}

export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata";
  } catch {
    return "Asia/Kolkata";
  }
}

// Query string for one page of the filtered history.
export function adminHistoryQuery(
  f: AdminHistoryFilters,
  page: number,
  pageSize: number,
  now: Date = new Date(),
  timeZone: string = browserTimeZone(),
): string {
  const p = new URLSearchParams({ page: String(Math.max(1, page)), page_size: String(pageSize) });
  const { from, to } = dateRangeFor(f, now);
  if (from) p.set("date_from", from);
  if (to) p.set("date_to", to);
  if (from || to) p.set("tz", timeZone);
  if (f.course) p.set("course", f.course);
  if (f.batch) p.set("batch", f.batch);
  if (f.teacher) p.set("teacher", f.teacher);
  if (f.mentor) p.set("mentor", f.mentor);
  if (f.provider) p.set("provider", f.provider);
  if (f.recording === "with") p.set("has_recording", "true");
  else if (f.recording === "without") p.set("has_recording", "false");
  if (f.report !== "all") p.set("report", f.report);
  if (f.attendance !== "all") p.set("attendance", f.attendance);
  if (f.classType !== "all") p.set("class_type", f.classType);
  if (f.batchType) p.set("batch_type", f.batchType);
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.sort === "oldest") p.set("sort", "oldest");
  return p.toString();
}

// How many filters narrow the list (search and date included; the sort order is not a filter).
export function activeFilterCount(f: AdminHistoryFilters): number {
  return [
    f.q.trim() !== "",
    f.datePreset !== "all" && (f.datePreset !== "custom" || !!(f.dateFrom || f.dateTo)),
    f.course !== "",
    f.batch !== "",
    f.teacher !== "",
    f.mentor !== "",
    f.provider !== "",
    f.recording !== "all",
    f.report !== "all",
    f.attendance !== "all",
    f.classType !== "all",
    f.batchType !== "",
  ].filter(Boolean).length;
}

// "1 Nov 2026 – 30 Nov 2026" (or "" when no date filter), for the result summary.
export function describeDateRange(f: AdminHistoryFilters, now: Date = new Date()): string {
  const { from, to } = dateRangeFor(f, now);
  const fmt = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
  };
  if (from && to) return from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`;
  if (from) return `From ${fmt(from)}`;
  if (to) return `Until ${fmt(to)}`;
  return "";
}

// ---- Choices for the course / batch / teacher / mentor pickers ----

export type PickerOption = { value: string; label: string; hint?: string };

export type HistoryBatch = {
  id: number;
  course: number;
  course_title?: string | null;
  instructor?: number | null;
  instructor_name?: string | null;
  mentor?: number | null;
  mentor_name?: string | null;
  batch_type?: string | null;
  substitute_teachers?: number[] | null;
};

const batchTypeLabel = (t?: string | null) => (t === "ONE_TO_ONE" ? "One-to-One" : "Group");

export function batchLabel(b: HistoryBatch): string {
  return `${batchTypeLabel(b.batch_type)} Batch #${b.id}`;
}

function uniqueSorted(entries: Iterable<[number, string]>): PickerOption[] {
  const byId = new Map<number, string>();
  for (const [id, name] of entries) if (id && !byId.has(id)) byId.set(id, name);
  return Array.from(byId, ([id, label]) => ({ value: String(id), label }))
    .sort((a, b) => compareText(a.label, b.label));
}

// Courses, teachers and mentors that have live batches; the batch list follows
// the chosen course / teacher / mentor / batch type, so it only offers batches
// that can still match.
export function historyPickerOptions(batches: HistoryBatch[], f: AdminHistoryFilters) {
  const list = (Array.isArray(batches) ? batches : []).filter((b) => b && typeof b.id === "number");
  const courses = uniqueSorted(list.map((b) => [b.course, b.course_title || `Course #${b.course}`]));
  const teachers = uniqueSorted(
    list.filter((b) => b.instructor).map((b) => [b.instructor as number, b.instructor_name || `Teacher #${b.instructor}`]),
  );
  const mentors = uniqueSorted(
    list.filter((b) => b.mentor).map((b) => [b.mentor as number, b.mentor_name || `Mentor #${b.mentor}`]),
  );
  const teacherId = Number(f.teacher) || 0;
  const batchOptions = list
    .filter((b) => !f.course || String(b.course) === f.course)
    .filter((b) => !teacherId || b.instructor === teacherId || (b.substitute_teachers || []).includes(teacherId))
    .filter((b) => !f.mentor || String(b.mentor) === f.mentor)
    .filter((b) => !f.batchType || b.batch_type === f.batchType)
    .sort((a, b) => compareText(a.course_title || "", b.course_title || "") || b.id - a.id)
    .map((b) => ({
      value: String(b.id),
      label: batchLabel(b),
      hint: [b.course_title, b.instructor_name].filter(Boolean).join(" · "),
    }));
  return { courses, teachers, mentors, batches: batchOptions };
}
