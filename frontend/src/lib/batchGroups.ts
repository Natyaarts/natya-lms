// Admin Live Classes -> Batches tab: one row per course, built from the existing
// batch list (GET /api/courses/live-batches/) and class lists (GET /api/courses/live-classes/...).
// Display only: batches are grouped for viewing, never merged or changed.

export const IST_ZONE = "Asia/Kolkata";

// A batch as the batch list API returns it (LiveBatchSerializer).
export interface BatchRow {
  id: number;
  course: number;
  course_title?: string | null;
  instructor?: number | null;
  instructor_name?: string | null;
  instructor_username?: string | null;
  substitute_teacher_details?: { id: number; name?: string | null; username?: string | null }[] | null;
  mentor_name?: string | null;
  mentor_username?: string | null;
  batch_type?: string | null;
  max_participants?: number | null;
  student_count?: number | null;
  created_at?: string | null;
}

// A live class as the class list APIs return it (LiveClassSerializer).
export interface ClassRow {
  id: number;
  batch?: number | null;
  title?: string | null;
  scheduled_start: string;
  duration_minutes?: number | null;
  status?: string | null;
  instructor_name?: string | null;
}

export interface BatchGroup<B extends BatchRow = BatchRow> {
  key: string;
  courseId: number;
  title: string;
  batches: B[]; // oldest batch first
  instructors: string[];
  mentors: string[];
  batchTypes: string[];
  studentTotal: number;
}

export const instructorLabel = (b: BatchRow) => (b.instructor_name || b.instructor_username || "").trim();
export const mentorLabel = (b: BatchRow) => (b.mentor_name || b.mentor_username || "").trim();

const unique = (values: string[]) => Array.from(new Set(values.filter(Boolean)));

// Groups batches by course, keeping the order in which each course first appears
// (the batch list is newest first, so the course with the newest batch comes first).
export function groupBatchesByCourse<B extends BatchRow>(batches: B[]): BatchGroup<B>[] {
  const groups = new Map<number, B[]>();
  for (const b of batches) {
    if (!b) continue;
    const list = groups.get(b.course);
    if (list) list.push(b);
    else groups.set(b.course, [b]);
  }
  return Array.from(groups.entries()).map(([courseId, list]) => {
    const sorted = [...list].sort((a, b) => a.id - b.id);
    return {
      key: `course-${courseId}`,
      courseId,
      title: (sorted.find((b) => b.course_title)?.course_title || `Course #${courseId}`).trim(),
      batches: sorted,
      instructors: unique(sorted.map(instructorLabel)),
      mentors: unique(sorted.map(mentorLabel)),
      batchTypes: unique(sorted.map((b) => b.batch_type || "")),
      studentTotal: sorted.reduce((sum, b) => sum + (Number(b.student_count) || 0), 0),
    };
  });
}

export interface UpcomingInfo {
  count: number;
  next: ClassRow | null;
}

// Per batch: how many upcoming (scheduled or live) classes it has, and the soonest one.
// `classes` is the upcoming-classes list (already only SCHEDULED-in-future or LIVE).
export function summarizeUpcoming(classes: ClassRow[]): Map<number, UpcomingInfo> {
  const byBatch = new Map<number, UpcomingInfo>();
  for (const c of classes) {
    if (c?.batch == null) continue;
    const info = byBatch.get(c.batch) || { count: 0, next: null };
    info.count += 1;
    if (!info.next || startMs(c) < startMs(info.next)) info.next = c;
    byBatch.set(c.batch, info);
  }
  return byBatch;
}

/** One row per batch from /api/courses/live-classes/upcoming-by-batch/. */
export interface BatchUpcomingRow {
  batch: number;
  upcoming_count: number;
  next: ClassRow | null;
}

export function upcomingFromBatchSummary(rows: BatchUpcomingRow[]): Map<number, UpcomingInfo> {
  const byBatch = new Map<number, UpcomingInfo>();
  for (const r of rows) {
    if (r?.batch == null) continue;
    byBatch.set(r.batch, { count: Number(r.upcoming_count) || 0, next: r.next ?? null });
  }
  return byBatch;
}

/**
 * Each batch's next class and number of upcoming classes, in one request.
 * If the API doesn't have that endpoint yet (the website can go live a few
 * minutes before the API), falls back to paging through every upcoming class.
 */
export async function loadUpcomingByBatch(
  fetcher: (path: string) => Promise<Response>,
): Promise<Map<number, UpcomingInfo>> {
  const res = await fetcher("/api/courses/live-classes/upcoming-by-batch/");
  if (res.ok) {
    const data = await res.json();
    if (Array.isArray(data)) return upcomingFromBatchSummary(data as BatchUpcomingRow[]);
  } else if (res.status !== 404) {
    throw new Error(`HTTP ${res.status}`);
  }
  return summarizeUpcoming(await fetchAllPages<ClassRow>(fetcher, "/api/courses/live-classes/upcoming/?page_size=100"));
}

export interface GroupUpcoming<B extends BatchRow = BatchRow> {
  count: number;
  next: ClassRow | null;
  // Batches that have scheduled classes but no students: no student can see those classes.
  emptyBatchesWithClasses: B[];
}

export function groupUpcoming<B extends BatchRow>(group: BatchGroup<B>, upcoming: Map<number, UpcomingInfo>): GroupUpcoming<B> {
  let count = 0;
  let next: ClassRow | null = null;
  const emptyBatchesWithClasses: B[] = [];
  for (const b of group.batches) {
    const info = upcoming.get(b.id);
    if (!info) continue;
    count += info.count;
    if (info.next && (!next || startMs(info.next) < startMs(next))) next = info.next;
    if (info.count > 0 && !(Number(b.student_count) > 0)) emptyBatchesWithClasses.push(b);
  }
  return { count, next, emptyBatchesWithClasses };
}

const startMs = (c: ClassRow) => new Date(c.scheduled_start).getTime();

// en-US parts give "Sep" (en-GB gives "Sept"); the order is assembled below.
const dateParts = new Intl.DateTimeFormat("en-US", { timeZone: IST_ZONE, weekday: "short", day: "numeric", month: "short", year: "numeric" });
// "Wed, 2 Dec 2026" -- assembled from parts so it reads the same in every browser.
const dateFmt = {
  format(d: Date) {
    const p = Object.fromEntries(dateParts.formatToParts(d).map((x) => [x.type, x.value]));
    return `${p.weekday}, ${p.day} ${p.month} ${p.year}`;
  },
};
const timeFmt = new Intl.DateTimeFormat("en-US", { timeZone: IST_ZONE, hour: "numeric", minute: "2-digit", hour12: true });
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: IST_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

export interface ClassWhen {
  date: string; // "Tue, 2 Dec 2026"
  start: string; // "6:00 PM"
  end: string; // "7:00 PM", or "" without a duration
  endsNextDay: boolean;
}

// A class's date, start and end time in IST (end = start + duration).
export function classWhen(c: Pick<ClassRow, "scheduled_start" | "duration_minutes">): ClassWhen {
  const start = new Date(c.scheduled_start);
  if (isNaN(start.getTime())) return { date: "—", start: "—", end: "", endsNextDay: false };
  const minutes = Number(c.duration_minutes) || 0;
  const end = minutes > 0 ? new Date(start.getTime() + minutes * 60_000) : null;
  return {
    date: dateFmt.format(start),
    start: timeFmt.format(start),
    end: end ? timeFmt.format(end) : "",
    endsNextDay: !!end && dayKeyFmt.format(end) !== dayKeyFmt.format(start),
  };
}

export function timeRange(w: ClassWhen): string {
  if (!w.end) return w.start;
  return `${w.start} – ${w.end}${w.endsNextDay ? " (+1 day)" : ""}`;
}

// Upcoming (scheduled in the future, or live now) soonest first; everything else newest first.
export function splitClasses<C extends ClassRow>(classes: C[], now: number = Date.now()): { upcoming: C[]; past: C[] } {
  const upcoming: C[] = [];
  const past: C[] = [];
  for (const c of classes) {
    const isUpcoming = c.status === "LIVE" || (c.status === "SCHEDULED" && startMs(c) >= now);
    (isUpcoming ? upcoming : past).push(c);
  }
  upcoming.sort((a, b) => startMs(a) - startMs(b) || a.id - b.id);
  past.sort((a, b) => startMs(b) - startMs(a) || b.id - a.id);
  return { upcoming, past };
}

// Loads every page of a DRF list (or a plain array) by page number, so nothing past the
// first page is missed. Page URLs are built from `path` (never the server's absolute `next`).
export async function fetchAllPages<T>(
  fetcher: (path: string) => Promise<Response>,
  path: string,
  maxPages = 50,
): Promise<T[]> {
  const out: T[] = [];
  const sep = path.includes("?") ? "&" : "?";
  for (let page = 1; page <= maxPages; page++) {
    const res = await fetcher(`${path}${sep}page=${page}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (Array.isArray(data)) {
      out.push(...data);
      break;
    }
    out.push(...((data?.results as T[]) || []));
    if (!data?.next) break;
  }
  return out;
}
