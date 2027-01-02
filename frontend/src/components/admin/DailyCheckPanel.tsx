"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Download, FileText, HelpCircle, Loader2,
  RefreshCw, Search, UserX, Users, Video, X,
} from "lucide-react";
import { attendanceStatusLabel, attendanceStatusTone } from "@/lib/attendanceStatus";
import {
  classCsv, classEnd, classesForCard, classStateLabel, dayLabel, fetchDailyCheck, formatPhone, istDateTime, istTime,
  isStudentCard, plural, shiftDate, studentCsv, studentsForCard,
  type DailyCard, type DailyCheck, type DailyClass, type StudentRow,
} from "@/lib/dailyCheck";

const TONE_CLS: Record<string, string> = {
  success: "bg-emerald-500/10 text-emerald-400 ring-emerald-500/25",
  warning: "bg-amber-500/10 text-amber-400 ring-amber-500/25",
  danger: "bg-red-500/10 text-red-400 ring-red-500/25",
  info: "bg-sky-500/10 text-sky-400 ring-sky-500/25",
  neutral: "bg-zinc-500/10 text-zinc-300 ring-zinc-500/25",
};

const surface = "bg-[#0e0e12] border border-white/10 rounded-2xl";
const ghostBtn = "h-9 px-3 rounded-xl bg-[#0e0e12] border border-white/10 text-zinc-300 hover:text-white hover:border-white/20 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors";

export function todayInIndia(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

function StatusChip({ status }: { status: string }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full ring-1 text-[11px] font-semibold whitespace-nowrap ${TONE_CLS[attendanceStatusTone(status)]}`}>
      {attendanceStatusLabel(status)}
    </span>
  );
}

// One of the three things a teacher owes after a class.
function DutyPill({ ok, label, title }: { ok: boolean; label: string; title?: string }) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 h-6 px-2 rounded-full ring-1 text-[11px] font-semibold whitespace-nowrap ${
        ok ? "bg-emerald-500/10 text-emerald-400 ring-emerald-500/25" : "bg-amber-500/10 text-amber-400 ring-amber-500/25"
      }`}
    >
      {ok ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} {label}
    </span>
  );
}

function Bar({ value, total, tone }: { value: number; total: number; tone: "amber" | "red" | "zinc" | "emerald" | "yellow" }) {
  const pct = total > 0 ? Math.min(100, Math.round((value / total) * 100)) : 0;
  const fill = { amber: "bg-amber-400", red: "bg-red-400", zinc: "bg-zinc-400", emerald: "bg-emerald-400", yellow: "bg-[#facc15]" }[tone];
  return (
    <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
      <div className={`h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />
    </div>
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
  total: number;
  note: string;
  icon: ReactNode;
  tone: "amber" | "red" | "zinc" | "emerald" | "yellow";
}

function cardsFor(data: DailyCheck): CardDef[] {
  const s = data.summary;
  const held = s.classes - s.cancelled;
  const done = s.complete ?? 0;
  return [
    { key: "all", label: "All classes", value: held, total: s.finished, note: `${done} of ${s.finished} fully done${s.cancelled ? ` · ${s.cancelled} cancelled` : ""}`, icon: <ClipboardList className="w-4 h-4" />, tone: "yellow" },
    { key: "attendance", label: "Attendance pending", value: s.attendance_missing, total: s.finished, note: `of ${plural(s.finished, "finished class", "finished classes")}`, icon: <Users className="w-4 h-4" />, tone: "amber" },
    { key: "report", label: "Report pending", value: s.report_missing, total: s.finished, note: `of ${plural(s.finished, "finished class", "finished classes")}`, icon: <FileText className="w-4 h-4" />, tone: "amber" },
    { key: "recording", label: "No recording", value: s.recording_missing, total: s.finished, note: `of ${plural(s.finished, "finished class", "finished classes")}`, icon: <Video className="w-4 h-4" />, tone: "zinc" },
    { key: "absent", label: "Absent", value: s.students_absent, total: s.students, note: `of ${plural(s.students, "student")}`, icon: <UserX className="w-4 h-4" />, tone: "red" },
    { key: "not_verified", label: "Not verified", value: s.students_not_verified, total: s.students, note: `of ${plural(s.students, "student")} · ${s.students_present} present`, icon: <HelpCircle className="w-4 h-4" />, tone: "zinc" },
  ];
}

export interface DailyCheckViewProps {
  date: string;
  today: string;
  data: DailyCheck | null;
  loading: boolean;
  error: string;
  card: DailyCard;
  teacher: number | null | undefined;
  query: string;
  open: number | null;
  detailsRef?: RefObject<HTMLDivElement | null>;
  onPickDate: (d: string) => void;
  onRefresh: () => void;
  onCard: (c: DailyCard) => void;
  onTeacher: (t: number | null | undefined) => void;
  onQuery: (q: string) => void;
  onToggle: (id: number) => void;
}

export function DailyCheckView({
  date, today, data, loading, error, card, teacher, query, open, detailsRef,
  onPickDate, onRefresh, onCard, onTeacher, onQuery, onToggle,
}: DailyCheckViewProps) {
  const cards = data ? cardsFor(data) : [];
  const current = cards.find((c) => c.key === card) || cards[0];
  const classes = useMemo(() => (data ? classesForCard(data, card, teacher, query) : []), [data, card, teacher, query]);
  const students = useMemo(() => (data && isStudentCard(card) ? studentsForCard(data, card, teacher, query) : []), [data, card, teacher, query]);
  const teacherName = teacher === undefined ? "" : data?.teachers.find((t) => t.teacher_id === teacher)?.name || "No teacher";

  const exportCsv = () => {
    if (!data) return;
    const name = `daily-check-${data.date}-${card}.csv`;
    downloadCsv(name, isStudentCard(card) ? studentCsv(data.date, students) : classCsv(data.date, classes));
  };

  return (
    <div className="space-y-5" data-testid="daily-check">
      {/* Day picker */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Previous day" onClick={() => onPickDate(shiftDate(date, -1))} className={`${ghostBtn} w-9 justify-center px-0`}>
            <ChevronLeft className="w-4 h-4" />
          </button>
          <input type="date" value={date} max={shiftDate(today, 60)} onChange={(e) => onPickDate(e.target.value)} aria-label="Day"
            className="h-9 px-3 rounded-xl bg-[#0e0e12] border border-white/10 text-white text-sm font-semibold" />
          <button type="button" aria-label="Next day" onClick={() => onPickDate(shiftDate(date, 1))} className={`${ghostBtn} w-9 justify-center px-0`}>
            <ChevronRight className="w-4 h-4" />
          </button>
          {date !== today && (
            <button type="button" onClick={() => onPickDate(today)} className={ghostBtn}>Today</button>
          )}
          <span className="text-xs text-zinc-500 ml-1 hidden sm:inline">Times in India time (IST)</span>
        </div>
        <button type="button" onClick={onRefresh} disabled={loading} className={`${ghostBtn} disabled:opacity-60`}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {/* Last 7 days */}
      {data && (
        <div className="grid grid-cols-4 sm:grid-cols-7 gap-2" aria-label="Last 7 days">
          {data.week.map((d) => {
            const selected = d.date === date;
            const done = d.complete ?? 0;
            return (
              <button key={d.date} type="button" onClick={() => onPickDate(d.date)} title={`${d.attendance_missing} without attendance · ${d.report_missing} without report`}
                className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${selected ? "border-[#facc15]/70 bg-[#facc15]/10" : "border-white/10 bg-[#0e0e12] hover:border-white/20"}`}>
                <div className={`text-xs font-semibold ${selected ? "text-[#facc15]" : "text-zinc-200"}`}>{dayLabel(d.date)}</div>
                <div className="flex items-baseline justify-between mt-1.5 mb-1">
                  <span className="text-[11px] text-zinc-500">done</span>
                  <span className="text-[11px] font-semibold text-zinc-300">{done}/{d.finished}</span>
                </div>
                <Bar value={done} total={d.finished} tone="emerald" />
              </button>
            );
          })}
        </div>
      )}

      {error && <div className="px-4 py-3 rounded-xl border border-red-500/30 bg-red-500/10 text-red-300 text-sm">{error}</div>}
      {!data && loading && (
        <div className="flex items-center gap-2 text-zinc-400 text-sm py-10 justify-center"><Loader2 className="w-4 h-4 animate-spin" /> Loading…</div>
      )}

      {data && current && (
        <>
          {/* Cards */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            {cards.map((c) => {
              const selected = card === c.key;
              return (
                <button key={c.key} type="button" data-testid={`daily-card-${c.key}`} aria-pressed={selected} onClick={() => onCard(c.key)}
                  className={`rounded-2xl border p-4 text-left transition-colors ${selected ? "border-[#facc15]/70 bg-[#facc15]/[0.07]" : "border-white/10 bg-[#0e0e12] hover:border-white/20"}`}>
                  <div className={`flex items-center gap-2 text-xs font-semibold whitespace-nowrap ${selected ? "text-[#facc15]" : "text-zinc-400"}`}>
                    {c.icon} <span className="truncate">{c.label}</span>
                  </div>
                  <div className="text-3xl font-bold text-white mt-2 leading-none">{c.value}</div>
                  <div className="text-[11px] text-zinc-500 mt-1.5 mb-2.5 truncate">{c.note}</div>
                  <Bar value={c.key === "all" ? data.summary.complete ?? 0 : c.value} total={c.total} tone={c.tone} />
                </button>
              );
            })}
          </div>

          {/* Details of the selected card */}
          <div ref={detailsRef} data-testid="daily-details" className={`${surface} scroll-mt-4 overflow-hidden`}>
            <div className="px-5 py-3.5 border-b border-white/10 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm font-semibold text-white">
                  {current.label} <span className="text-zinc-500 font-normal">· {dayLabel(data.date)}</span>
                </h3>
                <span className="text-xs text-zinc-400 bg-white/5 rounded-full px-2 py-0.5">
                  {isStudentCard(card) ? plural(students.length, "student") : plural(classes.length, "class", "classes")}
                </span>
                {teacherName && (
                  <button type="button" onClick={() => onTeacher(undefined)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#facc15]/15 text-[#facc15] text-xs font-semibold">
                    {teacherName} <X className="w-3 h-3" />
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
                  <input value={query} onChange={(e) => onQuery(e.target.value)} placeholder="Search class, batch, teacher, student"
                    className="h-9 pl-8 pr-3 w-72 max-w-full rounded-xl bg-zinc-950 border border-white/10 text-white text-xs focus:outline-none focus:border-[#facc15]" />
                </div>
                <button type="button" onClick={exportCsv} className={ghostBtn}>
                  <Download className="w-3.5 h-3.5" /> CSV
                </button>
              </div>
            </div>

            {isStudentCard(card) ? (
              <StudentList rows={students} />
            ) : (
              <div data-testid="daily-classes" className="divide-y divide-white/5">
                {classes.length === 0 && <Empty text="Nothing pending here." />}
                {classes.map((c) => (
                  <ClassRow key={c.id} c={c} open={open === c.id} onToggle={() => onToggle(c.id)} />
                ))}
              </div>
            )}
          </div>

          {/* By teacher */}
          <div className={`${surface} overflow-hidden`} data-testid="daily-teachers">
            <div className="px-5 py-3.5 border-b border-white/10 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">By teacher</h3>
              <span className="text-xs text-zinc-500">Click a teacher to see only their classes</span>
            </div>
            <div className="overflow-x-auto max-h-96">
              <table className="w-full text-sm">
                <thead className="text-[11px] uppercase tracking-wide text-zinc-500 sticky top-0 bg-[#0e0e12]">
                  <tr>
                    <th className="text-left font-semibold px-5 py-2.5">Teacher</th>
                    <th className="text-left font-semibold px-3 py-2.5 w-56">Done</th>
                    <th className="text-right font-semibold px-3 py-2.5">Attendance pending</th>
                    <th className="text-right font-semibold px-5 py-2.5">Report pending</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {data.teachers.length === 0 && (
                    <tr><td colSpan={4}><Empty text="No classes on this day." /></td></tr>
                  )}
                  {data.teachers.map((t) => {
                    const selected = teacher !== undefined && teacher === t.teacher_id;
                    const done = Math.max(0, t.finished - Math.max(t.attendance_missing, t.report_missing));
                    return (
                      <tr key={t.teacher_id ?? 0} onClick={() => onTeacher(selected ? undefined : t.teacher_id)}
                        className={`cursor-pointer ${selected ? "bg-[#facc15]/10" : "hover:bg-white/[0.03]"}`}>
                        <td className="px-5 py-2.5">
                          <div className="text-white font-medium">{t.name}</div>
                          {t.phone && <div className="text-xs text-zinc-500">{formatPhone(t.phone)}</div>}
                        </td>
                        <td className="px-3 py-2.5">
                          <div className="flex items-center gap-2">
                            <div className="w-28"><Bar value={done} total={t.finished} tone="emerald" /></div>
                            <span className="text-xs text-zinc-400 whitespace-nowrap">{done}/{t.finished}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right"><Count n={t.attendance_missing} /></td>
                        <td className="px-5 py-2.5 text-right"><Count n={t.report_missing} /></td>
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

function Count({ n }: { n: number }) {
  if (!n) return <span className="text-zinc-600">0</span>;
  return <span className="inline-flex min-w-7 justify-center px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-400 text-xs font-bold">{n}</span>;
}

function Empty({ text }: { text: string }) {
  return <div className="px-5 py-10 text-center text-sm text-zinc-500">{text}</div>;
}

function Initial({ name }: { name: string }) {
  return (
    <span className="w-8 h-8 rounded-full bg-white/5 text-zinc-300 text-xs font-bold inline-flex items-center justify-center shrink-0">
      {(name.trim()[0] || "?").toUpperCase()}
    </span>
  );
}

function StudentList({ rows }: { rows: StudentRow[] }) {
  if (rows.length === 0) return <div data-testid="daily-students"><Empty text="Nobody here." /></div>;
  return (
    <div data-testid="daily-students" className="divide-y divide-white/5">
      {rows.map((r) => (
        <div key={`${r.cls.id}-${r.id}`} className="px-5 py-3 grid gap-3 items-center grid-cols-1 md:grid-cols-[minmax(0,1.3fr)_110px_minmax(0,1.6fr)_minmax(0,1fr)]">
          <div className="flex items-center gap-3 min-w-0">
            <Initial name={r.name} />
            <div className="min-w-0">
              <div className="text-sm text-white font-medium truncate">{r.name}</div>
              <div className="text-xs text-zinc-500 truncate">{r.phone ? formatPhone(r.phone) : "No phone"}{!r.in_batch && " · not in batch now"}</div>
            </div>
          </div>
          <div>
            <StatusChip status={r.status} />
            {r.minutes > 0 && <div className="text-[11px] text-zinc-500 mt-1">{r.minutes} min</div>}
          </div>
          <div className="min-w-0">
            <div className="text-sm text-zinc-200 truncate">{r.cls.title}</div>
            <div className="text-xs text-zinc-500 truncate">{istTime(r.cls.scheduled_start)} · {r.cls.batch_label || "No batch"} · {r.cls.course_title}</div>
          </div>
          <div className="min-w-0">
            <div className="text-sm text-zinc-300 truncate">{r.cls.teacher_name || "No teacher"}</div>
            <div className="text-xs text-zinc-500 truncate">{formatPhone(r.cls.teacher_phone)}</div>
          </div>
        </div>
      ))}
    </div>
  );
}

function ClassRow({ c, open, onToggle }: { c: DailyClass; open: boolean; onToggle: () => void }) {
  const due = c.state === "finished";
  const present = c.counts.present + c.counts.late;
  return (
    <Fragment>
      <div role="button" tabIndex={0} onClick={onToggle} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle(); } }}
        data-testid={`daily-class-${c.id}`}
        className={`px-5 py-3.5 grid gap-x-4 gap-y-2 items-center cursor-pointer grid-cols-[72px_minmax(0,1fr)] lg:grid-cols-[72px_minmax(0,1.25fr)_minmax(0,1fr)_minmax(0,0.9fr)_auto_16px] ${open ? "bg-white/[0.03]" : "hover:bg-white/[0.02]"}`}>
        <div>
          <div className="text-sm font-semibold text-white whitespace-nowrap">{istTime(c.scheduled_start)}</div>
          <div className="text-[11px] text-zinc-500 whitespace-nowrap">{c.duration_minutes || 60} min</div>
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold text-white truncate">{c.title}</span>
            {!due && <span className="text-[10px] font-semibold uppercase tracking-wide text-zinc-400 bg-white/5 rounded px-1.5 py-0.5 whitespace-nowrap">{classStateLabel(c.state)}</span>}
          </div>
          <div className="text-xs text-zinc-500 truncate">{c.batch_label || "No batch"} · {c.course_title}</div>
          {(c.not_held_reason || c.excuse_reason) && <div className="text-xs text-zinc-400 truncate">{c.not_held_reason || c.excuse_reason}</div>}
        </div>
        <div className="min-w-0 col-start-2 lg:col-start-auto">
          <div className="text-sm text-zinc-200 truncate">{c.teacher_name || "No teacher"}</div>
          <div className="text-xs text-zinc-500 truncate">
            {formatPhone(c.teacher_phone)}{c.mentor_name && `${c.teacher_phone ? " · " : ""}Mentor: ${c.mentor_name}`}
          </div>
        </div>
        <div className="min-w-0 col-start-2 lg:col-start-auto text-xs">
          {due ? (
            <>
              <div className="text-zinc-200 font-medium">{plural(c.counts.students, "student")}</div>
              <div className="text-zinc-500 whitespace-nowrap">
                <span className={present ? "text-emerald-400" : ""}>{present} present</span>
                {c.counts.absent > 0 && <> · <span className="text-red-400">{c.counts.absent} absent</span></>}
                {c.counts.not_verified > 0 && <> · {c.counts.not_verified} not verified</>}
              </div>
            </>
          ) : <span className="text-zinc-500">{c.state === "upcoming" || c.state === "live" ? "Not finished yet" : "—"}</span>}
        </div>
        <div className="flex flex-wrap gap-1.5 col-start-2 lg:col-start-auto">
          {due && (
            <>
              <DutyPill ok={c.attendance_added} label="Attendance" title={c.attendance_added ? `By ${c.attendance_by || "teacher"} · ${istDateTime(c.attendance_at)}` : "The teacher has not added attendance"} />
              <DutyPill ok={c.report_added} label="Report" title={c.report_added ? `By ${c.report_by || "teacher"} · ${istDateTime(c.report_at)}` : "The teacher has not added the class report"} />
              <DutyPill ok={c.has_recording} label="Recording" />
            </>
          )}
        </div>
        <ChevronDown className={`hidden lg:block w-4 h-4 text-zinc-500 transition-transform ${open ? "rotate-180" : ""}`} />
      </div>
      {open && (
        <div className="px-5 pb-4 bg-white/[0.03]">
          <div className="ml-0 lg:ml-[88px] rounded-xl border border-white/10 bg-black/20 overflow-hidden">
            <div className="px-4 py-2 text-xs text-zinc-400 border-b border-white/5 flex flex-wrap gap-x-4 gap-y-1">
              <span>{istTime(c.scheduled_start)} – {istTime(classEnd(c))}</span>
              {c.attendance_added && <span>Attendance by {c.attendance_by || "teacher"}, {istDateTime(c.attendance_at)}</span>}
              {c.report_added && <span>Report by {c.report_by || "teacher"}, {istDateTime(c.report_at)}</span>}
            </div>
            {c.students.length === 0 ? (
              <div className="px-4 py-3 text-xs text-zinc-500">{due ? "No students in this batch." : "Student results appear after the class ends."}</div>
            ) : (
              <table className="w-full text-xs" data-testid={`daily-class-students-${c.id}`}>
                <thead className="text-zinc-500 uppercase tracking-wide text-[10px]">
                  <tr>
                    <th className="text-left font-semibold px-4 py-2">Student</th>
                    <th className="text-left font-semibold px-3 py-2">Phone</th>
                    <th className="text-left font-semibold px-3 py-2">Status</th>
                    <th className="text-left font-semibold px-3 py-2">Minutes</th>
                    <th className="text-left font-semibold px-4 py-2">Marked by</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {c.students.map((st) => (
                    <tr key={st.id}>
                      <td className="px-4 py-2 text-zinc-100">{st.name}{!st.in_batch && <span className="text-zinc-500"> · not in batch now</span>}</td>
                      <td className="px-3 py-2 text-zinc-400 whitespace-nowrap">{st.phone ? formatPhone(st.phone) : "—"}</td>
                      <td className="px-3 py-2"><StatusChip status={st.status} /></td>
                      <td className="px-3 py-2 text-zinc-400">{st.minutes || 0}</td>
                      <td className="px-4 py-2 text-zinc-400">{st.by_teacher ? "Teacher / admin" : st.status === "NOT_VERIFIED" ? "—" : "Zoom"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </Fragment>
  );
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

  // Bring the list for the chosen card (or teacher) into view.
  const showDetails = () => {
    window.requestAnimationFrame(() => detailsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }));
  };

  return (
    <DailyCheckView
      date={date}
      today={data?.today || todayInIndia()}
      data={data}
      loading={loading}
      error={error}
      card={card}
      teacher={teacher}
      query={query}
      open={open}
      detailsRef={detailsRef}
      onPickDate={(d) => {
        if (!d || d === date) return;
        setOpen(null);
        setTeacher(undefined);
        setLoading(true);
        setDate(d);
      }}
      onRefresh={() => {
        setLoading(true);
        load(date);
      }}
      onCard={(c) => {
        setCard(c);
        setOpen(null);
        showDetails();
      }}
      onTeacher={(t) => {
        setTeacher(t);
        setOpen(null);
        showDetails();
      }}
      onQuery={setQuery}
      onToggle={(id) => setOpen(open === id ? null : id)}
    />
  );
}
