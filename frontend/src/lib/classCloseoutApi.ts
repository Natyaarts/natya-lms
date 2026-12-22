import { getCsrfToken } from "@/lib/adminChatApi";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export type AttendanceStatus = "PRESENT" | "LATE" | "ABSENT" | "EXCUSED";
export type Engagement = "EXCELLENT" | "GOOD" | "AVERAGE" | "NEEDS_IMPROVEMENT";

export interface CloseoutSummary {
  id: number;
  title: string;
  course_title: string;
  batch_name: string;
  scheduled_start: string;
  ends_at: string;
  deadline: string;
  overdue: boolean;
  has_report: boolean;
  closed_at: string | null;
  not_held: boolean;
  excused: boolean;
  teacher_id?: number | null;
  teacher_name?: string;
  not_held_reason?: string;
  attendance_changes?: number;
  makeup_start?: string | null;
}

export interface RosterRow {
  student: number;
  name: string;
  status: AttendanceStatus | null;
  minutes: number;
  from_zoom: boolean;
  notes: string;
}

export interface ReportFields {
  topics_covered: string;
  student_engagement: Engagement | "";
  engagement_notes: string;
  homework_instructions: string;
  areas_of_improvement: string;
}

export interface CloseoutDetail extends CloseoutSummary {
  students: RosterRow[];
  report: ReportFields | null;
  required: boolean;
  can_close_now: boolean;
  not_held_reason: string;
  was_late: boolean;
  batch_id: number | null;
  duration_minutes: number;
  meeting_provider: string;
  meeting_url: string;
  description: string;
}

async function request<T>(path: string, init: RequestInit = {}, fallback = "Something went wrong"): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.method && init.method !== "GET" ? { "X-CSRFToken": getCsrfToken() } : {}),
      ...init.headers,
    },
  }).catch(() => null);
  if (!res) throw new Error("No connection. Please check your internet and try again.");
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error((typeof body?.detail === "string" && body.detail) || `${fallback} (HTTP ${res.status})`);
  }
  return res.json();
}

export const fetchMyPendingCloseouts = () =>
  request<{ results: CloseoutSummary[]; overdue_count: number }>("/api/courses/class-closeouts/pending/", {}, "Could not load your classes");

export const fetchCloseout = (classId: number) =>
  request<CloseoutDetail>(`/api/courses/class-closeouts/${classId}/`, {}, "Could not load the class");

export const submitCloseout = (
  classId: number,
  attendance: { student: number; status: AttendanceStatus; notes?: string }[],
  report: ReportFields,
) =>
  request<{ closed_at: string; was_late: boolean }>(
    `/api/courses/class-closeouts/${classId}/`,
    { method: "POST", body: JSON.stringify({ attendance, report }) },
    "Could not save",
  );

export const markNotHeld = (classId: number, reason: string, makeupClassId?: number) =>
  request<{ closed_at: string }>(
    `/api/courses/class-closeouts/${classId}/not-held/`,
    { method: "POST", body: JSON.stringify({ reason, ...(makeupClassId ? { makeup_class: makeupClassId } : {}) }) },
    "Could not save",
  );

/** The first readable message in a DRF error body ({detail}, {error} or field errors). */
function firstMessage(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const b = body as Record<string, unknown>;
  for (const key of ["detail", "error", "non_field_errors", ...Object.keys(b)]) {
    const v = b[key];
    if (typeof v === "string" && v) return v;
    if (Array.isArray(v) && typeof v[0] === "string") return v[0];
  }
  return "";
}

/**
 * Schedule a make-up class for the same batch through the normal scheduling
 * path (clash checks, Zoom link and student notifications all apply).
 */
export async function createMakeupClass(original: CloseoutDetail, start: Date): Promise<{ id: number }> {
  const res = await fetch(`${API}/api/courses/live-classes/`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", "X-CSRFToken": getCsrfToken() },
    body: JSON.stringify({
      title: `Make-up: ${original.title}`.slice(0, 255),
      description: original.description || "",
      batch: original.batch_id,
      scheduled_start: start.toISOString(),
      duration_minutes: original.duration_minutes,
      meeting_provider: original.meeting_provider,
      meeting_url: original.meeting_url || "",
      host_url: "",
    }),
  }).catch(() => null);
  if (!res) throw new Error("No connection. Please check your internet and try again.");
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(firstMessage(body) || `Could not schedule the make-up class (HTTP ${res.status})`);
  return body;
}

export type AdminCloseoutView = "open" | "overdue" | "not_held" | "late";

export const fetchAdminCloseouts = (show: AdminCloseoutView) =>
  request<{ results: CloseoutSummary[]; count: number; required_from: string | null }>(
    `/api/courses/admin/class-closeouts/?show=${show}`, {}, "Could not load classes",
  );

export const adminCloseoutAction = (classId: number, action: "excuse" | "reopen", reason = "") =>
  request<{ ok: boolean }>(
    `/api/courses/admin/class-closeouts/${classId}/${action}/`,
    { method: "POST", body: JSON.stringify({ reason }) },
    "Could not save",
  );

export function formatClassTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}
