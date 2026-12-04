"use client";

import { useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { isChoice, questionTypesFor } from "@/lib/exams";
import {
  addQuestions,
  removeQuestionImage,
  setQuestionImage,
  updateQuestion,
  type ExamQuestion,
  type QuestionInput,
  type QuestionType,
  type TeacherExamDetail,
} from "@/lib/examsApi";
import { cardCls, ErrorLine, errorMessage, iconBtn, inputCls, labelCls, NoticeLine, primaryBtn, secondaryBtn } from "./ui";

interface OptionRow {
  key: number;
  id?: number;
  text: string;
  correct: boolean;
}

const blank = (key: number): OptionRow => ({ key, text: "", correct: false });
const LETTERS = "ABCDEFGHIJ";

function problemWith(type: QuestionType, text: string, marks: string, options: OptionRow[]): string {
  if (!text.trim()) return "Please type the question.";
  if (!(Number(marks) > 0)) return "Marks must be more than 0.";
  if (!isChoice(type)) return "";
  const filled = options.filter((o) => o.text.trim());
  if (filled.length < 2) return "Give at least two options.";
  if (options.some((o) => o.correct && !o.text.trim())) return "The right answer is empty. Type its words.";
  const right = filled.filter((o) => o.correct).length;
  if (right === 0) return "Tick the right answer.";
  if (type === "SINGLE" && right > 1) return "Tick only one right answer, or choose \"one or more answers\".";
  return "";
}

/** Add one question, or change one. */
export default function QuestionEditor({
  exam,
  question,
  defaultMarks = 1,
  onSaved,
  onClose,
}: {
  exam: TeacherExamDetail;
  question?: ExamQuestion;
  defaultMarks?: number;
  /** again: the teacher pressed "Save and add another". warning: saved, but its picture was not. */
  onSaved: (exam: TeacherExamDetail, again: boolean, warning?: string) => void;
  onClose: () => void;
}) {
  const locked = exam.started_count > 0;
  const types = questionTypesFor(exam.kind);
  const [type, setType] = useState<QuestionType>(
    question?.type ?? (exam.kind === "WRITTEN" ? "LONG" : "SINGLE"),
  );
  const [text, setText] = useState(question?.text ?? "");
  const [marks, setMarks] = useState(String(question?.marks ?? defaultMarks));
  const [explanation, setExplanation] = useState(question?.explanation ?? "");
  const [options, setOptions] = useState<OptionRow[]>(() =>
    question?.options.length
      ? question.options.map((o, i) => ({ key: i, id: o.id, text: o.text, correct: Boolean(o.correct) }))
      : [0, 1, 2, 3].map(blank),
  );
  const [image, setImage] = useState<File | null>(null);
  const [dropImage, setDropImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const setOption = (key: number, change: Partial<OptionRow>) =>
    setOptions((rows) => rows.map((o) => (o.key === key ? { ...o, ...change } : o)));
  const tick = (key: number) =>
    setOptions((rows) =>
      rows.map((o) =>
        type === "SINGLE" ? { ...o, correct: o.key === key } : o.key === key ? { ...o, correct: !o.correct } : o,
      ),
    );
  const changeType = (next: QuestionType) => {
    setType(next);
    if (next === "SINGLE") {
      // Only one can stay right.
      setOptions((rows) => {
        const first = rows.findIndex((o) => o.correct);
        return rows.map((o, i) => ({ ...o, correct: i === first }));
      });
    }
  };

  const save = async (again: boolean) => {
    const problem = problemWith(type, text, marks, options);
    setError(problem);
    if (problem || saving) return;
    const data: QuestionInput = {
      type,
      text: text.trim(),
      marks: Number(marks),
      explanation: explanation.trim(),
      options: isChoice(type)
        ? options.filter((o) => o.text.trim()).map(({ id, text: words, correct }) => ({ ...(id ? { id } : {}), text: words.trim(), correct }))
        : [],
    };
    setSaving(true);
    try {
      let next = question ? await updateQuestion(exam.id, question.id, data) : await addQuestions(exam.id, [data]);
      const id = question?.id ?? next.questions[next.questions.length - 1].id;
      try {
        if (image) next = await setQuestionImage(exam.id, id, image);
        else if (dropImage && question?.image_url) next = await removeQuestionImage(exam.id, id);
      } catch (err) {
        // The question itself is saved: go on with it, so pressing Save again can't add it twice.
        onSaved(next, false, `The question was saved, but its picture was not. ${errorMessage(err)}`);
        return;
      }
      onSaved(next, again);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save(false);
  };

  return (
    <form onSubmit={submit} noValidate className={`${cardCls} p-5 space-y-5`}>
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-base font-bold text-white">{question ? "Change question" : "New question"}</h3>
        <button type="button" onClick={onClose} className={iconBtn} aria-label="Close question">
          <X className="w-5 h-5" />
        </button>
      </div>
      {locked && (
        <NoticeLine>Students have started. You can correct the right answer and the explanation; marks are worked out again.</NoticeLine>
      )}

      <div className="grid sm:grid-cols-[1fr_120px] gap-4">
        <div>
          <label htmlFor="q-type" className={labelCls}>Type</label>
          <select id="q-type" value={type} disabled={locked} onChange={(e) => changeType(e.target.value as QuestionType)} className={inputCls}>
            {types.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="q-marks" className={labelCls}>Marks</label>
          <input id="q-marks" type="number" min="0.5" max="1000" step="0.5" value={marks} disabled={locked} onChange={(e) => setMarks(e.target.value)} className={inputCls} />
        </div>
      </div>

      <div>
        <label htmlFor="q-text" className={labelCls}>Question</label>
        <textarea id="q-text" rows={3} value={text} disabled={locked} onChange={(e) => setText(e.target.value)} className={inputCls} />
      </div>

      {isChoice(type) && (
        <div>
          <div className="flex items-center justify-between gap-3 mb-1.5">
            <p className={`${labelCls} mb-0`}>Options (tick the right {type === "SINGLE" ? "answer" : "answers"})</p>
            {!locked && type === "SINGLE" && (
              <button
                type="button"
                className="text-xs font-semibold text-[#facc15] hover:underline"
                onClick={() => setOptions(["True", "False"].map((words, i) => ({ key: Date.now() + i, text: words, correct: false })))}
              >
                True / False
              </button>
            )}
          </div>
          <div className="space-y-2">
            {options.map((o, i) => (
              <div key={o.key} className="flex items-center gap-2">
                <input
                  type={type === "SINGLE" ? "radio" : "checkbox"}
                  name="right-answer"
                  checked={o.correct}
                  onChange={() => tick(o.key)}
                  aria-label={`Option ${LETTERS[i]} is right`}
                  className="w-5 h-5 accent-[#22c55e] shrink-0"
                />
                <input
                  value={o.text}
                  maxLength={500}
                  disabled={locked}
                  onChange={(e) => setOption(o.key, { text: e.target.value })}
                  placeholder={`Option ${LETTERS[i]}`}
                  aria-label={`Option ${LETTERS[i]}`}
                  className={inputCls}
                />
                {!locked && options.length > 2 && (
                  <button type="button" className={iconBtn} aria-label={`Remove option ${LETTERS[i]}`} onClick={() => setOptions((rows) => rows.filter((x) => x.key !== o.key))}>
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>
          {!locked && options.length < LETTERS.length && (
            <button
              type="button"
              className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-zinc-300 hover:text-white"
              onClick={() => setOptions((rows) => [...rows, blank(Math.max(...rows.map((o) => o.key)) + 1)])}
            >
              <Plus className="w-4 h-4" /> Add option
            </button>
          )}
        </div>
      )}

      <div>
        <label htmlFor="q-explain" className={labelCls}>
          {isChoice(type) ? "Why it is right (optional, shown with the result)" : "Model answer (optional, shown with the result)"}
        </label>
        <textarea id="q-explain" rows={2} value={explanation} onChange={(e) => setExplanation(e.target.value)} className={inputCls} />
      </div>

      {!locked && (
        <div>
          <label htmlFor="q-image" className={labelCls}>Picture (optional)</label>
          {question?.image_url && !dropImage && !image && (
            <div className="flex items-center gap-3 mb-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- a private link that changes every time */}
              <img src={question.image_url} alt="Current picture" className="h-16 rounded-lg border border-white/10 bg-white" />
              <button type="button" className="text-sm text-red-400 hover:underline" onClick={() => setDropImage(true)}>Remove picture</button>
            </div>
          )}
          <input
            id="q-image"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(e) => setImage(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-zinc-400 file:mr-3 file:px-3 file:py-2 file:rounded-lg file:border-0 file:bg-white/10 file:text-zinc-200 file:font-semibold file:cursor-pointer"
          />
        </div>
      )}

      <ErrorLine>{error}</ErrorLine>
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={primaryBtn} disabled={saving}>{saving ? "Saving..." : "Save question"}</button>
        {!question && (
          <button type="button" className={secondaryBtn} disabled={saving} onClick={() => void save(true)}>Save and add another</button>
        )}
        <button type="button" className={secondaryBtn} disabled={saving} onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}
