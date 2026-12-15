"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import {
  AlertCircle,
  BookOpen,
  CalendarDays,
  Check,
  ClipboardList,
  Eye,
  FileText,
  Flame,
  GraduationCap,
  Loader2,
  Lock,
  Meh,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Target,
  ThumbsUp,
  TriangleAlert,
  UserCheck,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

/** The live class the report belongs to (fields from the live class API). */
export type ReportClass = {
  id: number;
  title?: string | null;
  scheduled_start?: string | null;
  course_title?: string | null;
  batch_name?: string | null;
  instructor?: number | null;
  substitute_instructor?: number | null;
  instructor_name?: string | null;
  batch_mentor_id?: number | null;
  batch_mentor_name?: string | null;
};

export type ReportViewer = {
  id?: number | null;
  is_superuser?: boolean;
  is_staff?: boolean;
  is_teacher?: boolean;
} | null;

export type Engagement = "EXCELLENT" | "GOOD" | "AVERAGE" | "NEEDS_IMPROVEMENT";

export const ENGAGEMENT_LEVELS: {
  value: Engagement;
  label: string;
  hint: string;
  icon: LucideIcon;
  on: string;
  iconOn: string;
}[] = [
  { value: "EXCELLENT", label: "Excellent", hint: "Very active and responsive", icon: Flame, on: "border-emerald-500/50 bg-emerald-500/10", iconOn: "text-emerald-400" },
  { value: "GOOD", label: "Good", hint: "Attentive, joined in", icon: ThumbsUp, on: "border-sky-500/50 bg-sky-500/10", iconOn: "text-sky-400" },
  { value: "AVERAGE", label: "Average", hint: "Some participation", icon: Meh, on: "border-amber-500/50 bg-amber-500/10", iconOn: "text-amber-400" },
  { value: "NEEDS_IMPROVEMENT", label: "Needs work", hint: "Low focus, needs practice", icon: TriangleAlert, on: "border-rose-500/50 bg-rose-500/10", iconOn: "text-rose-400" },
];

type ReportFields = {
  topics_covered: string;
  student_engagement: Engagement;
  engagement_notes: string;
  areas_of_improvement: string;
  homework_instructions: string;
  mentor_feedback: string;
  is_visible_to_students: boolean;
};

/** The teacher's part (saved through /report/); the rest is the mentor's review. */
const TEACHER_FIELDS = ["topics_covered", "student_engagement", "engagement_notes", "areas_of_improvement", "homework_instructions"] as const;

const BLANK: ReportFields = {
  topics_covered: "",
  student_engagement: "GOOD",
  engagement_notes: "",
  areas_of_improvement: "",
  homework_instructions: "",
  mentor_feedback: "",
  is_visible_to_students: false,
};

type SavedReport = {
  exists: boolean;
  fields: ReportFields;
  teacherName: string | null;
  updatedAt: string | null;
  sharedBy: string | null;
};

const NO_REPORT: SavedReport = { exists: false, fields: BLANK, teacherName: null, updatedAt: null, sharedBy: null };

type ServerReport = {
  topics_covered?: string | null;
  student_engagement?: string | null;
  engagement_notes?: string | null;
  areas_of_improvement?: string | null;
  homework_instructions?: string | null;
  mentor_feedback?: string | null;
  is_visible_to_students?: boolean | null;
  teacher_name?: string | null;
  updated_at?: string | null;
  visible_to_students_toggled_by_name?: string | null;
};

const isEngagement = (v: unknown): v is Engagement => ENGAGEMENT_LEVELS.some((l) => l.value === v);

function fromServer(data: ServerReport): SavedReport {
  return {
    exists: true,
    fields: {
      topics_covered: data.topics_covered || "",
      student_engagement: isEngagement(data.student_engagement) ? data.student_engagement : "GOOD",
      engagement_notes: data.engagement_notes || "",
      areas_of_improvement: data.areas_of_improvement || "",
      homework_instructions: data.homework_instructions || "",
      mentor_feedback: data.mentor_feedback || "",
      is_visible_to_students: !!data.is_visible_to_students,
    },
    teacherName: data.teacher_name || null,
    updatedAt: data.updated_at || null,
    sharedBy: data.visible_to_students_toggled_by_name || null,
  };
}

/**
 * Who may change what. The server has the final say: admins and the class's
 * teachers write the report; admins and the batch's mentor review and share it.
 */
export function reportAccess(viewer: ReportViewer, lc: ReportClass) {
  const admin = !!(viewer?.is_superuser || viewer?.is_staff);
  const id = viewer?.id ?? null;
  const mentor = id != null && lc.batch_mentor_id === id;
  const teaches = id != null && (lc.instructor === id || lc.substitute_instructor === id);
  return {
    canWrite: !viewer || admin || teaches || (!!viewer.is_teacher && !mentor),
    canReview: admin || mentor,
  };
}

const classWhen = (iso?: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const time = d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
  return `${day}, ${time}`;
};

const updatedWhen = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
};

/** The server's own words for a failed request, when it sent any. */
async function problemOf(res: Response, fallback: string) {
  const body = await res.json().catch(() => null);
  const pick = (v: unknown) => (Array.isArray(v) ? v[0] : v);
  const text = body && typeof body === "object" ? pick(body.detail) || pick(body.error) || pick(body.topics_covered) : "";
  return {
    message: typeof text === "string" && text ? text : fallback,
    aboutTopics: !!(body && typeof body === "object" && body.topics_covered),
  };
}

function savedMessage(before: SavedReport, after: SavedReport, canReview: boolean) {
  const shared = after.fields.is_visible_to_students;
  if (shared && !before.fields.is_visible_to_students) return "Class report saved and shared with the batch's students.";
  if (!shared && before.fields.is_visible_to_students) return "Class report saved. Students can no longer see it.";
  if (!before.exists) {
    return canReview
      ? "Class report saved. It stays private until you share it with students."
      : "Class report saved. A mentor or admin will review it and share it with students.";
  }
  return "Class report saved.";
}

const fieldCls =
  "w-full px-3.5 py-2.5 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white leading-relaxed placeholder:text-zinc-600 " +
  "resize-y [field-sizing:content] max-h-[45vh] transition-colors focus:outline-none focus:border-[#facc15]/70 focus:ring-2 focus:ring-[#facc15]/15 disabled:opacity-60";

export default function ClassReportModal({
  fetcher,
  liveClass,
  viewer,
  onClose,
  onSaved,
}: {
  fetcher: Fetcher;
  liveClass: ReportClass;
  viewer: ReportViewer;
  onClose: () => void;
  /** Called after everything was saved; the page closes the form and shows the message. */
  onSaved: (message: string) => void;
}) {
  const titleId = useId();
  const topicsErrorId = useId();
  const notesId = useId();
  const areasId = useId();
  const homeworkId = useId();
  const feedbackId = useId();
  const shareNoteId = useId();
  const topicsRef = useRef<HTMLTextAreaElement>(null);
  // The page passes a new fetch function on every render; keep the latest.
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  }, [fetcher]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const { canWrite, canReview } = reportAccess(viewer, liveClass);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saved, setSaved] = useState<SavedReport>(NO_REPORT);
  const [form, setForm] = useState<ReportFields>(BLANK);
  const [saving, setSaving] = useState(false);
  const [topicsError, setTopicsError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetcherRef.current(`/api/courses/live-classes/${liveClass.id}/report/`);
        if (cancelled) return;
        if (res.status === 404) {
          // Nothing written yet.
          setSaved(NO_REPORT);
          setForm(BLANK);
          setPhase("ready");
          return;
        }
        if (!res.ok) {
          const { message } = await problemOf(res, "Could not open this class report.");
          if (cancelled) return;
          setLoadError(message);
          setPhase("failed");
          return;
        }
        const report = fromServer(await res.json());
        if (cancelled) return;
        setSaved(report);
        setForm(report.fields);
        setPhase("ready");
      } catch {
        if (cancelled) return;
        setLoadError("Could not reach the server. Check your connection and try again.");
        setPhase("failed");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [liveClass.id, attempt]);

  // A new report starts with the cursor in the first box.
  useEffect(() => {
    if (phase === "ready" && canWrite && !saved.exists) topicsRef.current?.focus();
  }, [phase, canWrite, saved.exists]);

  const teacherDirty = canWrite && TEACHER_FIELDS.some((k) => form[k] !== saved.fields[k]);
  const reviewDirty =
    canReview &&
    (form.mentor_feedback !== saved.fields.mentor_feedback || form.is_visible_to_students !== saved.fields.is_visible_to_students);
  const dirty = phase === "ready" && (teacherDirty || reviewDirty);
  const showSave = phase === "ready" && (canWrite || (canReview && saved.exists));
  const canSave = showSave && !saving && (saved.exists ? dirty : canWrite);

  const update = (patch: Partial<ReportFields>) => {
    setForm((f) => ({ ...f, ...patch }));
    setSaveError("");
    setConfirmDiscard(false);
    if ("topics_covered" in patch && patch.topics_covered?.trim()) setTopicsError("");
  };

  const requestClose = useCallback(() => {
    if (saving) return;
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [saving, dirty, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (confirmDiscard) setConfirmDiscard(false);
      else requestClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmDiscard, requestClose]);

  const save = async () => {
    if (!canSave) return;
    const writeTeacherPart = canWrite && (!saved.exists || teacherDirty);
    if (writeTeacherPart && !form.topics_covered.trim()) {
      setTopicsError("Write what was covered in this class.");
      topicsRef.current?.focus();
      return;
    }
    setSaving(true);
    setSaveError("");
    setTopicsError("");
    setConfirmDiscard(false);
    const before = saved;
    let current = saved;
    const json = { "Content-Type": "application/json" };
    try {
      if (writeTeacherPart) {
        const res = await fetcherRef.current(`/api/courses/live-classes/${liveClass.id}/report/`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({
            topics_covered: form.topics_covered.trim(),
            student_engagement: form.student_engagement,
            engagement_notes: form.engagement_notes.trim(),
            areas_of_improvement: form.areas_of_improvement.trim(),
            homework_instructions: form.homework_instructions.trim(),
          }),
        });
        if (!res.ok) {
          const { message, aboutTopics } = await problemOf(res, "Could not save the report. Please try again.");
          if (aboutTopics) setTopicsError(message);
          setSaveError(message);
          return;
        }
        current = fromServer(await res.json());
      }

      const feedback = form.mentor_feedback.trim();
      const reviewChanged =
        canReview &&
        (form.is_visible_to_students !== current.fields.is_visible_to_students || feedback !== current.fields.mentor_feedback.trim());
      if (reviewChanged) {
        const res = await fetcherRef.current(`/api/courses/live-classes/${liveClass.id}/toggle-report-visibility/`, {
          method: "POST",
          headers: json,
          body: JSON.stringify({ is_visible_to_students: form.is_visible_to_students, mentor_feedback: feedback }),
        });
        if (!res.ok) {
          const { message } = await problemOf(res, "Could not update the mentor review.");
          if (writeTeacherPart) {
            // The teacher's part is in; keep the unsaved review so it can be retried.
            const kept = current;
            setSaved(kept);
            setForm((f) => ({ ...kept.fields, mentor_feedback: f.mentor_feedback, is_visible_to_students: f.is_visible_to_students }));
            setSaveError(`The report was saved, but the mentor review was not: ${message}`);
          } else {
            setSaveError(message);
          }
          return;
        }
        current = fromServer(await res.json());
      }
      onSaved(savedMessage(before, current, canReview));
    } catch {
      if (alive.current) setSaveError("Could not reach the server. Your text is still here, so please try again.");
    } finally {
      if (alive.current) setSaving(false);
    }
  };

  const status = !saved.exists ? "new" : saved.fields.is_visible_to_students ? "shared" : "review";
  const when = classWhen(liveClass.scheduled_start);
  const lastUpdate = updatedWhen(saved.updatedAt);
  const noReportForMentor = phase === "ready" && !saved.exists && !canWrite;

  const renderStatus = () => {
    if (phase !== "ready") return null;
    const [label, cls, Icon] =
      status === "shared"
        ? ["Shared with students", "bg-emerald-500/10 text-emerald-400 border-emerald-500/25", Eye]
        : status === "review"
          ? ["Private · in review", "bg-purple-500/10 text-purple-300 border-purple-500/25", Lock]
          : ["Not written yet", "bg-white/5 text-zinc-300 border-white/10", FileText];
    return (
      <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-semibold ${cls}`}>
        <Icon className="w-3 h-3" aria-hidden="true" /> {label}
      </span>
    );
  };

  const renderVisibility = () => {
    if (phase !== "ready" || noReportForMentor) return null;
    const on = form.is_visible_to_students;
    const wasOn = saved.fields.is_visible_to_students;
    if (canReview) {
      const note =
        on === wasOn
          ? on
            ? `Students in this batch can see it${saved.sharedBy ? ` · shared by ${saved.sharedBy}` : ""}`
            : "Only mentors and admins can see it"
          : on
            ? "Students will see it once you save"
            : "Students won't see it once you save";
      return (
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Share with students"
          aria-describedby={shareNoteId}
          disabled={saving}
          onClick={() => update({ is_visible_to_students: !on })}
          className="flex items-center gap-3 text-left rounded-xl -ml-2 px-2 py-1.5 hover:bg-white/5 transition-colors disabled:opacity-60 max-w-full"
        >
          <span
            aria-hidden="true"
            className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors ${
              on ? "bg-emerald-500/80 border-emerald-400/50" : "bg-zinc-700 border-white/10"
            }`}
          >
            <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-medium text-white">Share with students</span>
            <span id={shareNoteId} className={`block text-xs truncate ${on !== wasOn ? "text-[#facc15]" : "text-zinc-500"}`}>
              {note}
            </span>
          </span>
        </button>
      );
    }
    return (
      <p className="flex items-center gap-2 text-xs text-zinc-400">
        {wasOn ? (
          <Eye className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
        ) : (
          <Lock className="w-3.5 h-3.5 text-purple-300 shrink-0" aria-hidden="true" />
        )}
        {wasOn
          ? `Shared with students${saved.sharedBy ? ` by ${saved.sharedBy}` : ""}`
          : "Private until a mentor or admin shares it with students"}
      </p>
    );
  };

  const renderBody = () => {
    if (phase === "loading") {
      return (
        <div role="status" className="space-y-7 animate-pulse">
          <span className="sr-only">Loading class report…</span>
          {[104, 76, 88].map((h, i) => (
            <div key={i} className="space-y-3">
              <div className="h-3.5 w-44 rounded bg-white/10" />
              <div className="rounded-xl bg-white/5" style={{ height: h }} />
            </div>
          ))}
        </div>
      );
    }
    if (phase === "failed") {
      return (
        <div className="py-10 text-center">
          <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-3" aria-hidden="true" />
          <p className="text-white font-semibold">Couldn&apos;t open the report</p>
          <p className="text-sm text-zinc-400 mt-1">{loadError}</p>
          <button
            type="button"
            onClick={() => {
              setPhase("loading");
              setAttempt((n) => n + 1);
            }}
            className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-xl border border-white/10 text-sm text-zinc-200 hover:bg-white/5"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" /> Try again
          </button>
        </div>
      );
    }
    if (noReportForMentor) {
      return (
        <div className="py-10 text-center">
          <span className="mx-auto mb-3 w-12 h-12 rounded-2xl bg-white/5 flex items-center justify-center">
            <ClipboardList className="w-6 h-6 text-zinc-400" aria-hidden="true" />
          </span>
          <p className="text-white font-semibold">No report yet</p>
          <p className="text-sm text-zinc-400 mt-1 max-w-sm mx-auto">
            {liveClass.instructor_name ? `${liveClass.instructor_name} hasn't` : "The teacher hasn't"} written the report for this
            class yet. You can review and share it once it&apos;s in.
          </p>
        </div>
      );
    }

    return (
      <div className="space-y-7">
        <Section icon={BookOpen} title="What was covered" required={canWrite} hint={canWrite ? "Topics, items and techniques taught in this class." : undefined}>
          {canWrite ? (
            <>
              <textarea
                ref={topicsRef}
                aria-label="What was covered"
                aria-required="true"
                aria-invalid={topicsError ? true : undefined}
                aria-describedby={topicsError ? topicsErrorId : undefined}
                rows={4}
                value={form.topics_covered}
                disabled={saving}
                onChange={(e) => update({ topics_covered: e.target.value })}
                placeholder="e.g. Alarippu in Tisra Ekam, Aramandi practice, Adavus 1–3 at three speeds"
                className={`${fieldCls} min-h-[6.5rem] ${topicsError ? "border-red-500/60 focus:border-red-500/70 focus:ring-red-500/15" : ""}`}
              />
              {topicsError && (
                <p id={topicsErrorId} className="mt-1.5 text-xs text-red-400 flex items-center gap-1.5">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {topicsError}
                </p>
              )}
            </>
          ) : (
            <ReadText text={saved.fields.topics_covered} />
          )}
        </Section>

        <Section icon={Sparkles} title="How engaged were the students?">
          {canWrite ? (
            <EngagementPicker value={form.student_engagement} disabled={saving} onChange={(v) => update({ student_engagement: v })} />
          ) : (
            <EngagementBadge value={saved.fields.student_engagement} />
          )}
          <div className="mt-4">
            <FieldLabel htmlFor={canWrite ? notesId : undefined} optional={canWrite}>
              Observations
            </FieldLabel>
            {canWrite ? (
              <textarea
                id={notesId}
                rows={3}
                value={form.engagement_notes}
                disabled={saving}
                onChange={(e) => update({ engagement_notes: e.target.value })}
                placeholder="e.g. Most kept the rhythm well; two students found the transitions hard."
                className={`${fieldCls} min-h-[5rem]`}
              />
            ) : (
              <ReadText text={saved.fields.engagement_notes} />
            )}
          </div>
        </Section>

        <Section icon={Target} title="What students should work on">
          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <FieldLabel htmlFor={canWrite ? areasId : undefined} optional={canWrite}>
                Areas to improve
              </FieldLabel>
              {canWrite ? (
                <textarea
                  id={areasId}
                  rows={3}
                  value={form.areas_of_improvement}
                  disabled={saving}
                  onChange={(e) => update({ areas_of_improvement: e.target.value })}
                  placeholder="e.g. Knee depth in Aramandi, firm hand mudras"
                  className={`${fieldCls} min-h-[5rem]`}
                />
              ) : (
                <ReadText text={saved.fields.areas_of_improvement} />
              )}
            </div>
            <div>
              <FieldLabel htmlFor={canWrite ? homeworkId : undefined} optional={canWrite}>
                Practice before the next class
              </FieldLabel>
              {canWrite ? (
                <textarea
                  id={homeworkId}
                  rows={3}
                  value={form.homework_instructions}
                  disabled={saving}
                  onChange={(e) => update({ homework_instructions: e.target.value })}
                  placeholder="e.g. Tattu Adavu 1–4 with a metronome, 15 minutes a day"
                  className={`${fieldCls} min-h-[5rem]`}
                />
              ) : (
                <ReadText text={saved.fields.homework_instructions} />
              )}
            </div>
          </div>
        </Section>

        {(canReview || saved.fields.mentor_feedback.trim()) && (
          <div className="rounded-2xl border border-[#facc15]/15 bg-[#facc15]/[0.03] p-4 -mx-1 sm:mx-0">
            <Section
              icon={MessageSquare}
              title="Mentor feedback"
              hint={canReview ? "Optional. Students see it with the report once it's shared." : undefined}
              accent
            >
              {canReview ? (
                <textarea
                  id={feedbackId}
                  aria-label="Mentor feedback"
                  rows={3}
                  value={form.mentor_feedback}
                  disabled={saving}
                  onChange={(e) => update({ mentor_feedback: e.target.value })}
                  placeholder="e.g. Good progress on Adavus. Keep the practice routine going."
                  className={`${fieldCls} min-h-[5rem]`}
                />
              ) : (
                <ReadText text={saved.fields.mentor_feedback} />
              )}
            </Section>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-4"
      onMouseDown={(e) => {
        // Only a press on the backdrop itself; a text selection that ends outside the form must not close it.
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        initial={{ opacity: 0, y: 8, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.16 }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void save();
          }
        }}
        className="w-full max-w-3xl max-h-[92vh] flex flex-col bg-zinc-900 border border-white/10 rounded-2xl shadow-2xl shadow-black/50 overflow-hidden"
      >
        <div className="px-5 sm:px-6 pt-5 pb-4 border-b border-white/5 flex items-start gap-3.5">
          <span className="w-10 h-10 rounded-xl bg-[#facc15]/10 text-[#facc15] flex items-center justify-center shrink-0">
            <FileText className="w-5 h-5" aria-hidden="true" />
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Class report</span>
              {renderStatus()}
            </div>
            <h2 id={titleId} className="mt-1 text-lg font-bold text-white leading-snug line-clamp-2 break-words">
              {liveClass.title || "Untitled class"}
            </h2>
            <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-zinc-400">
              {when && <Meta icon={CalendarDays}>{when}</Meta>}
              {liveClass.course_title && <Meta icon={BookOpen}>{liveClass.course_title}</Meta>}
              {liveClass.batch_name && <Meta icon={Users}>{liveClass.batch_name}</Meta>}
              {liveClass.instructor_name && (
                <Meta icon={GraduationCap} label="Teacher">
                  {liveClass.instructor_name}
                </Meta>
              )}
              {liveClass.batch_mentor_name && (
                <Meta icon={UserCheck} label="Mentor">
                  {liveClass.batch_mentor_name}
                </Meta>
              )}
            </ul>
            {phase === "ready" && saved.exists && (saved.teacherName || lastUpdate) && (
              <p className="mt-2 text-[11px] text-zinc-500">
                {saved.teacherName ? `Written by ${saved.teacherName}` : "Written"}
                {lastUpdate ? ` · last updated ${lastUpdate}` : ""}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={requestClose}
            disabled={saving}
            aria-label="Close"
            className="p-1.5 -mr-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5 disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 sm:px-6 py-5">{renderBody()}</div>

        {saveError && (
          <p role="alert" className="mx-5 sm:mx-6 mb-3 text-xs text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2 flex items-start gap-2">
            <AlertCircle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden="true" /> <span>{saveError}</span>
          </p>
        )}

        <div className="px-5 sm:px-6 py-3.5 border-t border-white/5 bg-zinc-950/40">
          {confirmDiscard ? (
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <p className="flex-1 flex items-center gap-2 text-sm text-zinc-200">
                <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" aria-hidden="true" />
                You have unsaved changes. Close without saving?
              </p>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  autoFocus
                  onClick={() => setConfirmDiscard(false)}
                  className="px-4 py-2 rounded-xl text-sm font-medium text-zinc-200 border border-white/10 hover:bg-white/5"
                >
                  Keep editing
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-xl text-sm font-semibold text-red-300 border border-red-500/30 bg-red-500/10 hover:bg-red-500/20"
                >
                  Discard changes
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <div className="flex-1 min-w-0">{renderVisibility()}</div>
              <div className="flex justify-end gap-2 shrink-0">
                <button
                  type="button"
                  onClick={requestClose}
                  disabled={saving}
                  className="px-4 py-2 rounded-xl text-sm text-zinc-300 hover:text-white hover:bg-white/5 disabled:opacity-40"
                >
                  {dirty ? "Cancel" : "Close"}
                </button>
                {showSave && (
                  <button
                    type="button"
                    onClick={() => void save()}
                    disabled={!canSave}
                    title="Save (Ctrl + Enter)"
                    className="px-5 py-2 rounded-xl bg-[#facc15] hover:bg-yellow-400 text-black text-sm font-bold flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Check className="w-4 h-4" aria-hidden="true" />}
                    {saving ? "Saving…" : saved.exists ? "Save changes" : "Save report"}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}

function Meta({ icon: Icon, label, children }: { icon: LucideIcon; label?: string; children: ReactNode }) {
  return (
    <li className="inline-flex items-center gap-1.5 min-w-0">
      <Icon className="w-3.5 h-3.5 text-zinc-500 shrink-0" aria-hidden="true" />
      {label && <span className="text-zinc-500">{label}:</span>}
      <span className="text-zinc-300 truncate">{children}</span>
    </li>
  );
}

function Section({
  icon: Icon,
  title,
  hint,
  required,
  accent,
  children,
}: {
  icon: LucideIcon;
  title: string;
  hint?: string;
  required?: boolean;
  accent?: boolean;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <div className="flex items-start gap-3 mb-3">
        <span
          className={`mt-px w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
            accent ? "bg-[#facc15]/10 text-[#facc15]" : "bg-white/5 text-zinc-300"
          }`}
        >
          <Icon className="w-3.5 h-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 id={headingId} className="text-sm font-semibold text-white flex items-center gap-2 flex-wrap">
            {title}
            {required && (
              <span className="text-[10px] font-semibold uppercase tracking-wide text-[#facc15] bg-[#facc15]/10 rounded px-1.5 py-0.5">
                Required
              </span>
            )}
          </h3>
          {hint && <p className="text-xs text-zinc-500 mt-0.5">{hint}</p>}
        </div>
      </div>
      <div className="sm:pl-10">{children}</div>
    </section>
  );
}

function FieldLabel({ htmlFor, optional, children }: { htmlFor?: string; optional?: boolean; children: ReactNode }) {
  const cls = "block mb-1.5 text-[13px] font-medium text-zinc-300";
  const extra = optional ? <span className="ml-1.5 text-xs font-normal text-zinc-500">optional</span> : null;
  return htmlFor ? (
    <label htmlFor={htmlFor} className={cls}>
      {children}
      {extra}
    </label>
  ) : (
    <p className={cls}>{children}</p>
  );
}

function ReadText({ text }: { text: string }) {
  return text.trim() ? (
    <p className="text-sm text-zinc-200 leading-relaxed whitespace-pre-wrap break-words">{text}</p>
  ) : (
    <p className="text-sm text-zinc-500 italic">Not filled in</p>
  );
}

function EngagementBadge({ value }: { value: Engagement }) {
  const level = ENGAGEMENT_LEVELS.find((l) => l.value === value) ?? ENGAGEMENT_LEVELS[1];
  const Icon = level.icon;
  return (
    <span className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-sm font-semibold text-white ${level.on}`}>
      <Icon className={`w-4 h-4 ${level.iconOn}`} aria-hidden="true" /> {level.label}
      <span className="font-normal text-xs text-zinc-400">· {level.hint}</span>
    </span>
  );
}

function EngagementPicker({ value, disabled, onChange }: { value: Engagement; disabled?: boolean; onChange: (v: Engagement) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const index = Math.max(0, ENGAGEMENT_LEVELS.findIndex((l) => l.value === value));
  const move = (to: number) => {
    const n = ENGAGEMENT_LEVELS.length;
    const next = (to + n) % n;
    onChange(ENGAGEMENT_LEVELS[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label="Student engagement"
      className="grid grid-cols-2 sm:grid-cols-4 gap-2"
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          e.preventDefault();
          move(index + 1);
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          e.preventDefault();
          move(index - 1);
        }
      }}
    >
      {ENGAGEMENT_LEVELS.map((level, i) => {
        const on = i === index;
        const Icon = level.icon;
        return (
          <button
            key={level.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(level.value)}
            className={`text-left rounded-xl border px-3 py-2.5 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#facc15]/40 disabled:opacity-60 ${
              on ? level.on : "border-white/10 hover:border-white/20 hover:bg-white/[0.03]"
            }`}
          >
            <span className="flex items-center gap-2">
              <Icon className={`w-4 h-4 shrink-0 ${on ? level.iconOn : "text-zinc-500"}`} aria-hidden="true" />
              <span className={`text-sm font-semibold ${on ? "text-white" : "text-zinc-300"}`}>{level.label}</span>
              {on && <Check className={`w-3.5 h-3.5 ml-auto shrink-0 ${level.iconOn}`} aria-hidden="true" />}
            </span>
            <span className="block mt-1 text-[11px] leading-snug text-zinc-500">{level.hint}</span>
          </button>
        );
      })}
    </div>
  );
}
