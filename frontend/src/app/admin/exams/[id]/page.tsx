"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Award, Copy, EyeOff, Send, Square, Trash2 } from "lucide-react";
import ExamForm from "@/components/exams/ExamForm";
import type { MarksChanges } from "@/components/exams/PracticalMarks";
import QuestionsTab from "@/components/exams/QuestionsTab";
import StudentsTab from "@/components/exams/StudentsTab";
import {
  cardCls,
  ConfirmModal,
  dangerBtn,
  errorMessage,
  KindPill,
  LoadProblem,
  NoticeLine,
  PhasePill,
  Pill,
  primaryBtn,
  secondaryBtn,
  Spinner,
  useLeaveWarning,
} from "@/components/exams/ui";
import { examFacts, fmtRange, fmtWhen, plural } from "@/lib/exams";
import { deleteExam, examAction, getExam, type ExamAction, type TeacherExamDetail } from "@/lib/examsApi";

type Tab = "questions" | "students" | "settings";
type Ask = ExamAction | "delete";

export default function TeacherExamPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = Number(params.id);
  const [exam, setExam] = useState<TeacherExamDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [chosenTab, setChosenTab] = useState<Tab | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [askError, setAskError] = useState("");
  const [marks, setMarks] = useState<MarksChanges>({});
  const unsaved = Object.keys(marks).length > 0;
  useLeaveWarning(unsaved);

  const load = useCallback(async () => {
    try {
      setExam(await getExam(id));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state changes after the reply
    void load();
  }, [load]);

  // Upcoming turns into open, open into finished, and papers come in, while the page is on screen.
  const moving =
    exam?.phase === "UPCOMING" || exam?.phase === "OPEN" || Boolean(exam && exam.started_count > exam.handed_in_count);
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 30_000);
    return () => clearInterval(timer);
  }, [moving, load]);

  if (!exam) {
    return error ? (
      <LoadProblem error={error} onRetry={load} signIn="/admin/login" />
    ) : (
      <Spinner label="Loading exam..." />
    );
  }

  const practical = exam.kind === "PRACTICAL";
  const draft = exam.status === "DRAFT";
  const tabs: { value: Tab; label: string }[] = [
    ...(practical ? [] : [{ value: "questions" as const, label: `Questions (${exam.question_count})` }]),
    { value: "students", label: practical ? "Students and marks" : `Students and marks (${exam.student_count})` },
    { value: "settings", label: "Settings" },
  ];
  // Where the teacher's next step is: questions first, then the marks.
  const tab = chosenTab ?? (practical ? (draft ? "settings" : "students") : draft || exam.phase === "UPCOMING" ? "questions" : "students");

  const open = (what: Ask) => {
    setAskError("");
    setAsk(what);
  };

  const confirm = async () => {
    if (!ask || busy) return;
    setBusy(true);
    setAskError("");
    try {
      if (ask === "delete") {
        await deleteExam(exam.id);
        router.push("/admin/exams");
        return;
      }
      const next = await examAction(exam.id, ask);
      setAsk(null);
      if (ask === "copy") {
        router.push(`/admin/exams/${next.id}`);
        return;
      }
      setExam(next);
      setChosenTab(null);
    } catch (e) {
      setAskError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const canGiveResults =
    !exam.results_published_at && !exam.instant_results && exam.handed_in_count > 0 && (practical || exam.phase === "ENDED");

  return (
    <div className="pb-20 space-y-6">
      <Link
        href="/admin/exams"
        onClick={(e) => {
          if (unsaved && !window.confirm("Some marks are not saved. Leave without saving them?")) e.preventDefault();
        }}
        className="inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white"
      >
        <ArrowLeft className="w-4 h-4" /> Exams
      </Link>

      <div className={`${cardCls} p-5 sm:p-6`}>
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <PhasePill phase={exam.phase} />
          <KindPill kind={exam.kind} />
          {exam.results_published_at && <Pill className="bg-green-500/10 text-green-400 border-green-500/20">Results given</Pill>}
        </div>
        <h1 className="text-2xl font-bold break-words">{exam.title}</h1>
        <p className="text-sm text-zinc-400 mt-2 break-words">
          {exam.classes.map((c) => c.label).join(", ") || "No class"} ({plural(exam.student_count, "student")})
        </p>
        <p className="text-sm text-zinc-400 mt-1">{fmtRange(exam.starts_at, exam.ends_at)}</p>
        <p className="text-sm text-zinc-500 mt-1">{examFacts(exam)}</p>

        {exam.can_manage && (
          <div className="flex flex-wrap gap-2 mt-5">
            {draft && (
              <button type="button" className={primaryBtn} onClick={() => open("publish")}>
                <Send className="w-4 h-4" /> Publish
              </button>
            )}
            {exam.phase === "OPEN" && !practical && (
              <button type="button" className={dangerBtn} onClick={() => open("end")}>
                <Square className="w-4 h-4" /> End now
              </button>
            )}
            {canGiveResults && (
              <button type="button" className={primaryBtn} onClick={() => open("publish-results")}>
                <Award className="w-4 h-4" /> Give out results
              </button>
            )}
            {exam.results_published_at && (
              <button type="button" className={secondaryBtn} onClick={() => open("hide-results")}>
                <EyeOff className="w-4 h-4" /> Hide results
              </button>
            )}
            {!draft && exam.started_count === 0 && (
              <button type="button" className={secondaryBtn} onClick={() => open("unpublish")}>
                <EyeOff className="w-4 h-4" /> Hide from students
              </button>
            )}
            <button type="button" className={secondaryBtn} onClick={() => open("copy")}>
              <Copy className="w-4 h-4" /> Copy
            </button>
            {exam.started_count === 0 && (
              <button type="button" className={dangerBtn} onClick={() => open("delete")}>
                <Trash2 className="w-4 h-4" /> Delete
              </button>
            )}
          </div>
        )}
      </div>

      <NoticeLine>{nextStep(exam)}</NoticeLine>

      <div className="flex gap-1 border-b border-white/10 overflow-x-auto no-scrollbar" role="tablist" aria-label="Exam">
        {tabs.map((t) => (
          <button
            key={t.value}
            type="button"
            role="tab"
            aria-selected={tab === t.value}
            onClick={() => setChosenTab(t.value)}
            className={`px-4 py-3 text-sm font-semibold whitespace-nowrap border-b-2 -mb-px transition-colors ${
              tab === t.value ? "border-[#facc15] text-white" : "border-transparent text-zinc-500 hover:text-zinc-300"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "questions" && <QuestionsTab exam={exam} onChange={setExam} />}
      {tab === "students" && <StudentsTab exam={exam} changes={marks} setChanges={setMarks} onChanged={load} />}
      {tab === "settings" && (
        <div className={`${cardCls} p-5 sm:p-6`}>
          <ExamForm kind={exam.kind} exam={exam} onSaved={setExam} />
        </div>
      )}

      {ask && (
        <ConfirmModal
          {...CONFIRM[ask](exam)}
          busy={busy}
          error={askError}
          onConfirm={confirm}
          onClose={() => setAsk(null)}
        />
      )}
    </div>
  );
}

/** One line that says what to do next, or nothing. */
function nextStep(exam: TeacherExamDetail): string {
  const practical = exam.kind === "PRACTICAL";
  if (exam.status === "DRAFT") {
    if (!practical && exam.question_count === 0) return "Students can't see this yet. Add questions, then press Publish.";
    if (!exam.starts_at || (!exam.ends_at && exam.kind !== "MOCK")) return "Set the date and time in Settings, then press Publish.";
    if (practical && !exam.practical_marks) return "Set the total marks in Settings, then press Publish.";
    return "Students can't see this yet. Press Publish when it is ready.";
  }
  if (practical) {
    if (exam.results_published_at) return "";
    return exam.handed_in_count
      ? "When every mark is in, press Give out results so students can see them."
      : "Enter each student's marks below after their practical.";
  }
  if (exam.phase === "ENDED" && !exam.results_published_at && !exam.instant_results) {
    if (exam.to_mark_count) return `${plural(exam.to_mark_count, "paper")} to mark. After that you can give out results.`;
    if (exam.handed_in_count) return "All papers are marked. Press Give out results so students can see their marks.";
    return "No student took this exam.";
  }
  if (exam.to_mark_count) return `${plural(exam.to_mark_count, "paper")} to mark.`;
  return "";
}

type Confirm = { title: string; confirmLabel: string; danger?: boolean; children: ReactNode };

const CONFIRM: Record<Ask, (exam: TeacherExamDetail) => Confirm> = {
  publish: (exam) => ({
    title: "Publish this exam?",
    confirmLabel: "Publish",
    children: (
      <>
        {exam.student_count === 0
          ? "There are no students in this class yet. Anyone added later will see it."
          : `${plural(exam.student_count, "student")} will see it on the website and get a notification.`}
        {exam.starts_at && exam.kind !== "PRACTICAL" && ` They can start from ${fmtWhen(exam.starts_at)}.`}
        {exam.starts_at && exam.kind === "PRACTICAL" && ` It is on ${fmtWhen(exam.starts_at)}.`}
      </>
    ),
  }),
  unpublish: () => ({
    title: "Hide from students?",
    confirmLabel: "Hide",
    children: "Students will no longer see this exam. You can publish it again later.",
  }),
  end: (exam) => ({
    title: "End this exam now?",
    confirmLabel: "End now",
    danger: true,
    children:
      exam.started_count > exam.handed_in_count
        ? `${plural(exam.started_count - exam.handed_in_count, "student")} may still be writing. What they have saved will be submitted.`
        : "Nobody can start it after this. You can open it again by changing the end time in Settings.",
  }),
  copy: () => ({
    title: "Make a copy?",
    confirmLabel: "Make a copy",
    children: "A new draft with the same questions and settings. Dates are left empty.",
  }),
  "publish-results": (exam) => ({
    title: "Give out results?",
    confirmLabel: "Give out results",
    children: (
      <>
        {exam.kind === "PRACTICAL" && exam.student_count > exam.handed_in_count && (
          <span className="block text-amber-400 mb-2">
            {plural(exam.student_count - exam.handed_in_count, "student has", "students have")} no marks yet.
          </span>
        )}
        Students will get a notification and see their marks
        {exam.kind !== "PRACTICAL" && exam.show_answers ? " and the right answers." : "."}
      </>
    ),
  }),
  "hide-results": () => ({
    title: "Hide results?",
    confirmLabel: "Hide results",
    children: "Students will no longer see their marks for this exam. You can give them out again later.",
  }),
  delete: () => ({
    title: "Delete this exam?",
    confirmLabel: "Delete",
    danger: true,
    children: "The exam and its questions will be deleted. This cannot be undone.",
  }),
};
