"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { fromInputs, isLive, isSubmission, plural, toInputs } from "@/lib/exams";
import {
  createExam,
  listExamClasses,
  updateExam,
  type ExamClassChoice,
  type ExamInput,
  type ExamKind,
  type TeacherExamDetail,
} from "@/lib/examsApi";
import { ErrorLine, errorMessage, inputCls, labelCls, NoticeLine, primaryBtn, secondaryBtn } from "./ui";

interface FormState {
  title: string;
  instructions: string;
  batch_ids: number[];
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  duration_minutes: string;
  max_attempts: string;
  practical_marks: string;
  pass_percentage: string;
  negative_marks: string;
  shuffle_questions: boolean;
  show_answers: boolean;
  instant_results: boolean;
}

function initialState(kind: ExamKind, exam?: TeacherExamDetail): FormState {
  const start = toInputs(exam?.starts_at ?? null);
  const end = toInputs(exam?.ends_at ?? null);
  return {
    title: exam?.title ?? "",
    instructions: exam?.instructions ?? "",
    batch_ids: exam?.classes.map((c) => c.id) ?? [],
    startDate: start.date,
    startTime: start.time,
    endDate: end.date,
    endTime: end.time,
    duration_minutes: exam?.duration_minutes ? String(exam.duration_minutes) : "",
    max_attempts: String(exam?.max_attempts ?? (kind === "MOCK" ? 0 : 1)),
    practical_marks: exam?.practical_marks ? String(exam.practical_marks) : "",
    pass_percentage: String(exam?.pass_percentage ?? 40),
    negative_marks: String(exam?.negative_marks ?? 0),
    shuffle_questions: exam?.shuffle_questions ?? false,
    show_answers: exam?.show_answers ?? true,
    instant_results: exam?.instant_results ?? kind === "MOCK",
  };
}

/** What each box means to the server. Only boxes that changed are sent when editing. */
function toInput(f: FormState): Omit<ExamInput, "kind"> {
  const number = (text: string) => (text.trim() === "" ? null : Number(text));
  return {
    title: f.title.trim(),
    instructions: f.instructions.trim(),
    batch_ids: f.batch_ids,
    starts_at: fromInputs(f.startDate, f.startTime),
    ends_at: fromInputs(f.endDate, f.endTime),
    duration_minutes: number(f.duration_minutes),
    max_attempts: Number(f.max_attempts),
    practical_marks: number(f.practical_marks),
    pass_percentage: number(f.pass_percentage) ?? 0,
    negative_marks: number(f.negative_marks) ?? 0,
    shuffle_questions: f.shuffle_questions,
    show_answers: f.show_answers,
    instant_results: f.instant_results,
  };
}

function problemWith(f: FormState, kind: ExamKind): string {
  if (!f.title.trim()) return "Please enter a name for the exam.";
  if (f.batch_ids.length === 0) return "Choose at least one class.";
  if (Boolean(f.startDate) !== Boolean(f.startTime)) return "Set both the date and the time of the start.";
  if (Boolean(f.endDate) !== Boolean(f.endTime)) return "Set both the date and the time of the end.";
  const start = fromInputs(f.startDate, f.startTime);
  const end = fromInputs(f.endDate, f.endTime);
  if (start && end && end <= start) return "The end must be after the start.";
  if (f.duration_minutes && !(Number.isInteger(Number(f.duration_minutes)) && Number(f.duration_minutes) > 0)) {
    return "Time for each student must be in whole minutes.";
  }
  const pass = Number(f.pass_percentage);
  if (f.pass_percentage.trim() === "" || !(pass >= 0 && pass <= 100)) return "The pass mark must be between 0 and 100.";
  if (isLive(kind) && f.practical_marks && !(Number(f.practical_marks) > 0)) return "Total marks must be more than 0.";
  if (f.negative_marks && !(Number(f.negative_marks) >= 0)) return "Marks cut for a wrong answer can't be below 0.";
  return "";
}

const TRIES = ["1", "2", "3", "5", "10"];

export default function ExamForm({
  kind,
  exam,
  onSaved,
  onCancel,
}: {
  kind: ExamKind;
  /** Given when editing. */
  exam?: TeacherExamDetail;
  onSaved: (exam: TeacherExamDetail) => void;
  onCancel?: () => void;
}) {
  const initial = useMemo(() => initialState(kind, exam), [kind, exam]);
  const [form, setForm] = useState(initial);
  const [classes, setClasses] = useState<ExamClassChoice[] | null>(null);
  const [classSearch, setClassSearch] = useState("");
  const [classError, setClassError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  const started = Boolean(exam && exam.started_count > 0);
  const readOnly = Boolean(exam && !exam.can_manage);
  const practical = isLive(kind);
  const mock = kind === "MOCK";
  // Recordings and assignments are sent in by a last date, often days later.
  const submission = isSubmission(kind);

  useEffect(() => {
    let cancelled = false;
    listExamClasses(exam?.id)
      .then((rows) => !cancelled && setClasses(rows))
      .catch((e) => !cancelled && setClassError(errorMessage(e)));
    return () => {
      cancelled = true;
    };
  }, [exam?.id]);

  const set = <K extends keyof FormState>(name: K, value: FormState[K]) => {
    setSaved(false);
    setForm((f) => ({ ...f, [name]: value }));
  };
  const toggleClass = (id: number) =>
    set("batch_ids", form.batch_ids.includes(id) ? form.batch_ids.filter((b) => b !== id) : [...form.batch_ids, id]);

  // Classes of this exam that are not in the teacher's own list still show, so nothing disappears.
  const choices = useMemo(() => {
    const rows = classes ?? [];
    const known = new Set(rows.map((c) => c.id));
    const extra = (exam?.classes ?? [])
      .filter((c) => !known.has(c.id))
      .map((c) => ({ ...c, is_group: true, student_count: -1 }));
    return [...extra, ...rows];
  }, [classes, exam?.classes]);
  const shown = choices.filter((c) => c.label.toLowerCase().includes(classSearch.trim().toLowerCase()));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problem = problemWith(form, kind);
    setError(problem);
    if (problem || saving) return;
    setSaving(true);
    try {
      if (!exam) {
        onSaved(await createExam({ ...toInput(form), kind }));
        return;
      }
      const before = toInput(initial);
      const after = toInput(form);
      const changes = Object.fromEntries(
        Object.entries(after).filter(
          ([name, value]) => JSON.stringify(value) !== JSON.stringify(before[name as keyof typeof before]),
        ),
      );
      onSaved(Object.keys(changes).length ? await updateExam(exam.id, changes) : exam);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      {started && (
        <NoticeLine>Students have started, so some settings can no longer be changed.</NoticeLine>
      )}
      {readOnly && <NoticeLine>Only a teacher of every class in this exam can change it.</NoticeLine>}

      <fieldset disabled={readOnly} className="space-y-6">
        <div>
          <label htmlFor="exam-title" className={labelCls}>Name of the exam</label>
          <input
            id="exam-title"
            value={form.title}
            maxLength={200}
            onChange={(e) => set("title", e.target.value)}
            placeholder="Unit test 1"
            className={inputCls}
          />
        </div>

        <div>
          <p className={labelCls}>Classes</p>
          <ErrorLine className="mb-2">{classError}</ErrorLine>
          {choices.length > 8 && (
            <input
              value={classSearch}
              onChange={(e) => setClassSearch(e.target.value)}
              placeholder="Find a class"
              aria-label="Find a class"
              className={`${inputCls} mb-2`}
            />
          )}
          <div className="max-h-56 overflow-y-auto border border-white/10 rounded-xl divide-y divide-white/5">
            {classes === null && !classError && <p className="p-4 text-sm text-zinc-500">Loading classes...</p>}
            {classes !== null && shown.length === 0 && (
              <p className="p-4 text-sm text-zinc-500">
                {choices.length === 0 ? "You have no classes with students yet." : "No class with that name."}
              </p>
            )}
            {shown.map((c) => {
              const fixed = started && Boolean(exam?.classes.some((x) => x.id === c.id));
              return (
                <label key={c.id} className="flex items-center gap-3 px-4 py-2.5 text-sm text-zinc-200 cursor-pointer hover:bg-white/5">
                  <input
                    type="checkbox"
                    checked={form.batch_ids.includes(c.id)}
                    disabled={fixed}
                    onChange={() => toggleClass(c.id)}
                    className="w-4 h-4 accent-[#facc15] shrink-0"
                  />
                  <span className="flex-1 min-w-0 break-words">{c.label}</span>
                  {c.student_count >= 0 && (
                    <span className="text-xs text-zinc-500 whitespace-nowrap">{plural(c.student_count, "student")}</span>
                  )}
                </label>
              );
            })}
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div>
            <p className={labelCls}>{submission ? "Opens" : "Starts"}</p>
            <div className="flex gap-2">
              <input
                type="date"
                aria-label="Start date"
                value={form.startDate}
                disabled={started}
                onChange={(e) => {
                  const date = e.target.value;
                  setSaved(false);
                  // Most exams end on the day they start. A mock test may stay open, and work is
                  // usually sent in days later, so leave those.
                  setForm((f) => ({ ...f, startDate: date, endDate: f.endDate || (mock || submission ? "" : date) }));
                }}
                className={inputCls}
              />
              <input
                type="time"
                aria-label="Start time"
                value={form.startTime}
                disabled={started}
                onChange={(e) => set("startTime", e.target.value)}
                className={inputCls}
              />
            </div>
          </div>
          <div>
            <p className={labelCls}>{mock ? "Ends (leave empty to keep it open)" : submission ? "Last date to send in" : "Ends"}</p>
            <div className="flex gap-2">
              <input
                type="date"
                aria-label="End date"
                value={form.endDate}
                onChange={(e) => set("endDate", e.target.value)}
                className={inputCls}
              />
              <input
                type="time"
                aria-label="End time"
                value={form.endTime}
                onChange={(e) => set("endTime", e.target.value)}
                className={inputCls}
              />
            </div>
          </div>
        </div>

        <div className="grid sm:grid-cols-3 gap-4">
          {practical ? (
            <div>
              <label htmlFor="exam-total" className={labelCls}>Total marks</label>
              <input
                id="exam-total"
                type="number"
                min="0.5"
                step="0.5"
                value={form.practical_marks}
                disabled={started}
                onChange={(e) => set("practical_marks", e.target.value)}
                placeholder="50"
                className={inputCls}
              />
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="exam-duration" className={labelCls}>Time for each student (minutes)</label>
                <input
                  id="exam-duration"
                  type="number"
                  min="1"
                  step="1"
                  value={form.duration_minutes}
                  onChange={(e) => set("duration_minutes", e.target.value)}
                  placeholder="Until the exam ends"
                  className={inputCls}
                />
              </div>
              <div>
                <label htmlFor="exam-tries" className={labelCls}>Tries for each student</label>
                <select
                  id="exam-tries"
                  value={form.max_attempts}
                  onChange={(e) => set("max_attempts", e.target.value)}
                  className={inputCls}
                >
                  {(TRIES.includes(form.max_attempts) || form.max_attempts === "0" ? TRIES : [...TRIES, form.max_attempts]).map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                  <option value="0">Any number</option>
                </select>
              </div>
            </>
          )}
          <div>
            <label htmlFor="exam-pass" className={labelCls}>Pass mark (%)</label>
            <input
              id="exam-pass"
              type="number"
              min="0"
              max="100"
              step="1"
              value={form.pass_percentage}
              onChange={(e) => set("pass_percentage", e.target.value)}
              className={inputCls}
            />
          </div>
          {!practical && !submission && (
            <div>
              <label htmlFor="exam-negative" className={labelCls}>Marks cut for a wrong choice</label>
              <input
                id="exam-negative"
                type="number"
                min="0"
                step="0.25"
                value={form.negative_marks}
                disabled={started}
                onChange={(e) => set("negative_marks", e.target.value)}
                className={inputCls}
              />
            </div>
          )}
        </div>

        {!practical && (
          <div className="space-y-3">
            <Check
              checked={form.show_answers}
              onChange={(v) => set("show_answers", v)}
              label="Show the right answers with the result"
              note={mock ? "Shown as soon as a student submits." : "Never shown before the exam is over."}
            />
            <Check
              checked={form.instant_results}
              onChange={(v) => set("instant_results", v)}
              label="Show marks as soon as a student submits"
              note={
                kind === "WRITTEN" || submission
                  ? "Shown once you have marked their paper. If off, marks wait until you give out results."
                  : "If off, marks wait until you give out results."
              }
            />
            <Check
              checked={form.shuffle_questions}
              disabled={started}
              onChange={(v) => set("shuffle_questions", v)}
              label="Mix the order of questions for each student"
            />
          </div>
        )}

        <div>
          <label htmlFor="exam-notes" className={labelCls}>Instructions for students (optional)</label>
          <textarea
            id="exam-notes"
            value={form.instructions}
            onChange={(e) => set("instructions", e.target.value)}
            rows={4}
            className={inputCls}
          />
        </div>
      </fieldset>

      <ErrorLine>{error}</ErrorLine>
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" className={primaryBtn} disabled={saving}>
            {saving ? "Saving..." : exam ? "Save changes" : practical ? "Save" : "Save and add questions"}
          </button>
          {onCancel && (
            <button type="button" onClick={onCancel} className={secondaryBtn} disabled={saving}>Back</button>
          )}
          {saved && !error && <span className="text-sm text-green-400" role="status">Saved</span>}
        </div>
      )}
    </form>
  );
}

function Check({
  checked,
  onChange,
  label,
  note,
  disabled = false,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  note?: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex items-start gap-3 text-sm text-zinc-200 cursor-pointer">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="w-4 h-4 mt-0.5 accent-[#facc15] shrink-0"
      />
      <span>
        {label}
        {note && <span className="block text-xs text-zinc-500 mt-0.5">{note}</span>}
      </span>
    </label>
  );
}
