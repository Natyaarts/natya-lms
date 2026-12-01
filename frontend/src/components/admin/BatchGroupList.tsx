"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, BookOpen, ChevronRight, ExternalLink, Loader2 } from "lucide-react";
import { substituteNames } from "@/lib/batchSubstitutes";
import {
  classWhen,
  fetchAllPages,
  groupUpcoming,
  instructorLabel,
  mentorLabel,
  splitClasses,
  summarizeUpcoming,
  timeRange,
  type BatchGroup,
  type BatchRow,
  type ClassRow,
  type UpcomingInfo,
} from "@/lib/batchGroups";

// Past classes shown before "Show all" in a batch's details.
const PAST_PREVIEW = 10;

// A student row from GET /api/courses/live-batches/<id>/students/ (LiveBatchStudentSerializer).
export interface BatchStudentRow {
  id: number;
  student: number;
  student_username?: string | null;
  student_name?: string | null;
  student_email?: string | null;
  student_phone?: string | null;
  created_at?: string | null;
}

interface Props<B extends BatchRow, C extends ClassRow> {
  // The current page of courses (batches already filtered by the page's search/filters).
  groups: BatchGroup<B>[];
  // The page's cookie-authenticated fetch (path relative to the API).
  fetcher: (path: string) => Promise<Response>;
  // Changes whenever the page reloads its batch list (after any batch/class action);
  // class counts and open batch details are reloaded then.
  refreshToken: unknown;
  // How many batches each course has before search/filters.
  totalBatchesByCourse?: Map<number, number>;
  // Opens the existing batch window for one batch.
  onOpenBatch: (b: B) => void;
  renderBatchActions: (b: B) => ReactNode;
  renderClassStatus: (c: C) => ReactNode;
  renderClassActions: (c: C) => ReactNode;
}

type Load<T> = { token: unknown; rows: T[] | null; error: boolean };

// Per-batch API lists, each request scoped to ONE batch.
const BATCH_PATHS = {
  classes: (id: number) => `/api/courses/live-classes/?batch=${id}&page_size=100`,
  students: (id: number) => `/api/courses/live-batches/${id}/students/?page_size=100`,
} as const;

const typeLabel = (t: string) => (t === "ONE_TO_ONE" ? "1-on-1" : "Group");
const typeBadge = (t: string) =>
  t === "ONE_TO_ONE"
    ? "bg-purple-500/20 text-purple-300 border border-purple-500/30"
    : "bg-blue-500/20 text-blue-300 border border-blue-500/30";

const fmtDate = (iso?: string | null) => {
  if (!iso) return "—";
  const d = new Date(iso);
  return isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
};

const batchCountLabel = (n: number) => (n === 1 ? "1 Batch" : `${n} Separate Batches`);

// Loads a per-batch list for every expanded batch (once per refreshToken), each from its own request.
function useBatchLists<T>(
  kind: keyof typeof BATCH_PATHS,
  expandedKey: string,
  refreshToken: unknown,
  fetcherRef: { current: (path: string) => Promise<Response> },
) {
  const [data, setData] = useState<Record<number, Load<T>>>({});
  const inFlight = useRef(new Map<number, unknown>());

  useEffect(() => {
    const ids = expandedKey ? expandedKey.split(",").map(Number) : [];
    for (const id of ids) {
      if (data[id]?.token === refreshToken || inFlight.current.get(id) === refreshToken) continue;
      inFlight.current.set(id, refreshToken);
      const token = refreshToken;
      fetchAllPages<T>(fetcherRef.current, BATCH_PATHS[kind](id))
        .then((rows) => setData((prev) => ({ ...prev, [id]: { token, rows, error: false } })))
        .catch(() => setData((prev) => ({ ...prev, [id]: { token, rows: prev[id]?.rows ?? null, error: true } })))
        .finally(() => {
          if (inFlight.current.get(id) === token) inFlight.current.delete(id);
        });
    }
  }, [kind, expandedKey, refreshToken, data, fetcherRef]);

  const retry = (id: number) =>
    setData((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });

  return { data, retry };
}

export default function BatchGroupList<B extends BatchRow, C extends ClassRow>({
  groups,
  fetcher,
  refreshToken,
  totalBatchesByCourse,
  onOpenBatch,
  renderBatchActions,
  renderClassStatus,
  renderClassActions,
}: Props<B, C>) {
  // The page re-creates its fetch function on every render; effects use the latest one.
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  // ---- Scheduled (upcoming) classes per batch, from the existing upcoming-classes list ----
  const [summaryRetry, setSummaryRetry] = useState(0);
  const [summary, setSummary] = useState<{ token: unknown; retry: number; map: Map<number, UpcomingInfo> | null; error: boolean }>({
    token: undefined,
    retry: -1,
    map: null,
    error: false,
  });
  const summaryLoading = summary.token !== refreshToken || summary.retry !== summaryRetry;

  useEffect(() => {
    let cancelled = false;
    fetchAllPages<ClassRow>(fetcherRef.current, "/api/courses/live-classes/upcoming/?page_size=100")
      .then((rows) => {
        if (!cancelled) setSummary({ token: refreshToken, retry: summaryRetry, map: summarizeUpcoming(rows), error: false });
      })
      .catch(() => {
        if (!cancelled) setSummary((prev) => ({ token: refreshToken, retry: summaryRetry, map: prev.map, error: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [refreshToken, summaryRetry]);

  const upcomingMap = summary.map || new Map<number, UpcomingInfo>();
  const showCounts = !!summary.map;

  // ---- Expanded batches: each one's own students and classes ----
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set());
  const [showAllPast, setShowAllPast] = useState<Set<number>>(() => new Set());
  const expandedKey = Array.from(expanded).sort((a, b) => a - b).join(",");
  const classLists = useBatchLists<C>("classes", expandedKey, refreshToken, fetcherRef);
  const studentLists = useBatchLists<BatchStudentRow>("students", expandedKey, refreshToken, fetcherRef);

  const toggle = (id: number) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div>
      {summary.error && !summaryLoading && (
        <div className="flex items-center justify-between gap-3 px-4 py-2 bg-red-500/10 border-b border-red-500/20 text-xs text-red-300">
          <span>Couldn&apos;t load scheduled class counts.</span>
          <button
            type="button"
            onClick={() => setSummaryRetry((n) => n + 1)}
            className="font-semibold underline"
            aria-label="Retry loading scheduled class counts"
          >
            Retry
          </button>
        </div>
      )}

      <div className="divide-y divide-white/[0.08]">
        {groups.map((g) => {
          const up = groupUpcoming(g, upcomingMap);
          const totalBatches = Math.max(totalBatchesByCourse?.get(g.courseId) ?? g.batches.length, g.batches.length);
          const hiddenBatches = totalBatches - g.batches.length;
          const titleId = `course-${g.courseId}-title`;
          return (
            <section key={g.key} aria-labelledby={titleId} data-testid={`batch-group-${g.courseId}`} className="px-4 py-5">
              {/* Course heading: a heading, not a batch */}
              <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 mb-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-xl bg-[#facc15]/10 border border-[#facc15]/20 text-[#facc15] flex items-center justify-center shrink-0" aria-hidden="true">
                    <BookOpen className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-[10px] uppercase tracking-[0.16em] text-zinc-500 font-semibold">Course</p>
                    <h3 id={titleId} className="text-base font-bold text-white break-words leading-tight">
                      {g.title}
                    </h3>
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-white/[0.06] text-zinc-200 border border-white/10">
                    {batchCountLabel(totalBatches)}
                  </span>
                  {hiddenBatches > 0 && (
                    <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-sky-500/10 text-sky-300 border border-sky-500/30">
                      {g.batches.length} shown · {hiddenBatches} hidden by filters
                    </span>
                  )}
                  {up.emptyBatchesWithClasses.length > 0 && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                      <AlertTriangle className="w-3 h-3" />
                      {up.emptyBatchesWithClasses.length === 1
                        ? "1 batch has scheduled classes but no students"
                        : `${up.emptyBatchesWithClasses.length} batches have scheduled classes but no students`}
                    </span>
                  )}
                </div>
              </header>

              {/* Every batch: its own independent row */}
              <ul className="space-y-2.5" aria-label={`Batches of ${g.title}`}>
                {g.batches.map((b) => {
                  const info = upcomingMap.get(b.id);
                  const empty = !!info && info.count > 0 && !(Number(b.student_count) > 0);
                  const isOpen = expanded.has(b.id);
                  const detailsId = `batch-${b.id}-details`;
                  const next = info?.next ? classWhen(info.next) : null;
                  return (
                    <li
                      key={b.id}
                      data-testid={`batch-row-${b.id}`}
                      className={`rounded-xl border ${
                        empty ? "border-amber-500/40 bg-amber-500/[0.04]" : "border-white/10 bg-white/[0.02]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 pt-3">
                        <button
                          type="button"
                          onClick={() => toggle(b.id)}
                          aria-expanded={isOpen}
                          aria-controls={detailsId}
                          title="Show this batch's students and classes"
                          className="group inline-flex items-center gap-1.5 rounded-lg -ml-1 px-1 py-0.5 hover:bg-white/5"
                        >
                          <ChevronRight
                            aria-hidden="true"
                            className={`w-4 h-4 text-zinc-400 transition-transform ${isOpen ? "rotate-90" : ""}`}
                          />
                          <span className="font-bold text-sm text-white group-hover:text-[#facc15]">Batch #{b.id}</span>
                        </button>
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${typeBadge(b.batch_type || "")}`}>
                          {typeLabel(b.batch_type || "")}
                        </span>
                        <div className="ml-auto [&>div]:justify-end">{renderBatchActions(b)}</div>
                      </div>

                      <dl className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)_minmax(0,1.1fr)_minmax(0,1.9fr)_minmax(0,0.7fr)] gap-x-4 gap-y-2.5 px-3.5 py-3 text-xs">
                        <Fact label="Students">
                          <span className="font-semibold text-white">{Number(b.student_count) || 0}</span>
                          <span className="text-zinc-500">{b.max_participants ? ` / ${b.max_participants} max` : " enrolled"}</span>
                        </Fact>
                        <Fact label="Instructor">
                          <span className="text-zinc-200 break-words">{instructorLabel(b) || "Unassigned"}</span>
                          {substituteNames(b.substitute_teacher_details) && (
                            <span className="block text-[11px] text-zinc-400 break-words mt-0.5">
                              Substitutes: {substituteNames(b.substitute_teacher_details)}
                            </span>
                          )}
                        </Fact>
                        <Fact label="Mentor">
                          {mentorLabel(b) ? (
                            <span className="text-[#facc15] font-medium break-words">{mentorLabel(b)}</span>
                          ) : (
                            <span className="text-zinc-500 italic">None assigned</span>
                          )}
                        </Fact>
                        <Fact label="Next class (IST)" wide>
                          {!showCounts ? (
                            summaryLoading ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" aria-label="Loading" />
                            ) : (
                              <span className="text-zinc-500">—</span>
                            )
                          ) : next && info?.next ? (
                            <span className="text-zinc-200">
                              {info.next.status === "LIVE" && <span className="text-red-400 font-bold">Live now · </span>}
                              <span className="font-medium">{next.date}</span>
                              <span className="text-zinc-400"> · {timeRange(next)}</span>
                            </span>
                          ) : (
                            <span className="text-zinc-500">No upcoming class</span>
                          )}
                        </Fact>
                        <Fact label="Scheduled">
                          {showCounts ? (
                            <span className="font-semibold text-white">{info?.count ?? 0}</span>
                          ) : (
                            <span className="text-zinc-500">…</span>
                          )}
                        </Fact>
                      </dl>

                      {empty && (
                        <p className="flex items-center gap-1.5 px-3.5 pb-3 -mt-1 text-[11px] text-amber-300 font-medium">
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          No students in this batch, so no student can see or join its {info!.count} scheduled{" "}
                          {info!.count === 1 ? "class" : "classes"}.
                        </p>
                      )}

                      {isOpen && (
                        <BatchDetails
                          id={detailsId}
                          batch={b}
                          students={studentLists.data[b.id]}
                          classes={classLists.data[b.id]}
                          refreshToken={refreshToken}
                          showAllPast={showAllPast.has(b.id)}
                          onShowAllPast={() => setShowAllPast((prev) => new Set(prev).add(b.id))}
                          onRetryStudents={() => studentLists.retry(b.id)}
                          onRetryClasses={() => classLists.retry(b.id)}
                          onOpenBatch={() => onOpenBatch(b)}
                          renderClassStatus={renderClassStatus}
                          renderClassActions={renderClassActions}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

function Fact({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-2 sm:col-span-1" : ""}`}>
      <dt className="text-[10px] uppercase tracking-wider text-zinc-500 mb-0.5">{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

// The selected batch's own students and classes (both loaded for this batch id only).
function BatchDetails<B extends BatchRow, C extends ClassRow>({
  id,
  batch,
  students,
  classes,
  refreshToken,
  showAllPast,
  onShowAllPast,
  onRetryStudents,
  onRetryClasses,
  onOpenBatch,
  renderClassStatus,
  renderClassActions,
}: {
  id: string;
  batch: B;
  students: Load<BatchStudentRow> | undefined;
  classes: Load<C> | undefined;
  refreshToken: unknown;
  showAllPast: boolean;
  onShowAllPast: () => void;
  onRetryStudents: () => void;
  onRetryClasses: () => void;
  onOpenBatch: () => void;
  renderClassStatus: (c: C) => ReactNode;
  renderClassActions: (c: C) => ReactNode;
}) {
  const classRows = classes?.rows ?? null;
  const { upcoming, past } = splitClasses(classRows || []);
  const pastShown = showAllPast ? past : past.slice(0, PAST_PREVIEW);
  const studentRows = students?.rows ?? null;

  return (
    <div id={id} className="border-t border-white/[0.06] px-3.5 py-4 space-y-4" data-testid={`batch-details-${batch.id}`}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-[11px] text-zinc-400">
          Details of <span className="text-white font-semibold">Batch #{batch.id}</span> only
        </p>
        <button
          type="button"
          onClick={onOpenBatch}
          className="inline-flex items-center gap-1 text-[11px] font-semibold text-zinc-300 hover:text-white"
        >
          <ExternalLink className="w-3.5 h-3.5" /> Open batch window
        </button>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.7fr)]">
        {/* This batch's students */}
        <section aria-label={`Students of batch #${batch.id}`}>
          <h4 className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold mb-2">
            Students{studentRows ? ` (${studentRows.length})` : ""}
          </h4>
          {!studentRows && students?.token !== refreshToken ? (
            <p className="py-6 text-center text-zinc-500 text-xs flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading students…
            </p>
          ) : students?.error && !studentRows ? (
            <p className="py-4 text-center text-red-400 text-xs">
              Couldn&apos;t load the students.{" "}
              <button type="button" onClick={onRetryStudents} className="underline font-semibold" aria-label="Retry loading students">
                Retry
              </button>
            </p>
          ) : studentRows && studentRows.length === 0 ? (
            <p className="py-4 text-center text-zinc-500 text-xs">No students in this batch yet.</p>
          ) : (
            <ul className="border border-white/[0.06] rounded-xl divide-y divide-white/[0.05] max-h-80 overflow-y-auto text-xs">
              {(studentRows || []).map((s) => (
                <li key={s.id} className="px-3 py-2 flex items-center justify-between gap-3" data-testid={`batch-student-${s.student}`}>
                  <span className="min-w-0">
                    <span className="block text-white font-medium truncate">{s.student_name || s.student_username || `Student #${s.student}`}</span>
                    <span className="block text-zinc-500 text-[11px] truncate">
                      {s.student_phone || s.student_email || (s.student_username ? `@${s.student_username}` : "")}
                    </span>
                  </span>
                  <span className="text-[10px] text-zinc-500 shrink-0">Added {fmtDate(s.created_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* This batch's classes */}
        <section aria-label={`Classes of batch #${batch.id}`}>
          <div className="flex items-center justify-between gap-2 mb-2">
            <h4 className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">Classes</h4>
            <span className="text-[10px] text-zinc-500">Times in IST</span>
          </div>
          {!classRows && classes?.token !== refreshToken ? (
            <p className="py-6 text-center text-zinc-500 text-xs flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading classes…
            </p>
          ) : classes?.error && !classRows ? (
            <p className="py-4 text-center text-red-400 text-xs">
              Couldn&apos;t load the classes.{" "}
              <button type="button" onClick={onRetryClasses} className="underline font-semibold" aria-label="Retry loading classes">
                Retry
              </button>
            </p>
          ) : classRows && classRows.length === 0 ? (
            <p className="py-4 text-center text-zinc-500 text-xs">No classes have been scheduled for this batch yet.</p>
          ) : (
            <div className="space-y-4">
              <ClassTable title={`Upcoming (${upcoming.length})`} rows={upcoming} renderClassStatus={renderClassStatus} renderClassActions={renderClassActions} />
              <ClassTable title={`Past & cancelled (${past.length})`} rows={pastShown} renderClassStatus={renderClassStatus} renderClassActions={renderClassActions} />
              {!showAllPast && past.length > PAST_PREVIEW && (
                <button type="button" onClick={onShowAllPast} className="text-[11px] font-semibold text-[#facc15] hover:text-yellow-400">
                  Show all {past.length} past classes
                </button>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function ClassTable<C extends ClassRow>({
  title,
  rows,
  renderClassStatus,
  renderClassActions,
}: {
  title: string;
  rows: C[];
  renderClassStatus: (c: C) => ReactNode;
  renderClassActions: (c: C) => ReactNode;
}) {
  if (rows.length === 0) return null;
  return (
    <div>
      <p className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold mb-1.5">{title}</p>
      <div className="border border-white/[0.06] rounded-xl divide-y divide-white/[0.05] text-xs">
        {rows.map((c) => {
          const w = classWhen(c);
          return (
            <div key={c.id} data-testid={`class-row-${c.id}`} className="px-3 py-2.5 space-y-2">
              <div className="grid grid-cols-2 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] gap-x-3 gap-y-1 md:items-center">
                <span className="text-white font-medium">{w.date}</span>
                <span className="text-zinc-300">{timeRange(w)}</span>
                <span className="col-span-2 md:col-span-1 text-zinc-200 truncate" title={c.title || ""}>
                  {c.title || "Live class"}
                </span>
                <span className="text-zinc-400 truncate">{c.instructor_name || "—"}</span>
                <div>{renderClassStatus(c)}</div>
              </div>
              <div className="[&>*]:justify-start md:[&>*]:justify-end">{renderClassActions(c)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
