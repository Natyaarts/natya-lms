/**
 * The student's course page (/my-courses/<id>), opened from My Learning: the
 * course's teacher and mentor, its classes and its recordings.
 *
 * Every list comes from an endpoint the server already limits to the signed-in
 * student, so nothing here widens what a student can see:
 *   /api/courses/live-batches/                           their own batches
 *   /api/courses/live-classes/today|upcoming/?course=    their scheduled classes
 *   /api/courses/live-classes/history/?course=           their finished classes (recording_url)
 *   /api/courses/historical-recordings/?course=          recordings from the earlier platform
 */
import { mergeTodayAndUpcoming } from "@/lib/upcomingClasses";

// ---- the course

export interface CourseLike {
  course_type?: string | null;
  modules?: { lessons?: unknown[] | null; assessments?: unknown[] | null }[] | null;
}

export function isLiveCourse(course: CourseLike | null | undefined): boolean {
  return course?.course_type === "LIVE";
}

export function lessonCount(course: CourseLike | null | undefined): number {
  return (course?.modules || []).reduce((n, m) => n + (m?.lessons?.length || 0), 0);
}

/**
 * True when the course has lessons or tests to finish. A course with none (most
 * live courses) is reported by the server as "complete, 100%", which means
 * nothing, so progress and "Certificate Ready" are shown only when this is true.
 */
export function hasCourseWork(course: CourseLike | null | undefined): boolean {
  return (course?.modules || []).some((m) => (m?.lessons?.length || 0) + (m?.assessments?.length || 0) > 0);
}

// ---- batches: who teaches the student

export interface Batch {
  id: number;
  course: number;
  batch_type?: string | null;
  instructor_name?: string | null;
  instructor_username?: string | null;
  mentor_name?: string | null;
  mentor_username?: string | null;
  substitute_teacher_details?: { id: number; name?: string | null; username?: string | null }[] | null;
}

/** The student's batches of one course, oldest first. Takes a list or a paged reply. */
export function batchesForCourse(rows: unknown, courseId: number): Batch[] {
  const list: Batch[] = Array.isArray(rows) ? rows : ((rows as { results?: Batch[] } | null)?.results ?? []);
  return list.filter((b) => b && Number(b.course) === Number(courseId)).sort((a, b) => a.id - b.id);
}

export function batchTitle(b: Pick<Batch, "id" | "batch_type">): string {
  return `${b.batch_type === "ONE_TO_ONE" ? "1-on-1" : "Group"} batch #${b.id}`;
}

export function teacherOf(b: Batch | null | undefined): string {
  return (b?.instructor_name || b?.instructor_username || "").trim();
}

export function mentorOf(b: Batch | null | undefined): string {
  return (b?.mentor_name || b?.mentor_username || "").trim();
}

/** Teachers who stand in for the main teacher, without repeats. */
export function substitutesOf(b: Batch | null | undefined): string[] {
  const main = teacherOf(b);
  const names = (b?.substitute_teacher_details || []).map((s) => (s?.name || s?.username || "").trim());
  return [...new Set(names)].filter((n) => n && n !== main);
}

// ---- classes

export interface ClassRow {
  id: number;
  title?: string | null;
  scheduled_start: string;
  duration_minutes?: number | null;
  status?: string | null;
  instructor_name?: string | null;
  recording_url?: string | null;
}

/**
 * Classes still to come or live now, earliest first: today's list plus the
 * upcoming list, without cancelled or finished ones. A class that has not been
 * marked live yet stays on the list until its planned end time.
 */
export function comingClasses<T extends ClassRow>(today: T[], upcoming: T[], now: number = Date.now()): T[] {
  return mergeTodayAndUpcoming(today, upcoming).filter((c) => {
    if (c.status === "LIVE") return true;
    if (c.status !== "SCHEDULED") return false;
    const start = Date.parse(c.scheduled_start);
    if (!Number.isFinite(start)) return false;
    return start + (c.duration_minutes || 60) * 60_000 > now;
  });
}

// ---- recordings: finished classes and the earlier platform, in one list

export interface RecordingItem {
  key: string;
  source: "class" | "earlier";
  title: string;
  startIso: string | null;
  teacher: string;
  duration: string;
  /** A class recording: the link the server sent with the class. */
  url?: string;
  /** An earlier-platform recording: its video file, played through the playback endpoint. */
  fileId?: number;
}

export function fromClass(row: ClassRow): RecordingItem | null {
  if (!row?.recording_url) return null;
  return {
    key: `class-${row.id}`,
    source: "class",
    title: row.title || "Class recording",
    startIso: row.scheduled_start || null,
    teacher: (row.instructor_name || "").trim(),
    duration: row.duration_minutes ? `${row.duration_minutes} min` : "",
    url: row.recording_url,
  };
}

export interface EarlierRow {
  id: number;
  title?: string | null;
  teacher_name?: string | null;
  actual_start?: string | null;
  duration?: string | null;
  files?: { id: number; file_type: string }[] | null;
}

export function fromEarlier(row: EarlierRow): RecordingItem | null {
  const video = (row?.files || []).find((f) => f.file_type === "MP4");
  if (!video) return null;
  return {
    key: `earlier-${row.id}`,
    source: "earlier",
    title: row.title || "Class recording",
    startIso: row.actual_start || null,
    teacher: (row.teacher_name || "").trim(),
    duration: (row.duration || "").trim(),
    fileId: video.id,
  };
}

function time(iso: string | null | undefined): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : NaN;
}

/** Newest first; recordings without a date go last. */
export function sortNewestFirst(items: RecordingItem[]): RecordingItem[] {
  return [...items].sort((a, b) => {
    const ta = time(a.startIso);
    const tb = time(b.startIso);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    if (Number.isFinite(ta) !== Number.isFinite(tb)) return Number.isFinite(ta) ? -1 : 1;
    return a.key.localeCompare(b.key);
  });
}

/** "Wed, 9 Dec 2026 · 6:00 pm" in the browser's own time zone; "" when there is no date. */
export function formatWhen(iso: string | null | undefined): string {
  const t = time(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t);
  const day = d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const clock = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${day} · ${clock}`;
}
