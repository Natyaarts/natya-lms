"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertCircle, CalendarDays, ClipboardCheck, Clock, Loader2, Users, Video, X } from "lucide-react";
import { ENGAGEMENT_LEVELS } from "@/components/admin/ClassReportModal";
import {
  createMakeupClass,
  fetchCloseout,
  formatClassTime,
  markNotHeld,
  submitCloseout,
  type AttendanceStatus,
  type CloseoutDetail,
  type ReportFields,
} from "@/lib/classCloseoutApi";

const STATUS_OPTIONS: { value: AttendanceStatus; label: string; on: string }[] = [
  { value: "PRESENT", label: "Present", on: "bg-emerald-500/15 border-emerald-500/50 text-emerald-300" },
  { value: "LATE", label: "Late", on: "bg-amber-500/15 border-amber-500/50 text-amber-300" },
  { value: "ABSENT", label: "Absent", on: "bg-rose-500/15 border-rose-500/50 text-rose-300" },
  { value: "EXCUSED", label: "Excused", on: "bg-sky-500/15 border-sky-500/50 text-sky-300" },
];

const EMPTY_REPORT: ReportFields = {
  topics_covered: "",
  student_engagement: "",
  engagement_notes: "",
  homework_instructions: "",
  areas_of_improvement: "",
};

const input =
  "w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:border-[#facc15]/60 focus:outline-none";

export default function CloseClassModal({
  classId,
  onClose,
  onDone,
}: {
  classId: number;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [detail, setDetail] = useState<CloseoutDetail | null>(null);
  const [loadError, setLoadError] = useState("");
  const [marks, setMarks] = useState<Record<number, AttendanceStatus | null>>({});
  const [report, setReport] = useState<ReportFields>(EMPTY_REPORT);
  const [mode, setMode] = useState<"close" | "not_held">("close");
  const [reason, setReason] = useState("");
  const [makeup, setMakeup] = useState(false);
  const [makeupDate, setMakeupDate] = useState("");
  const [makeupTime, setMakeupTime] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [tried, setTried] = useState(false);

  useEffect(() => {
    let live = true;
    fetchCloseout(classId).then(
      (d) => {
        if (!live) return;
        setDetail(d);
        setMarks(Object.fromEntries(d.students.map((s) => [s.student, s.status])));
        setReport(d.report ? { ...EMPTY_REPORT, ...d.report } : EMPTY_REPORT);
        setReason(d.not_held ? d.not_held_reason : "");
      },
      (e: Error) => live && setLoadError(e.message),
    );
    return () => {
      live = false;
    };
  }, [classId]);

  const students = useMemo(() => detail?.students ?? [], [detail]);
  const unmarked = students.filter((s) => !marks[s.student]).length;
  const topicsMissing = !report.topics_covered.trim();
  const engagementMissing = !report.student_engagement;

  const setAll = (status: AttendanceStatus, onlyUnmarked: boolean) =>
    setMarks((m) => Object.fromEntries(students.map((s) => [s.student, onlyUnmarked && m[s.student] ? m[s.student] : status])));

  const submit = async () => {
    setTried(true);
    setError("");
    if (mode === "not_held") {
      if (reason.trim().length < 5) {
        setError("Write why the class did not happen.");
        return;
      }
      let start: Date | null = null;
      if (makeup) {
        start = makeupDate && makeupTime ? new Date(`${makeupDate}T${makeupTime}`) : null;
        if (!start || Number.isNaN(start.getTime())) {
          setError("Choose the date and time of the make-up class.");
          return;
        }
        if (start.getTime() <= Date.now()) {
          setError("The make-up class must be in the future.");
          return;
        }
      }
      setSaving(true);
      let madeId: number | undefined;
      try {
        if (start && detail) madeId = (await createMakeupClass(detail, start)).id;
        await markNotHeld(classId, reason.trim(), madeId);
        onDone(madeId ? `Saved. Make-up class scheduled for ${formatClassTime(start!.toISOString())}.` : "Saved: the class did not happen.");
      } catch (e) {
        setError(
          madeId
            ? `The make-up class was scheduled, but saving failed: ${(e as Error).message}`
            : (e as Error).message,
        );
      } finally {
        setSaving(false);
      }
      return;
    }
    if (unmarked || topicsMissing || engagementMissing) {
      setError(
        unmarked
          ? `Mark attendance for every student (${unmarked} not marked).`
          : topicsMissing
            ? "Write what was covered in the class."
            : "Choose how engaged the students were.",
      );
      return;
    }
    setSaving(true);
    try {
      const res = await submitCloseout(
        classId,
        students.map((s) => ({ student: s.student, status: marks[s.student] as AttendanceStatus })),
        report,
      );
      onDone(res.was_late ? "Class closed (after the deadline)." : "Class closed. Thank you!");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/70 p-3 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="close-class-title">
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-zinc-900 shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-white/[0.06] px-5 py-4">
          <div className="min-w-0">
            <h2 id="close-class-title" className="flex items-center gap-2 text-lg font-bold text-white">
              <ClipboardCheck className="h-5 w-5 text-[#facc15]" /> Close class
            </h2>
            {detail && (
              <>
                <p className="mt-0.5 truncate text-sm text-zinc-300">{detail.title}</p>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
                  <span className="inline-flex items-center gap-1">
                    <CalendarDays className="h-3.5 w-3.5" /> {formatClassTime(detail.scheduled_start)}
                  </span>
                  {(detail.course_title || detail.batch_name) && (
                    <span>{[detail.course_title, detail.batch_name].filter(Boolean).join(" · ")}</span>
                  )}
                  <span className={`inline-flex items-center gap-1 ${detail.overdue && !detail.closed_at ? "font-semibold text-rose-300" : ""}`}>
                    <Clock className="h-3.5 w-3.5" />
                    {detail.closed_at
                      ? `Closed ${formatClassTime(detail.closed_at)}`
                      : detail.overdue
                        ? `Overdue (was due ${formatClassTime(detail.deadline)})`
                        : `Due by ${formatClassTime(detail.deadline)}`}
                  </span>
                </p>
              </>
            )}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/5 hover:text-white">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          {loadError ? (
            <p role="alert" className="flex items-center gap-2 text-sm text-rose-300">
              <AlertCircle className="h-4 w-4" /> {loadError}
            </p>
          ) : !detail ? (
            <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin text-[#facc15]" /> Loading…
            </div>
          ) : !detail.can_close_now ? (
            <p className="text-sm text-zinc-300">You can close this class after it ends.</p>
          ) : mode === "not_held" ? (
            <section className="space-y-3">
              <h3 className="text-sm font-semibold text-white">The class did not happen</h3>
              <p className="text-xs text-zinc-400">Admin will see this. A class that did not happen is not paid.</p>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-zinc-300">Why? (required)</span>
                <textarea
                  className={`${input} min-h-[90px]`}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. No students joined; Zoom link did not work"
                />
              </label>
              {detail.batch_id ? (
                <div className="space-y-3 rounded-xl border border-white/[0.08] bg-zinc-950/50 p-3">
                  <label className="flex items-center gap-2 text-sm text-white">
                    <input type="checkbox" checked={makeup} onChange={(e) => setMakeup(e.target.checked)} className="h-4 w-4 accent-[#facc15]" />
                    Schedule a make-up class
                  </label>
                  {makeup && (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block">
                          <span className="mb-1.5 block text-xs font-medium text-zinc-300">Date</span>
                          <input type="date" className={input} value={makeupDate} onChange={(e) => setMakeupDate(e.target.value)} />
                        </label>
                        <label className="block">
                          <span className="mb-1.5 block text-xs font-medium text-zinc-300">Time</span>
                          <input type="time" className={input} value={makeupTime} onChange={(e) => setMakeupTime(e.target.value)} />
                        </label>
                      </div>
                      <p className="text-xs text-zinc-500">
                        Same batch and length ({detail.duration_minutes} min). Students are told about the new class, just like any scheduled class.
                      </p>
                    </>
                  )}
                </div>
              ) : null}
            </section>
          ) : (
            <>
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                    <Users className="h-4 w-4 text-zinc-400" /> Attendance
                    <span className={`text-xs font-normal ${unmarked ? "text-amber-300" : "text-zinc-500"}`}>
                      {students.length - unmarked} of {students.length} marked
                    </span>
                  </h3>
                  {students.length > 0 && (
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setAll("PRESENT", true)} className="rounded-lg border border-white/10 px-2.5 py-1 text-xs text-zinc-200 hover:bg-white/5">
                        Rest present
                      </button>
                      <button type="button" onClick={() => setAll("ABSENT", true)} className="rounded-lg border border-white/10 px-2.5 py-1 text-xs text-zinc-200 hover:bg-white/5">
                        Rest absent
                      </button>
                    </div>
                  )}
                </div>
                <p className="text-xs text-zinc-500">Zoom attendance is filled in where we have it. Check every student and correct anything wrong.</p>
                {students.length === 0 ? (
                  <p className="rounded-xl border border-white/[0.06] bg-zinc-950/50 p-4 text-sm text-zinc-400">No students are in this class.</p>
                ) : (
                  <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.06]">
                    {students.map((s) => {
                      const current = marks[s.student];
                      return (
                        <li
                          key={s.student}
                          className={`flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between ${tried && !current ? "bg-amber-500/5" : ""}`}
                        >
                          <div className="min-w-0">
                            <p className="truncate text-sm text-white">{s.name}</p>
                            {s.from_zoom && (
                              <p className="flex items-center gap-1 text-[11px] text-zinc-500">
                                <Video className="h-3 w-3" /> Zoom: {s.minutes} min
                              </p>
                            )}
                          </div>
                          <div role="group" aria-label={`Attendance for ${s.name}`} className="flex shrink-0 gap-1">
                            {STATUS_OPTIONS.map((o) => (
                              <button
                                key={o.value}
                                type="button"
                                aria-pressed={current === o.value}
                                onClick={() => setMarks((m) => ({ ...m, [s.student]: o.value }))}
                                className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                                  current === o.value ? o.on : "border-white/10 text-zinc-400 hover:bg-white/5 hover:text-zinc-200"
                                }`}
                              >
                                {o.label}
                              </button>
                            ))}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="space-y-4">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
                  <ClipboardCheck className="h-4 w-4 text-zinc-400" /> Class report
                </h3>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-zinc-300">What was covered? (required)</span>
                  <textarea
                    className={`${input} min-h-[90px] ${tried && topicsMissing ? "border-rose-500/60" : ""}`}
                    value={report.topics_covered}
                    onChange={(e) => setReport((r) => ({ ...r, topics_covered: e.target.value }))}
                    placeholder="Topics, items or techniques taught today"
                  />
                </label>
                <div>
                  <span className="mb-1.5 block text-xs font-medium text-zinc-300">How engaged were the students? (required)</span>
                  <div role="radiogroup" aria-label="Student engagement" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {ENGAGEMENT_LEVELS.map((l) => {
                      const Icon = l.icon;
                      const on = report.student_engagement === l.value;
                      return (
                        <button
                          key={l.value}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          onClick={() => setReport((r) => ({ ...r, student_engagement: l.value }))}
                          className={`rounded-xl border p-2.5 text-left transition-colors ${
                            on ? l.on : `border-white/10 hover:bg-white/5 ${tried && engagementMissing ? "border-rose-500/40" : ""}`
                          }`}
                        >
                          <Icon className={`h-4 w-4 ${on ? l.iconOn : "text-zinc-500"}`} />
                          <span className="mt-1 block text-xs font-semibold text-white">{l.label}</span>
                          <span className="block text-[11px] text-zinc-500">{l.hint}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-zinc-300">Practice / homework (optional)</span>
                  <textarea
                    className={`${input} min-h-[64px]`}
                    value={report.homework_instructions}
                    onChange={(e) => setReport((r) => ({ ...r, homework_instructions: e.target.value }))}
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-zinc-300">Areas to improve (optional)</span>
                  <textarea
                    className={`${input} min-h-[64px]`}
                    value={report.areas_of_improvement}
                    onChange={(e) => setReport((r) => ({ ...r, areas_of_improvement: e.target.value }))}
                  />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-zinc-300">Notes about students (optional)</span>
                  <textarea
                    className={`${input} min-h-[64px]`}
                    value={report.engagement_notes}
                    onChange={(e) => setReport((r) => ({ ...r, engagement_notes: e.target.value }))}
                  />
                </label>
              </section>
            </>
          )}
        </div>

        {detail && detail.can_close_now && !loadError && (
          <div className="flex flex-col-reverse gap-3 border-t border-white/[0.06] px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
            <button
              type="button"
              onClick={() => {
                setMode(mode === "close" ? "not_held" : "close");
                setError("");
              }}
              className="text-left text-xs text-zinc-400 underline-offset-2 hover:text-white hover:underline"
            >
              {mode === "close" ? "The class did not happen?" : "Back to attendance and report"}
            </button>
            <div className="flex flex-col items-stretch gap-2 sm:items-end">
              {error && (
                <p role="alert" className="text-xs text-rose-300">
                  {error}
                </p>
              )}
              <div className="flex gap-2">
                <button type="button" onClick={onClose} className="h-10 rounded-xl border border-white/10 px-4 text-sm text-zinc-200 hover:bg-white/5">
                  Later
                </button>
                <button
                  type="button"
                  onClick={submit}
                  disabled={saving}
                  className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#facc15] px-4 text-sm font-semibold text-black hover:bg-[#fde047] disabled:opacity-60"
                >
                  {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                  {mode === "close" ? "Submit and close class" : "Confirm"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
