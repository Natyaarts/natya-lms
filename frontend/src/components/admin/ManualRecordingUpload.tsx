"use client";

// "Upload recording": for classes whose Zoom recording is missing. Pick the
// batch and date, attach the video to that day's class (or add it as a
// recording of its own), and the batch's students can watch it.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Film, Loader2, Search, Upload, X } from "lucide-react";
import { fetchAllPages, type BatchRow } from "@/lib/batchGroups";
import TimeInput12h, { formatTime12h } from "@/components/live-classes/TimeInput12h";
import {
  VIDEO_ACCEPT,
  type DayClass,
  type Fetcher,
  classesOnDay,
  formatBytes,
  localDate,
  localStartIso,
  uploadRecording,
  videoProblem,
} from "@/lib/manualRecordings";

/** A class the upload is for, when opened from a class row. */
export interface RecordingClassTarget {
  id: number;
  title: string;
  scheduled_start: string;
  batch?: number | null;
  batch_name?: string | null;
  course_title?: string | null;
}

const NEW = "new";
const inputCls =
  "w-full px-3 py-2 bg-zinc-950 border border-white/10 rounded-xl text-white text-sm focus:outline-none focus:border-[#facc15]";
const labelCls = "block text-[10px] font-semibold text-zinc-400 mb-1.5 uppercase tracking-wide";

// Batches change rarely; keep them for the session so reopening is instant.
let batchCache: { at: number; rows: BatchRow[] } | null = null;

const batchLabel = (b: BatchRow) =>
  `${(b.batch_type || "GROUP") === "ONE_TO_ONE" ? "One-to-One" : "Group"} Batch #${b.id}`;
const teacherOf = (b: BatchRow) => b.instructor_name || b.instructor_username || "No teacher";
const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
const dateOf = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

export default function ManualRecordingUpload({
  fetcher,
  target,
  onClose,
  onUploaded,
}: {
  fetcher: Fetcher;
  /** Opened from a class row: the video goes to this class. */
  target?: RecordingClassTarget | null;
  onClose: () => void;
  onUploaded: (message: string) => void;
}) {
  const titleId = useId();
  const [batches, setBatches] = useState<BatchRow[] | null>(batchCache?.rows ?? null);
  const [batchError, setBatchError] = useState("");
  const [query, setQuery] = useState("");
  const [batch, setBatch] = useState<BatchRow | null>(null);
  const [date, setDate] = useState(() => (target ? localDate(target.scheduled_start) : localDate()));
  const [dayClasses, setDayClasses] = useState<{ key: string; rows: DayClass[] | null; error: string }>({ key: "", rows: null, error: "" });
  const [choice, setChoice] = useState<string>("");
  const [title, setTitle] = useState("");
  const [time, setTime] = useState("");
  const [duration, setDuration] = useState(60);
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<"form" | "uploading" | "done">("form");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);
  const today = useMemo(() => localDate(), []);
  // The page passes a new fetch function on every render; keep the latest
  // without re-running the loads below (which would reset the class choice).
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  }, [fetcher]);

  // Batches for the picker (not needed when opened from a class).
  useEffect(() => {
    if (target) return;
    if (batchCache && Date.now() - batchCache.at < 10 * 60_000) return;
    let cancelled = false;
    fetchAllPages<BatchRow>((p) => fetcherRef.current(p), "/api/courses/live-batches/?page_size=200").then(
      (rows) => {
        batchCache = { at: Date.now(), rows };
        if (!cancelled) setBatches(rows);
      },
      () => !cancelled && setBatchError("Could not load batches. Please close this and try again."),
    );
    return () => {
      cancelled = true;
    };
  }, [target]);

  // The batch's classes on the chosen day.
  const dayKey = batch && date ? `${batch.id}|${date}` : "";
  useEffect(() => {
    if (!dayKey || !batch) return;
    let cancelled = false;
    classesOnDay(fetcherRef.current, batch.id, date).then((r) => {
      if (cancelled) return;
      if (r.ok) {
        setDayClasses({ key: dayKey, rows: r.value, error: "" });
        const firstWithout = r.value.find((c) => !c.has_recording);
        setChoice(firstWithout ? String(firstWithout.id) : r.value.length ? String(r.value[0].id) : NEW);
      } else {
        setDayClasses({ key: dayKey, rows: [], error: r.error });
        setChoice(NEW);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [dayKey, batch, date]);

  const matches = useMemo(() => {
    const list = batches || [];
    const q = query.trim().toLowerCase();
    const hit = q
      ? list.filter((b) =>
          [b.course_title, teacherOf(b), b.mentor_name, `#${b.id}`, String(b.id)].some((v) => (v || "").toLowerCase().includes(q)),
        )
      : list;
    return hit.slice(0, 40);
  }, [batches, query]);

  const loadingDay = !!dayKey && dayClasses.key !== dayKey;
  const rows = dayClasses.key === dayKey ? dayClasses.rows || [] : [];
  const chosen = rows.find((c) => String(c.id) === choice) || null;
  const isNew = !target && choice === NEW;
  const fileProblem = file ? videoProblem(file) : null;
  const ready =
    !!file && !fileProblem && phase === "form" &&
    (target ? true : !!batch && !!date && date <= today && !loadingDay && (isNew || !!chosen));

  const close = () => {
    if (phase === "uploading") {
      if (!confirm("The video is still uploading. Stop the upload?")) return;
      abort.current?.abort();
    }
    onClose();
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phase !== "uploading") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, onClose]);

  const submit = async () => {
    if (!file || !ready) return;
    setError("");
    setProgress(0);
    setPhase("uploading");
    abort.current = new AbortController();
    const result = await uploadRecording(
      fetcherRef.current,
      file,
      target ? { liveClass: target.id } : { batch: batch!.id },
      target
        ? {}
        : isNew
          ? { scheduledStart: localStartIso(date, time), durationMinutes: duration, title: title.trim() }
          : { liveClass: chosen!.id },
      setProgress,
      abort.current.signal,
    );
    if (!result.ok) {
      setPhase("form");
      setError(result.error);
      return;
    }
    setPhase("done");
    const who = target ? target.batch_name || "this class" : batch ? `${batch.course_title || "the course"} · ${batchLabel(batch)}` : "the batch";
    onUploaded(`Recording uploaded for ${who}. Its students can watch it now.`);
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-4" onClick={() => phase !== "uploading" && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-zinc-900 border border-white/10 rounded-2xl overflow-hidden max-h-[92vh] flex flex-col"
      >
        <div className="px-5 pt-4 pb-3 border-b border-white/5 flex items-start gap-3">
          <span className="w-9 h-9 rounded-xl bg-[#facc15]/10 text-[#facc15] flex items-center justify-center shrink-0">
            <Film className="w-4.5 h-4.5" />
          </span>
          <div className="flex-1 min-w-0">
            <h2 id={titleId} className="text-base font-bold text-white">Upload class recording</h2>
            <p className="text-xs text-zinc-400 mt-0.5">For a class whose Zoom recording is missing. The batch&apos;s students will be able to watch it.</p>
          </div>
          <button type="button" onClick={close} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5">
            <X className="w-4 h-4" />
          </button>
        </div>

        {phase === "done" ? (
          <div className="p-8 text-center">
            <CheckCircle2 className="w-12 h-12 text-emerald-400 mx-auto mb-3" />
            <p className="text-white font-semibold">Recording uploaded</p>
            <p className="text-sm text-zinc-400 mt-1">Students of this batch can watch it now in their class history and course page.</p>
            <button type="button" onClick={onClose} className="mt-6 px-5 py-2 rounded-xl bg-[#facc15] hover:bg-yellow-400 text-black text-sm font-bold">
              Done
            </button>
          </div>
        ) : (
          <>
            <div className="p-5 space-y-5 overflow-y-auto">
              {target ? (
                <div className="p-3.5 rounded-xl bg-white/[0.03] border border-white/10">
                  <p className={labelCls}>Class</p>
                  <p className="text-sm font-semibold text-white">{target.title}</p>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    {[target.course_title, target.batch_name].filter(Boolean).join(" · ")}
                    {" · "}
                    {dateOf(target.scheduled_start)}, {timeOf(target.scheduled_start)}
                  </p>
                </div>
              ) : (
                <>
                  {/* 1. Batch */}
                  <div>
                    <p className={labelCls}>1. Batch</p>
                    {batch ? (
                      <div className="flex items-center gap-3 p-3 rounded-xl bg-[#facc15]/[0.06] border border-[#facc15]/30">
                        <div className="flex-1 min-w-0">
                          <p className="text-sm font-semibold text-white truncate">{batch.course_title || "Course"}</p>
                          <p className="text-xs text-zinc-400">
                            {batchLabel(batch)} · {teacherOf(batch)} · {batch.student_count ?? 0} students
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={phase === "uploading"}
                          onClick={() => setBatch(null)}
                          className="text-xs font-semibold text-[#facc15] hover:underline disabled:opacity-40"
                        >
                          Change
                        </button>
                      </div>
                    ) : (
                      <div className="rounded-xl border border-white/10 bg-zinc-950 overflow-hidden">
                        <div className="relative border-b border-white/5">
                          <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="Search course, teacher or batch number"
                            aria-label="Search batches"
                            autoFocus
                            className="w-full pl-9 pr-3 py-2.5 bg-transparent text-sm text-white placeholder:text-zinc-500 focus:outline-none"
                          />
                        </div>
                        <ul className="max-h-56 overflow-y-auto divide-y divide-white/5" aria-label="Batches">
                          {batchError && <li className="p-3 text-xs text-red-300">{batchError}</li>}
                          {!batches && !batchError && (
                            <li className="p-3 text-xs text-zinc-400 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading batches...</li>
                          )}
                          {batches && matches.length === 0 && <li className="p-3 text-xs text-zinc-500">No batch matches &quot;{query}&quot;.</li>}
                          {matches.map((b) => (
                            <li key={b.id}>
                              <button
                                type="button"
                                onClick={() => setBatch(b)}
                                aria-label={`Choose ${b.course_title || "course"} ${batchLabel(b)}`}
                                className="w-full text-left px-3 py-2.5 hover:bg-white/5 flex items-center gap-3"
                              >
                                <span className="flex-1 min-w-0">
                                  <span className="block text-sm text-white truncate">{b.course_title || "Course"}</span>
                                  <span className="block text-[11px] text-zinc-500">{batchLabel(b)} · {teacherOf(b)}</span>
                                </span>
                                <span className="text-[11px] text-zinc-500 shrink-0">{b.student_count ?? 0} students</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>

                  {/* 2. Date */}
                  <div>
                    <label className={labelCls} htmlFor={`${titleId}-date`}>2. Date of the class</label>
                    <input
                      id={`${titleId}-date`}
                      type="date"
                      value={date}
                      max={today}
                      onChange={(e) => setDate(e.target.value)}
                      disabled={phase === "uploading"}
                      className={`${inputCls} sm:max-w-[220px]`}
                    />
                    {date > today && <p className="text-xs text-amber-300 mt-1.5">The date can&apos;t be in the future.</p>}
                  </div>

                  {/* 3. Which class */}
                  {batch && date && date <= today && (
                    <div>
                      <p className={labelCls}>3. Which class is this video?</p>
                      {loadingDay ? (
                        <p className="text-xs text-zinc-400 flex items-center gap-2"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Looking for this batch&apos;s classes on that day...</p>
                      ) : (
                        <div role="radiogroup" aria-label="Class for this video" className="space-y-2">
                          {dayClasses.error && <p className="text-xs text-red-300">{dayClasses.error}</p>}
                          {rows.map((c) => (
                            <label
                              key={c.id}
                              className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer ${choice === String(c.id) ? "border-[#facc15]/50 bg-[#facc15]/[0.06]" : "border-white/10 hover:border-white/20"}`}
                            >
                              <input type="radio" name={`${titleId}-class`} checked={choice === String(c.id)} onChange={() => setChoice(String(c.id))} className="mt-1 accent-[#facc15]" />
                              <span className="flex-1 min-w-0">
                                <span className="block text-sm text-white font-medium">{c.title}</span>
                                <span className="block text-xs text-zinc-400">{timeOf(c.scheduled_start)} · {c.duration_minutes} min · {c.status.toLowerCase()}</span>
                                {c.has_recording && (
                                  <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-amber-300">
                                    <AlertTriangle className="w-3 h-3" /> Already has a recording. This video will replace it.
                                  </span>
                                )}
                              </span>
                            </label>
                          ))}
                          <label className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer ${choice === NEW ? "border-[#facc15]/50 bg-[#facc15]/[0.06]" : "border-white/10 hover:border-white/20"}`}>
                            <input type="radio" name={`${titleId}-class`} checked={choice === NEW} onChange={() => setChoice(NEW)} className="mt-1 accent-[#facc15]" />
                            <span className="flex-1 min-w-0">
                              <span className="block text-sm text-white font-medium">
                                {rows.length ? "None of these: add it as a separate recording" : "No class on this day: add it as a recording"}
                              </span>
                              <span className="block text-xs text-zinc-400">Shown to the batch&apos;s students under this date.</span>
                            </span>
                          </label>
                          {isNew && (
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pl-1 pt-1">
                              <div className="sm:col-span-3">
                                <label className={labelCls} htmlFor={`${titleId}-title`}>Title (optional)</label>
                                <input
                                  id={`${titleId}-title`}
                                  value={title}
                                  maxLength={255}
                                  onChange={(e) => setTitle(e.target.value)}
                                  placeholder={`${batch.course_title || "Course"} - class recording`}
                                  className={inputCls}
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <p className={labelCls}>Class time (optional)</p>
                                <TimeInput12h value={time} onChange={setTime} />
                              </div>
                              <div>
                                <label className={labelCls} htmlFor={`${titleId}-duration`}>Duration (min)</label>
                                <input
                                  id={`${titleId}-duration`}
                                  type="number"
                                  min={1}
                                  max={1440}
                                  value={duration}
                                  onChange={(e) => setDuration(Number(e.target.value) || 60)}
                                  className={inputCls}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}

              {/* Video */}
              <div>
                <p className={labelCls}>{target ? "Video" : batch && date && date <= today ? "4. Video" : "3. Video"}</p>
                <label
                  className={`flex items-center gap-3 p-3.5 rounded-xl border border-dashed cursor-pointer ${file && !fileProblem ? "border-[#facc15]/40 bg-[#facc15]/[0.04]" : "border-white/15 hover:border-white/30"} ${phase === "uploading" ? "pointer-events-none opacity-60" : ""}`}
                >
                  <Upload className="w-5 h-5 text-[#facc15] shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm text-white truncate">{file ? file.name : "Choose the video file"}</span>
                    <span className="block text-[11px] text-zinc-500">{file ? formatBytes(file.size) : "MP4, MOV, M4V or WebM, up to 5 GB"}</span>
                  </span>
                  <span className="text-xs font-semibold text-[#facc15] shrink-0">{file ? "Change" : "Browse"}</span>
                  <input
                    type="file"
                    accept={VIDEO_ACCEPT}
                    aria-label="Video file"
                    className="sr-only"
                    onChange={(e) => {
                      setFile(e.target.files?.[0] || null);
                      setError("");
                    }}
                  />
                </label>
                {fileProblem && <p className="text-xs text-red-300 mt-1.5">{fileProblem}</p>}
              </div>

              {phase === "uploading" && (
                <div className="p-3.5 rounded-xl bg-[#facc15]/[0.06] border border-[#facc15]/20" aria-live="polite">
                  <div className="flex items-center justify-between text-xs mb-2">
                    <span className="text-white font-semibold flex items-center gap-2">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#facc15]" />
                      {progress < 1 ? "Uploading video..." : "Saving..."}
                    </span>
                    <span className="text-zinc-300 tabular-nums">
                      {Math.round(progress * 100)}%{file ? ` of ${formatBytes(file.size)}` : ""}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-white/10 overflow-hidden">
                    <div className="h-full bg-[#facc15] transition-all" style={{ width: `${Math.round(progress * 100)}%` }} />
                  </div>
                  <p className="text-[11px] text-zinc-400 mt-2">Keep this window open until it finishes.</p>
                </div>
              )}

              {error && (
                <p role="alert" className="text-xs text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                  {error}
                </p>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-white/5 flex items-center justify-between gap-3 bg-zinc-900">
              <p className="text-[11px] text-zinc-500 hidden sm:block">
                {!target && isNew && date ? `Shown under ${dateOf(localStartIso(date, time))}${time ? `, ${formatTime12h(time)}` : ""}` : ""}
              </p>
              <div className="flex gap-2 ml-auto">
                <button type="button" onClick={close} className="px-4 py-2 rounded-xl text-sm text-zinc-300 hover:text-white hover:bg-white/5">
                  {phase === "uploading" ? "Stop upload" : "Cancel"}
                </button>
                <button
                  type="button"
                  onClick={submit}
                  disabled={!ready}
                  className="px-5 py-2 rounded-xl bg-[#facc15] hover:bg-yellow-400 text-black text-sm font-bold disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2"
                >
                  <Upload className="w-4 h-4" /> Upload
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
