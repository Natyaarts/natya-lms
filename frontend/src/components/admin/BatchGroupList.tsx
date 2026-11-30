"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown, Loader2 } from "lucide-react";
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

// Past classes shown before "Show all" in an expanded course.
const PAST_PREVIEW = 10;

interface Props<B extends BatchRow, C extends ClassRow> {
  // The current page of course groups (already filtered by the page's search/filters).
  groups: BatchGroup<B>[];
  // The page's cookie-authenticated fetch (path relative to the API).
  fetcher: (path: string) => Promise<Response>;
  // Changes whenever the page reloads its batch list (after any batch/class action);
  // class counts and open class lists are reloaded then.
  refreshToken: unknown;
  // How many batches each course has before search/filters, so a row can say when
  // some of its batches are hidden by them.
  totalBatchesByCourse?: Map<number, number>;
  onOpenBatch: (b: B) => void;
  renderBatchActions: (b: B) => ReactNode;
  renderClassStatus: (c: C) => ReactNode;
  renderClassActions: (c: C) => ReactNode;
}

type ClassLoad<C> = { token: unknown; rows: C[] | null; error: boolean };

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

const names = (list: string[], empty: string) =>
  list.length === 0 ? empty : list.length <= 2 ? list.join(", ") : `${list.slice(0, 2).join(", ")} +${list.length - 2}`;

const loadKeyOf = (g: BatchGroup) => `${g.key}:${g.batches.map((b) => b.id).join(",")}`;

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

  // ---- Expanded courses and their class lists ----
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [showAllPast, setShowAllPast] = useState<Set<string>>(() => new Set());
  const [classData, setClassData] = useState<Record<string, ClassLoad<C>>>({});
  const inFlight = useRef(new Map<string, unknown>());

  useEffect(() => {
    for (const g of groups) {
      if (!expanded.has(g.key)) continue;
      const key = loadKeyOf(g);
      if (classData[key]?.token === refreshToken || inFlight.current.get(key) === refreshToken) continue;
      inFlight.current.set(key, refreshToken);
      const token = refreshToken;
      Promise.all(
        g.batches.map((b) =>
          fetchAllPages<C>(fetcherRef.current, `/api/courses/live-classes/?batch=${b.id}&page_size=100`),
        ),
      )
        .then((lists) => {
          setClassData((prev) => ({ ...prev, [key]: { token, rows: lists.flat(), error: false } }));
        })
        .catch(() => {
          setClassData((prev) => ({ ...prev, [key]: { token, rows: prev[key]?.rows ?? null, error: true } }));
        })
        .finally(() => {
          if (inFlight.current.get(key) === token) inFlight.current.delete(key);
        });
    }
  }, [groups, expanded, refreshToken, classData]);

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const retryClasses = (key: string) =>
    setClassData((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });

  const countCell = (n: number) =>
    showCounts ? (
      <span className="font-semibold text-white">{n}</span>
    ) : summaryLoading ? (
      <Loader2 className="w-3.5 h-3.5 animate-spin text-zinc-500" aria-label="Loading" />
    ) : (
      <span className="text-zinc-500">—</span>
    );

  return (
    <div>
      {summary.error && !summaryLoading && (
        <div className="flex items-center justify-between gap-3 px-4 py-2 bg-red-500/10 border-b border-red-500/20 text-xs text-red-300">
          <span>Couldn&apos;t load scheduled class counts.</span>
          <button type="button" onClick={() => setSummaryRetry((n) => n + 1)} className="font-semibold underline" aria-label="Retry loading scheduled class counts">
            Retry
          </button>
        </div>
      )}

      {/* Column headings (wide screens) */}
      <div className="hidden xl:grid xl:grid-cols-[minmax(0,2fr)_90px_minmax(0,1.2fr)_minmax(0,1fr)_80px_90px_minmax(0,1.5fr)_130px] gap-4 px-4 py-3 bg-[#141419] border-b border-white/[0.08] text-zinc-400 uppercase tracking-wider text-[11px] font-semibold">
        <span>Course</span>
        <span>Type</span>
        <span>Instructor</span>
        <span>Mentor</span>
        <span title="Sum of each batch's enrolments: a student in two batches is counted twice">Batch enrolments</span>
        <span>Scheduled</span>
        <span>Next class (IST)</span>
        <span className="text-right">Classes</span>
      </div>

      <ul className="divide-y divide-white/[0.06]">
        {groups.map((g) => {
          const isOpen = expanded.has(g.key);
          const up = groupUpcoming(g, upcomingMap);
          const next = up.next ? classWhen(up.next) : null;
          const panelId = `batch-group-${g.courseId}`;
          const totalBatches = Math.max(totalBatchesByCourse?.get(g.courseId) ?? g.batches.length, g.batches.length);
          const hiddenBatches = totalBatches - g.batches.length;
          return (
            <li key={g.key} className="p-4 text-xs" data-testid={panelId}>
              <div className="grid grid-cols-2 gap-x-4 gap-y-3 xl:grid-cols-[minmax(0,2fr)_90px_minmax(0,1.2fr)_minmax(0,1fr)_80px_90px_minmax(0,1.5fr)_130px] xl:gap-4 xl:items-center">
                <div className="col-span-2 xl:col-span-1 min-w-0">
                  <p className="font-bold text-sm text-white break-words">{g.title}</p>
                  <div className="flex items-center gap-1.5 flex-wrap mt-1">
                    <span
                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                        hiddenBatches > 0 ? "bg-sky-500/10 text-sky-300 border-sky-500/30" : "bg-white/5 text-zinc-400 border-white/10"
                      }`}
                    >
                      {hiddenBatches > 0
                        ? `${g.batches.length} of ${totalBatches} batches shown (filtered)`
                        : `${g.batches.length} ${g.batches.length === 1 ? "batch" : "batches"}`}
                    </span>
                    {up.emptyBatchesWithClasses.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">
                        <AlertTriangle className="w-3 h-3" />
                        {up.emptyBatchesWithClasses.length === 1
                          ? "1 batch has scheduled classes but no students"
                          : `${up.emptyBatchesWithClasses.length} batches have scheduled classes but no students`}
                      </span>
                    )}
                  </div>
                </div>

                <Cell label="Type">
                  <span className="flex gap-1 flex-wrap">
                    {g.batchTypes.map((t) => (
                      <span key={t} className={`px-2 py-0.5 rounded text-[10px] font-bold ${typeBadge(t)}`}>
                        {typeLabel(t)}
                      </span>
                    ))}
                  </span>
                </Cell>
                <Cell label="Instructor">
                  <span className="text-zinc-300 break-words" title={g.instructors.join(", ")}>
                    {names(g.instructors, "Unassigned")}
                  </span>
                </Cell>
                <Cell label="Mentor">
                  {g.mentors.length ? (
                    <span className="text-[#facc15] font-medium break-words" title={g.mentors.join(", ")}>
                      {names(g.mentors, "")}
                    </span>
                  ) : (
                    <span className="text-zinc-500 italic">None assigned</span>
                  )}
                </Cell>
                <Cell label="Batch enrolments">
                  <span
                    className="font-semibold text-white"
                    title="Sum of each batch's enrolments: a student in two batches is counted twice"
                  >
                    {g.studentTotal}
                  </span>
                </Cell>
                <Cell label="Scheduled classes">{countCell(up.count)}</Cell>
                <Cell label="Next class (IST)" wide>
                  {!showCounts ? (
                    countCell(0)
                  ) : next && up.next ? (
                    <span>
                      <span className="block text-zinc-200 font-medium">
                        {up.next.status === "LIVE" ? <span className="text-red-400 font-bold">Live now · </span> : null}
                        {next.date}
                      </span>
                      <span className="block text-zinc-500 text-[11px]">{timeRange(next)} IST</span>
                    </span>
                  ) : (
                    <span className="text-zinc-500">No upcoming class</span>
                  )}
                </Cell>
                <div className="col-span-2 xl:col-span-1 flex xl:justify-end">
                  <button
                    type="button"
                    onClick={() => toggle(g.key)}
                    aria-expanded={isOpen}
                    aria-controls={`${panelId}-panel`}
                    className="w-full xl:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 border border-white/10 text-white text-[11px] font-bold transition-colors"
                  >
                    {isOpen ? "Hide classes" : "View classes"}
                    <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                  </button>
                </div>
              </div>

              {isOpen && (
                <div id={`${panelId}-panel`} className="mt-4 rounded-xl border border-white/10 bg-black/30 p-4 space-y-5">
                  {/* Batches in this course */}
                  <section>
                    <h4 className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold mb-2">
                      Batches ({g.batches.length})
                    </h4>
                    {hiddenBatches > 0 && (
                      <p className="mb-2 text-[11px] text-sky-300">
                        {hiddenBatches} more {hiddenBatches === 1 ? "batch" : "batches"} of this course {hiddenBatches === 1 ? "is" : "are"} hidden by
                        the current search or filters; the counts and classes here cover only the batches shown.
                      </p>
                    )}
                    <div className="space-y-2">
                      {g.batches.map((b) => {
                        const info = upcomingMap.get(b.id);
                        const empty = !!info && info.count > 0 && !(Number(b.student_count) > 0);
                        return (
                          <div
                            key={b.id}
                            data-testid={`batch-row-${b.id}`}
                            className={`rounded-lg border px-3 py-2.5 flex flex-col lg:flex-row lg:items-center gap-2 lg:gap-4 ${
                              empty ? "border-amber-500/40 bg-amber-500/5" : "border-white/[0.06] bg-white/[0.02]"
                            }`}
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => onOpenBatch(b)}
                                  className="font-bold text-white hover:text-[#facc15] hover:underline underline-offset-2"
                                  title="View batch details and enrolled students"
                                >
                                  Batch #{b.id}
                                </button>
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${typeBadge(b.batch_type || "")}`}>
                                  {typeLabel(b.batch_type || "")}
                                </span>
                                <span className="text-zinc-400">
                                  <span className="font-semibold text-white">{Number(b.student_count) || 0}</span>
                                  {b.max_participants ? ` / ${b.max_participants} max` : " students"}
                                </span>
                                <span className="text-zinc-500">·</span>
                                <span className="text-zinc-400">
                                  Scheduled: <span className="font-semibold text-white">{showCounts ? info?.count ?? 0 : "…"}</span>
                                </span>
                              </div>
                              {showCounts && info?.next && (
                                <p className="text-[11px] text-zinc-400">
                                  Next class:{" "}
                                  <span className="text-zinc-200 font-medium">
                                    {classWhen(info.next).date} · {timeRange(classWhen(info.next))} IST
                                  </span>
                                </p>
                              )}
                              <p className="text-[11px] text-zinc-500 break-words">
                                Instructor: <span className="text-zinc-300">{instructorLabel(b) || "Unassigned"}</span>
                                {" · "}Mentor: <span className="text-zinc-300">{mentorLabel(b) || "None"}</span>
                                {" · "}Created {fmtDate(b.created_at)}
                              </p>
                              {empty && (
                                <p className="flex items-center gap-1.5 text-[11px] text-amber-300 font-medium">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  No students in this batch, so no student can see or join its {info!.count} scheduled{" "}
                                  {info!.count === 1 ? "class" : "classes"}.
                                </p>
                              )}
                            </div>
                            <div className="shrink-0 [&>div]:justify-start lg:[&>div]:justify-end">{renderBatchActions(b)}</div>
                          </div>
                        );
                      })}
                    </div>
                  </section>

                  {/* Classes of this course's batches */}
                  <ClassesSection
                    data={classData[loadKeyOf(g)]}
                    loading={classData[loadKeyOf(g)]?.token !== refreshToken}
                    showAllPast={showAllPast.has(g.key)}
                    onShowAllPast={() => setShowAllPast((prev) => new Set(prev).add(g.key))}
                    onRetry={() => retryClasses(loadKeyOf(g))}
                    renderClassStatus={renderClassStatus}
                    renderClassActions={renderClassActions}
                  />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Cell({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return (
    <div className={`min-w-0 ${wide ? "col-span-2 xl:col-span-1" : ""}`}>
      <p className="xl:hidden text-[10px] uppercase tracking-wider text-zinc-500 mb-0.5">{label}</p>
      {children}
    </div>
  );
}

function ClassesSection<C extends ClassRow>({
  data,
  loading,
  showAllPast,
  onShowAllPast,
  onRetry,
  renderClassStatus,
  renderClassActions,
}: {
  data: ClassLoad<C> | undefined;
  loading: boolean;
  showAllPast: boolean;
  onShowAllPast: () => void;
  onRetry: () => void;
  renderClassStatus: (c: C) => ReactNode;
  renderClassActions: (c: C) => ReactNode;
}) {
  const rows = data?.rows ?? null;
  const { upcoming, past } = splitClasses(rows || []);
  const pastShown = showAllPast ? past : past.slice(0, PAST_PREVIEW);

  return (
    <section>
      <div className="flex items-center justify-between gap-2 mb-2">
        <h4 className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">Classes</h4>
        <span className="text-[10px] text-zinc-500">
          {loading && rows ? "Refreshing… · " : ""}Times in IST
        </span>
      </div>

      {!rows && loading ? (
        <div className="py-8 text-center text-zinc-500 flex items-center justify-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading classes…
        </div>
      ) : data?.error && !rows ? (
        <div className="py-6 text-center text-red-400">
          Couldn&apos;t load the classes.{" "}
          <button type="button" onClick={onRetry} className="underline font-semibold" aria-label="Retry loading classes">
            Retry
          </button>
        </div>
      ) : rows && rows.length === 0 ? (
        <p className="py-6 text-center text-zinc-500">No classes have been scheduled for these batches yet.</p>
      ) : (
        <div className="space-y-4">
          {data?.error && (
            <p className="text-red-400 text-[11px]">
              Couldn&apos;t refresh the classes.{" "}
              <button type="button" onClick={onRetry} className="underline font-semibold" aria-label="Retry loading classes">
                Retry
              </button>
            </p>
          )}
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
      <div className="border border-white/[0.06] rounded-xl divide-y divide-white/[0.05]">
        <div className="hidden md:grid md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,1.6fr)_minmax(0,1.1fr)_70px_minmax(0,1.2fr)] gap-3 px-3.5 py-2 text-[10px] uppercase tracking-wider text-zinc-500">
          <span>Date</span>
          <span>Start – end</span>
          <span>Class</span>
          <span>Instructor</span>
          <span>Batch</span>
          <span>Status</span>
        </div>
        {rows.map((c) => {
          const w = classWhen(c);
          return (
            <div key={c.id} data-testid={`class-row-${c.id}`} className="px-3.5 py-2.5 space-y-2">
              <div className="grid grid-cols-2 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.1fr)_minmax(0,1.6fr)_minmax(0,1.1fr)_70px_minmax(0,1.2fr)] gap-x-3 gap-y-1 md:items-center">
                <span className="text-white font-medium">{w.date}</span>
                <span className="text-zinc-300">{timeRange(w)}</span>
                <span className="col-span-2 md:col-span-1 text-zinc-200 truncate" title={c.title || ""}>
                  {c.title || "Live class"}
                </span>
                <span className="text-zinc-400 truncate">{c.instructor_name || "—"}</span>
                <span className="text-zinc-500">#{c.batch ?? "—"}</span>
                <div className="col-span-2 md:col-span-1">{renderClassStatus(c)}</div>
              </div>
              <div className="[&>*]:justify-start md:[&>*]:justify-end">{renderClassActions(c)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
