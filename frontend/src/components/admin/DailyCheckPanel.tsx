"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Ban, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Download, FileText,
  HelpCircle, Loader2, RefreshCw, Search, UserX, Users, Video, XCircle,
} from "lucide-react";
import { attendanceStatusLabel, attendanceStatusTone } from "@/lib/attendanceStatus";
import {
  classCsv, classEnd, classesForCard, classStateLabel, dayLabel, fetchDailyCheck, istDateTime, istTime,
  isStudentCard, shiftDate, studentCsv, studentsForCard,
  type DailyCard, type DailyCheck, type DailyClass,
} from "@/lib/dailyCheck";

const TONE_CLS: Record<string, string> = {
  success: "bg-emerald-500/10 text-emerald-400 border-emerald-500/30",
  warning: "bg-amber-500/10 text-amber-400 border-amber-500/30",
  danger: "bg-red-500/10 text-red-400 border-red-500/30",
  info: "bg-sky-500/10 text-sky-400 border-sky-500/30",
  neutral: "bg-zinc-500/10 text-zinc-300 border-zinc-500/30",
};

function todayInIndia(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

function StatusChip({ status }: { status: string }) {
  return (
    <span className={`inline-block px-2 py-0.5 rounded-md border text-[11px] font-semibold ${TONE_CLS[attendanceStatusTone(status)]}`}>
      {attendanceStatusLabel(status)}
    </span>
  );
}

function Done({ ok, by, at, missing }: { ok: boolean; by?: string; at?: string | null; missing: string }) {
  if (!ok) {
    return (
      <span className="inline-flex items-center gap-1 text-red-400 font-semibold text-xs">
        <XCircle className="w-3.5 h-3.5" /> {missing}
      </span>
    );
  }
  return (
    <span className="inline-flex flex-col text-xs">
      <span className="inline-flex items-center gap-1 text-emerald-400 font-semibold">
        <CheckCircle2 className="w-3.5 h-3.5" /> Added
      </span>
      {(by || at) && <span className="text-zinc-500">{[by, istDateTime(at)].filter(Boolean).join(" · ")}</span>}
    </span>
  );
}

function downloadCsv(name: string, text: string) {
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

interface CardDef {
  key: DailyCard;
  label: string;
  value: number;
  hint: string;
  icon: ReactNode;
  alert: boolean;
}

export default function DailyCheckPanel() {
  const [date, setDate] = useState(todayInIndia);
  const [data, setData] = useState<DailyCheck | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [card, setCard] = useState<DailyCard>("attendance");
  const [teacher, setTeacher] = useState<number | null | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const detailsRef = useRef<HTMLDivElement>(null);

  // Bring the list for the chosen card (or teacher) into view.
  const showDetails = () => {
    window.requestAnimationFrame(() => detailsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
  };

  // Loads the day; callers set loading first (no state change inside the effect body).
  const load = useCallback((d: string) => {
    fetchDailyCheck(d).then(
      (res) => {
        setData(res);
        setError("");
        setLoading(false);
      },
      (e: Error) => {
        setError(e.message);
        setLoading(false);
      },
    );
  }, []);

  useEffect(() => {
    load(date);
  }, [date, load]);

  const refresh = () => {
    setLoading(true);
    load(date);
  };

  const pickDate = (d: string) => {
    if (!d || d === date) return;
    setOpen(null);
    setTeacher(undefined);
    setLoading(true);
    setDate(d);
  };

  const s = data?.summary;
  const cards: CardDef[] = s
    ? [
        { key: "all", label: "Classes", value: s.classes - s.cancelled, hint: `${s.finished} finished · ${s.live + s.upcoming} still to come`, icon: <ClipboardList className="w-4 h-4" />, alert: false },
        { key: "attendance", label: "Attendance not added", value: s.attendance_missing, hint: `of ${s.finished} finished classes`, icon: <Users className="w-4 h-4" />, alert: s.attendance_missing > 0 },
        { key: "report", label: "Report not added", value: s.report_missing, hint: `of ${s.finished} finished classes`, icon: <FileText className="w-4 h-4" />, alert: s.report_missing > 0 },
        { key: "recording", label: "No recording", value: s.recording_missing, hint: "finished classes without a video", icon: <Video className="w-4 h-4" />, alert: s.recording_missing > 0 },
        { key: "not_verified", label: "Students not verified", value: s.students_not_verified, hint: `of ${s.students} students · ${s.students_present} present`, icon: <HelpCircle className="w-4 h-4" />, alert: false },
        { key: "absent", label: "Students absent", value: s.students_absent, hint: `of ${s.students} students`, icon: <UserX className="w-4 h-4" />, alert: false },
        { key: "not_held", label: "Cancelled / not held", value: s.cancelled + s.not_held + s.excused, hint: `${s.cancelled} cancelled · ${s.not_held} did not happen`, icon: <Ban className="w-4 h-4" />, alert: false },
      ]
    : [];

  const classes = useMemo(() => (data ? classesForCard(data, card, teacher, query) : []), [data, card, teacher, query]);
  const students = useMemo(() => (data && isStudentCard(card) ? studentsForCard(data, card, teacher, query) : []), [data, card, teacher, query]);
  const current = cards.find((c) => c.key === card);
  const teacherName = teacher === undefined ? "" : data?.teachers.find((t) => t.teacher_id === teacher)?.name || "No teacher";

  const exportCsv = () => {
    if (!data) return;
    if (isStudentCard(card)) downloadCsv(`daily-check-${data.date}-${card}.csv`, studentCsv(data.date, students));
    else downloadCsv(`daily-check-${data.date}-${card}.csv`, classCsv(data.date, classes));
  };

  const today = data?.today || todayInIndia();

  return (
    <div className="space-y-5" data-testid="daily-check">
      {/* Day picker */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Previous day" onClick={() => pickDate(shiftDate(date, -1))}
            className="p-2 rounded-xl bg-[#0e0e12] border border-white/10 text-zinc-300 hover:text-white">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <input type="date" value={date} max={shiftDate(today, 60)} onChange={(e) => pickDate(e.target.value)}
            aria-label="Day" className="px-3 py-2 rounded-xl bg-[#0e0e12] border border-white/10 text-white text-sm" />
          <button type="button" aria-label="Next day" onClick={() => pickDate(shiftDate(date, 1))}
            className="p-2 rounded-xl bg-[#0e0e12] border border-white/10 text-zinc-300 hover:text-white">
            <ChevronRight className="w-4 h-4" />
          </button>
          {date !== today && (
            <button type="button" onClick={() => pickDate(today)}
              className="px-3 py-2 rounded-xl bg-[#0e0e12] border border-white/10 text-zinc-300 hover:text-white text-xs font-semibold">
              Today
            </button>
          )}
          <span className="text-xs text-zinc-500 ml-1">India time</span>
        </div>
        <button type="button" onClick={refresh} disabled={loading}
          className="px-3 py-2 rounded-xl bg-[#0e0e12] border border-white/10 text-zinc-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-60">
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {/* Last 7 days */}
      {data && (
        <div className="grid grid-cols-7 gap-2" aria-label="Last 7 days">
          {data.week.map((d) => (
            <button key={d.date} type="button" onClick={() => pickDate(d.date)}
              className={`rounded-xl border px-2 py-2 text-left transition-colors ${d.date === date ? "border-[#facc15] bg-[#facc15]/10" : "border-white/10 bg-[#0e0e12] hover:border-white/20"}`}>
              <div className="text-[11px] font-semibold text-zinc-300">{dayLabel(d.date)}</div>
              <div className="text-[11px] text-zinc-500">{d.finished} classes</div>
              <div className="text-[11px] mt-0.5">
                <span className={d.attendance_missing ? "text-red-400 font-semibold" : "text-zinc-500"}>Att {d.attendance_missing}</span>
                <span className="text-zinc-600"> · </span>
                <span className={d.report_missing ? "text-red-400 font-semibold" : "text-zinc-500"}>Rep {d.report_missing}</span>
              </div>
            </button>
          ))}
        </div>
      )}

      {error && <div className="px-4 py-3 rounded-xl border border-red-500/30 bg-red-500/10 text-red-300 text-sm">{error}</div>}
      {!data && loading && (
        <div className="flex items-center gap-2 text-zinc-400 text-sm py-10 justify-center"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
      )}

      {data && (
        <>
          {/* Cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3">
            {cards.map((c) => (
              <button key={c.key} type="button" data-testid={`daily-card-${c.key}`} aria-pressed={card === c.key}
                onClick={() => { setCard(c.key); setOpen(null); showDetails(); }}
                className={`rounded-2xl border p-3.5 text-left transition-colors ${card === c.key ? "border-[#facc15] bg-[#facc15]/10" : "border-white/10 bg-[#0e0e12] hover:border-white/20"}`}>
                <div className={`flex items-center gap-1.5 text-xs font-semibold ${c.alert ? "text-red-400" : "text-zinc-400"}`}>
                  {c.icon} {c.label}
                </div>
                <div className={`text-2xl font-bold mt-1 ${c.alert ? "text-red-400" : "text-white"}`}>{c.value}</div>
                <div className="text-[11px] text-zinc-500 mt-0.5">{c.hint}</div>
              </button>
            ))}
          </div>

          {/* Details of the selected card */}
          <div ref={detailsRef} data-testid="daily-details" className="scroll-mt-4 bg-[#0e0e12] border border-[#facc15]/40 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-white/10 flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm font-semibold text-white">
                <span className="text-zinc-500 font-normal">Showing: </span>{current?.label} · {dayLabel(data.date)}
                {teacherName && (
                  <button type="button" onClick={() => setTeacher(undefined)}
                    className="ml-2 px-2 py-0.5 rounded-md bg-[#facc15]/15 text-[#facc15] text-xs font-semibold">
                    {teacherName} ×
                  </button>
                )}
                <span className="ml-2 text-zinc-500 font-normal">
                  {isStudentCard(card) ? `${students.length} students` : `${classes.length} classes`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search class, batch, teacher, student…"
                    className="pl-8 pr-3 py-1.5 w-64 rounded-lg bg-zinc-950 border border-white/10 text-white text-xs" />
                </div>
                <button type="button" onClick={exportCsv}
                  className="px-3 py-1.5 rounded-lg border border-white/10 text-zinc-300 hover:text-white text-xs font-semibold flex items-center gap-1.5">
                  <Download className="w-3.5 h-3.5" /> CSV
                </button>
              </div>
            </div>

            {isStudentCard(card) ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="daily-students">
                  <thead className="text-[11px] uppercase tracking-wide text-zinc-500">
                    <tr>
                      <th className="text-left px-4 py-2">Student</th>
                      <th className="text-left px-3 py-2">Status</th>
                      <th className="text-left px-3 py-2">Time (IST)</th>
                      <th className="text-left px-3 py-2">Class</th>
                      <th className="text-left px-3 py-2">Batch</th>
                      <th className="text-left px-4 py-2">Teacher</th>
                    </tr>
                  </thead>
                  <tbody>
                    {students.length === 0 && (
                      <tr><td colSpan={6} className="px-4 py-6 text-zinc-500 text-center">Nobody here.</td></tr>
                    )}
                    {students.map((r) => (
                      <tr key={`${r.cls.id}-${r.id}`} className="border-t border-white/5 align-top">
                        <td className="px-4 py-2 text-white">
                          {r.name}
                          <div className="text-xs text-zinc-500">{r.phone || "No phone"}{!r.in_batch && " · not in batch now"}</div>
                        </td>
                        <td className="px-3 py-2"><StatusChip status={r.status} />{r.minutes > 0 && <div className="text-xs text-zinc-500 mt-0.5">{r.minutes} min</div>}</td>
                        <td className="px-3 py-2 text-zinc-300 whitespace-nowrap">{istTime(r.cls.scheduled_start)}</td>
                        <td className="px-3 py-2 text-zinc-300">{r.cls.title}<div className="text-xs text-zinc-500">{r.cls.course_title}</div></td>
                        <td className="px-3 py-2 text-zinc-300 whitespace-nowrap">{r.cls.batch_label || "—"}</td>
                        <td className="px-4 py-2 text-zinc-300">{r.cls.teacher_name || "No teacher"}<div className="text-xs text-zinc-500">{r.cls.teacher_phone}</div></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="daily-classes">
                  <thead className="text-[11px] uppercase tracking-wide text-zinc-500">
                    <tr>
                      <th className="text-left px-4 py-2">Time (IST)</th>
                      <th className="text-left px-3 py-2">Class</th>
                      <th className="text-left px-3 py-2">Batch</th>
                      <th className="text-left px-3 py-2">Teacher</th>
                      <th className="text-left px-3 py-2">Students</th>
                      <th className="text-left px-3 py-2">Attendance</th>
                      <th className="text-left px-3 py-2">Report</th>
                      <th className="text-left px-4 py-2">Recording</th>
                    </tr>
                  </thead>
                  <tbody>
                    {classes.length === 0 && (
                      <tr><td colSpan={8} className="px-4 py-6 text-zinc-500 text-center">Nothing missing here.</td></tr>
                    )}
                    {classes.map((c) => (
                      <ClassRow key={c.id} c={c} open={open === c.id} onToggle={() => setOpen(open === c.id ? null : c.id)} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          {/* By teacher */}
          <div className="bg-[#0e0e12] border border-white/10 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-white/10 text-sm font-semibold text-white">By teacher</div>
            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-sm">
                <thead className="text-[11px] uppercase tracking-wide text-zinc-500">
                  <tr>
                    <th className="text-left px-4 py-2">Teacher</th>
                    <th className="text-right px-3 py-2">Classes</th>
                    <th className="text-right px-3 py-2">Finished</th>
                    <th className="text-right px-3 py-2">Attendance not added</th>
                    <th className="text-right px-4 py-2">Report not added</th>
                  </tr>
                </thead>
                <tbody>
                  {data.teachers.length === 0 && (
                    <tr><td colSpan={5} className="px-4 py-4 text-zinc-500">No classes on this day.</td></tr>
                  )}
                  {data.teachers.map((t) => {
                    const selected = teacher !== undefined && teacher === t.teacher_id;
                    return (
                      <tr key={t.teacher_id ?? 0} onClick={() => { setTeacher(selected ? undefined : t.teacher_id); setOpen(null); showDetails(); }}
                        className={`border-t border-white/5 cursor-pointer ${selected ? "bg-[#facc15]/10" : "hover:bg-white/5"}`}>
                        <td className="px-4 py-2 text-white">
                          {t.name}
                          {t.phone && <span className="text-zinc-500 text-xs ml-2">{t.phone}</span>}
                        </td>
                        <td className="px-3 py-2 text-right text-zinc-300">{t.classes}</td>
                        <td className="px-3 py-2 text-right text-zinc-300">{t.finished}</td>
                        <td className={`px-3 py-2 text-right ${t.attendance_missing ? "text-red-400 font-semibold" : "text-zinc-500"}`}>{t.attendance_missing}</td>
                        <td className={`px-4 py-2 text-right ${t.report_missing ? "text-red-400 font-semibold" : "text-zinc-500"}`}>{t.report_missing}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

        </>
      )}
    </div>
  );
}

function ClassRow({ c, open, onToggle }: { c: DailyClass; open: boolean; onToggle: () => void }) {
  const due = c.state === "finished";
  return (
    <Fragment>
      <tr className="border-t border-white/5 align-top cursor-pointer hover:bg-white/5" onClick={onToggle} data-testid={`daily-class-${c.id}`}>
        <td className="px-4 py-2 text-zinc-300 whitespace-nowrap">
          <span className="inline-flex items-center gap-1">
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${open ? "" : "-rotate-90"}`} />
            {istTime(c.scheduled_start)}
          </span>
          <div className="text-xs text-zinc-500 pl-4">to {istTime(classEnd(c))}</div>
        </td>
        <td className="px-3 py-2 text-white">
          {c.title}
          <div className="text-xs text-zinc-500">{c.course_title}</div>
          {!due && <div className="text-xs text-zinc-400">{classStateLabel(c.state)}{c.not_held_reason && `: ${c.not_held_reason}`}{c.excuse_reason && `: ${c.excuse_reason}`}</div>}
        </td>
        <td className="px-3 py-2 text-zinc-300 whitespace-nowrap">{c.batch_label || "—"}</td>
        <td className="px-3 py-2 text-zinc-300">
          {c.teacher_name || "No teacher"}
          <div className="text-xs text-zinc-500">{c.teacher_phone}{c.mentor_name && ` · Mentor ${c.mentor_name}`}</div>
        </td>
        <td className="px-3 py-2 text-xs text-zinc-300 whitespace-nowrap">
          {due ? (
            <>
              <div>{c.counts.students} students</div>
              <div className="text-zinc-500">
                {c.counts.present + c.counts.late} present · {c.counts.absent} absent · {c.counts.not_verified} not verified
              </div>
            </>
          ) : "—"}
        </td>
        <td className="px-3 py-2">{due ? <Done ok={c.attendance_added} by={c.attendance_by} at={c.attendance_at} missing="Not added" /> : "—"}</td>
        <td className="px-3 py-2">{due ? <Done ok={c.report_added} by={c.report_by} at={c.report_at} missing="Not added" /> : "—"}</td>
        <td className="px-4 py-2 text-xs">
          {due ? (c.has_recording ? <span className="text-emerald-400 font-semibold">Saved</span> : <span className="text-red-400 font-semibold">None</span>) : "—"}
        </td>
      </tr>
      {open && (
        <tr className="bg-black/20">
          <td colSpan={8} className="px-6 py-3">
            {c.students.length === 0 ? (
              <div className="text-xs text-zinc-500">{due ? "No students in this batch." : "Student results appear after the class ends."}</div>
            ) : (
              <table className="w-full text-xs" data-testid={`daily-class-students-${c.id}`}>
                <thead className="text-zinc-500 uppercase tracking-wide">
                  <tr>
                    <th className="text-left py-1">Student</th>
                    <th className="text-left py-1">Phone</th>
                    <th className="text-left py-1">Status</th>
                    <th className="text-left py-1">Minutes</th>
                    <th className="text-left py-1">Marked by</th>
                  </tr>
                </thead>
                <tbody>
                  {c.students.map((st) => (
                    <tr key={st.id} className="border-t border-white/5">
                      <td className="py-1.5 text-white">{st.name}{!st.in_batch && <span className="text-zinc-500"> · not in batch now</span>}</td>
                      <td className="py-1.5 text-zinc-400">{st.phone || "—"}</td>
                      <td className="py-1.5"><StatusChip status={st.status} /></td>
                      <td className="py-1.5 text-zinc-400">{st.minutes || 0}</td>
                      <td className="py-1.5 text-zinc-400">{st.by_teacher ? "Teacher / admin" : st.status === "NOT_VERIFIED" ? "—" : "Zoom"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </td>
        </tr>
      )}
    </Fragment>
  );
}
