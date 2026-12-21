"use client";

// Course Manager: the questions students answer to complete one recorded video.
import { useState } from "react";
import { ChevronDown, ChevronUp, Loader2, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  type AdminOption,
  type AdminQuestion,
  deleteQuestion,
  formatClock,
  parseClock,
  reorderQuestions,
  saveQuestion,
} from "@/lib/lessonQuestions";

const MAX_OPTIONS = 6;
const field =
  "w-full px-3 py-2 bg-zinc-950 border border-white/10 rounded-lg text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#facc15]/60";
const label = "block text-xs font-medium text-zinc-300 mb-1.5";
const iconButton = "p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5 disabled:opacity-25 disabled:hover:bg-transparent";

function watchPart(q: Pick<AdminQuestion, "watch_from" | "watch_to">): string {
  if (q.watch_from === null) return "";
  return `Watch again: ${formatClock(q.watch_from)}${q.watch_to ? ` – ${formatClock(q.watch_to)}` : ""}`;
}

function QuestionForm({
  lessonId,
  question,
  onSaved,
  onCancel,
}: {
  lessonId: number;
  question?: AdminQuestion;
  onSaved: (q: AdminQuestion) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(question?.text || "");
  const [options, setOptions] = useState<AdminOption[]>(
    question?.options || [
      { text: "", is_correct: false },
      { text: "", is_correct: false },
    ],
  );
  const [hint, setHint] = useState(question?.hint || "");
  const [from, setFrom] = useState(formatClock(question?.watch_from));
  const [to, setTo] = useState(formatClock(question?.watch_to));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const id = (name: string) => `question-${name}-${lessonId}-${question?.id || "new"}`;

  const change = (i: number, patch: Partial<AdminOption>) =>
    setOptions((list) => list.map((o, j) => (j === i ? { ...o, ...patch } : o)));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const watch_from = parseClock(from);
    const watch_to = parseClock(to);
    if (!text.trim()) return setError("Write the question.");
    if (options.some((o) => !o.text.trim())) return setError("Fill in every answer, or remove the empty ones.");
    if (!options.some((o) => o.is_correct)) return setError("Tick the correct answer.");
    if (watch_from === undefined || watch_to === undefined) {
      return setError("Write the time as minutes:seconds, for example 2:10.");
    }
    setBusy(true);
    setError("");
    try {
      const saved = await saveQuestion(
        {
          lesson: lessonId,
          text: text.trim(),
          hint: hint.trim(),
          watch_from,
          watch_to,
          options: options.map((o) => ({ ...o, text: o.text.trim() })),
        },
        question?.id,
      );
      onSaved(saved);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={save} aria-label={question ? "Edit question" : "New question"} className="rounded-xl border border-white/10 bg-[#101015] p-4 space-y-4">
      <div>
        <label htmlFor={id("text")} className={label}>Question</label>
        <textarea id={id("text")} rows={2} value={text} onChange={(e) => setText(e.target.value)} className={field} placeholder="e.g. Which mudra is shown at the start?" />
      </div>

      <fieldset>
        <legend className={label}>Answers. Tick the correct one (more than one if several are correct).</legend>
        <div className="space-y-2">
          {options.map((o, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={o.is_correct}
                onChange={(e) => change(i, { is_correct: e.target.checked })}
                aria-label={`Answer ${i + 1} is correct`}
                className="w-4 h-4 accent-green-500 shrink-0"
              />
              <input value={o.text} maxLength={500} onChange={(e) => change(i, { text: e.target.value })} aria-label={`Answer ${i + 1}`} placeholder={`Answer ${i + 1}`} className={field} />
              <button type="button" onClick={() => setOptions((list) => list.filter((_, j) => j !== i))} disabled={options.length <= 2} aria-label={`Remove answer ${i + 1}`} className={iconButton}>
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
        {options.length < MAX_OPTIONS && (
          <button type="button" onClick={() => setOptions((list) => [...list, { text: "", is_correct: false }])} className="mt-2 inline-flex items-center gap-1.5 text-xs font-medium text-[#facc15] hover:underline">
            <Plus className="w-3.5 h-3.5" /> Add answer
          </button>
        )}
      </fieldset>

      <div className="rounded-lg border border-white/[0.07] p-3 space-y-3">
        <p className="text-xs font-semibold text-zinc-200">If the student answers wrongly (optional)</p>
        <div>
          <label htmlFor={id("hint")} className={label}>Hint</label>
          <textarea id={id("hint")} rows={2} value={hint} onChange={(e) => setHint(e.target.value)} className={field} placeholder="e.g. Look at the fingers when the teacher begins" />
        </div>
        <div>
          <div className="flex items-end gap-3">
            <div className="w-28">
              <label htmlFor={id("from")} className={label}>Watch again from</label>
              <input id={id("from")} value={from} onChange={(e) => setFrom(e.target.value)} placeholder="2:10" className={field} />
            </div>
            <div className="w-28">
              <label htmlFor={id("to")} className={label}>until</label>
              <input id={id("to")} value={to} onChange={(e) => setTo(e.target.value)} placeholder="3:05" className={field} />
            </div>
          </div>
          <p className="text-[11px] text-zinc-500 mt-1.5">Minutes:seconds in this video. The student gets a button that plays from there.</p>
        </div>
      </div>

      {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#facc15] text-black text-xs font-semibold disabled:opacity-50">
          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Save question
        </button>
        <button type="button" onClick={onCancel} disabled={busy} className="px-4 py-2 rounded-lg border border-white/10 text-xs text-zinc-300 hover:bg-white/5">
          Cancel
        </button>
      </div>
    </form>
  );
}

export default function LessonQuestionsEditor({
  lessonId,
  lessonTitle,
  questions,
  onChange,
}: {
  lessonId: number;
  lessonTitle: string;
  /** This video's questions, in order. */
  questions: AdminQuestion[];
  onChange: (questions: AdminQuestion[]) => void;
}) {
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const run = async (action: () => Promise<void>, next: AdminQuestion[]) => {
    setBusy(true);
    setError("");
    try {
      await action();
      onChange(next);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const move = (i: number, by: number) => {
    const next = [...questions];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    run(() => reorderQuestions(lessonId, next.map((q) => q.id)), next);
  };
  const remove = (q: AdminQuestion) => {
    if (!confirm(`Delete this question?\n\n${q.text}\n\nStudents' answers to it are deleted too.`)) return;
    run(() => deleteQuestion(q.id), questions.filter((x) => x.id !== q.id));
  };

  return (
    <section aria-label={`Questions for ${lessonTitle}`} className="bg-[#09090c] border border-white/10 rounded-xl p-4 mt-3 space-y-3">
      <div>
        <h5 className="text-sm font-semibold text-white">Questions</h5>
        <p className="text-xs text-zinc-500 mt-0.5">
          Students answer these after watching. The video is complete only when every answer is correct. Students who already completed it stay completed.
        </p>
      </div>

      {questions.length === 0 && editing !== "new" && (
        <p className="text-xs text-zinc-400">No questions yet. Students complete this video by watching it.</p>
      )}
      <ol className="space-y-2">
        {questions.map((q, i) => (
          <li key={q.id}>
            {editing === q.id ? (
              <QuestionForm
                lessonId={lessonId}
                question={q}
                onSaved={(saved) => {
                  onChange(questions.map((x) => (x.id === saved.id ? saved : x)));
                  setEditing(null);
                }}
                onCancel={() => setEditing(null)}
              />
            ) : (
              <div className="flex items-start gap-3 rounded-xl border border-white/[0.07] bg-[#101015] p-3">
                <span className="text-xs font-mono font-bold text-zinc-500 pt-0.5">{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-white whitespace-pre-line break-words">{q.text}</p>
                  <ul className="mt-1.5 space-y-0.5">
                    {q.options.map((o) => (
                      <li key={o.id} className={`text-xs break-words ${o.is_correct ? "text-green-400 font-medium" : "text-zinc-400"}`}>
                        {o.text}
                        {o.is_correct && " (correct)"}
                      </li>
                    ))}
                  </ul>
                  {(q.hint || q.watch_from !== null) && (
                    <p className="mt-1.5 text-xs text-zinc-500 break-words">
                      {[q.hint && `Hint: ${q.hint}`, watchPart(q)].filter(Boolean).join(" · ")}
                    </p>
                  )}
                  <p className="mt-1.5 text-[11px] text-zinc-500">
                    {q.students_correct} student{q.students_correct === 1 ? "" : "s"} answered correctly · {q.wrong_tries} wrong{" "}
                    {q.wrong_tries === 1 ? "try" : "tries"}
                  </p>
                </div>
                <div className="flex shrink-0">
                  <button type="button" onClick={() => move(i, -1)} disabled={busy || i === 0} aria-label={`Move question ${i + 1} up`} className={iconButton}>
                    <ChevronUp className="w-4 h-4" />
                  </button>
                  <button type="button" onClick={() => move(i, 1)} disabled={busy || i === questions.length - 1} aria-label={`Move question ${i + 1} down`} className={iconButton}>
                    <ChevronDown className="w-4 h-4" />
                  </button>
                  <button type="button" onClick={() => setEditing(q.id)} disabled={busy} aria-label={`Edit question ${i + 1}`} className={iconButton}>
                    <Pencil className="w-4 h-4" />
                  </button>
                  <button type="button" onClick={() => remove(q)} disabled={busy} aria-label={`Delete question ${i + 1}`} className={iconButton}>
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ol>
      {error && <p role="alert" className="text-xs text-red-300">{error}</p>}

      {editing === "new" ? (
        <QuestionForm
          lessonId={lessonId}
          onSaved={(saved) => {
            onChange([...questions, saved]);
            setEditing(null);
          }}
          onCancel={() => setEditing(null)}
        />
      ) : (
        <button type="button" onClick={() => setEditing("new")} className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-white/10 text-xs font-medium text-zinc-200 hover:bg-white/5">
          <Plus className="w-3.5 h-3.5" /> Add question
        </button>
      )}
    </section>
  );
}
