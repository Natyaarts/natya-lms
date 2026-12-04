"use client";

import { useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { countBlanks, defaultQuestionType, isAuto, isChoice, parseNumber, questionTypesFor, splitAnswers } from "@/lib/exams";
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
import { BlanksEditor, MAX_PARTS, NumberEditor, OrderEditor, PairsEditor, type ItemRow, type PairRow } from "./QuestionParts";
import { cardCls, ErrorLine, errorMessage, iconBtn, inputCls, labelCls, NoticeLine, primaryBtn, secondaryBtn } from "./ui";

interface OptionRow {
  key: number;
  id?: number;
  text: string;
  correct: boolean;
}

/** Everything the teacher has typed, for every type (so changing the type loses nothing). */
interface Parts {
  options: OptionRow[];
  blanks: string[];
  pairs: PairRow[];
  items: ItemRow[];
  number: { value: string; tolerance: string };
}

const blank = (key: number): OptionRow => ({ key, text: "", correct: false });
const LETTERS = "ABCDEFGHIJ";

const same = (words: string) => words.trim().replace(/\s+/g, " ").toLowerCase();
const hasRepeats = (words: string[]) => new Set(words.map(same)).size < words.length;

function startingParts(question?: ExamQuestion): Parts {
  const mine = (type: QuestionType | QuestionType[]) =>
    Boolean(question && (Array.isArray(type) ? type.includes(question.type) : question.type === type));
  const options = question?.options ?? [];
  return {
    options:
      mine(["SINGLE", "MULTIPLE"]) && options.length
        ? options.map((o, i) => ({ key: i, id: o.id, text: o.text ?? "", correct: Boolean(o.correct) }))
        : [0, 1, 2, 3].map(blank),
    blanks: mine("BLANK") ? options.map((o) => (o.answers ?? []).join(" / ")) : [],
    pairs: mine("MATCH")
      ? options.map((o, i) => ({ key: i, id: o.id, text: o.text ?? "", match: o.match ?? "" }))
      : [0, 1, 2].map((key) => ({ key, text: "", match: "" })),
    items: mine("ORDER")
      ? options.map((o, i) => ({ key: i, id: o.id, text: o.text ?? "" }))
      : [0, 1, 2].map((key) => ({ key, text: "" })),
    number: mine("NUMBER")
      ? { value: options[0]?.value ?? "", tolerance: options[0]?.tolerance ?? "0" }
      : { value: "", tolerance: "0" },
  };
}

function problemWith(type: QuestionType, text: string, marks: string, parts: Parts): string {
  if (!text.trim()) return "Please type the question.";
  if (!(Number(marks) > 0)) return "Marks must be more than 0.";
  if (isChoice(type)) {
    const options = parts.options;
    const filled = options.filter((o) => o.text.trim());
    if (filled.length < 2) return "Give at least two options.";
    if (options.some((o) => o.correct && !o.text.trim())) return "The right answer is empty. Type its words.";
    const right = filled.filter((o) => o.correct).length;
    if (right === 0) return "Tick the right answer.";
    if (type === "SINGLE" && right > 1) return "Tick only one right answer, or choose \"one or more answers\".";
  }
  if (type === "BLANK") {
    const count = countBlanks(text);
    if (count === 0) return "Type ___ (three underscores) in the question where each blank is.";
    if (count > MAX_PARTS) return `A question can have up to ${MAX_PARTS} blanks.`;
    const empty = Array.from({ length: count }, (_, i) => splitAnswers(parts.blanks[i] ?? "")).findIndex((a) => a.length === 0);
    if (empty >= 0) return `Blank ${empty + 1}: type its right answer.`;
  }
  if (type === "MATCH") {
    const used = parts.pairs.filter((p) => p.text.trim() || p.match.trim());
    if (used.some((p) => !p.text.trim() || !p.match.trim())) return "Fill in both sides of each pair.";
    if (used.length < 2) return "Give at least two pairs.";
    if (hasRepeats(used.map((p) => p.text))) return "Each item on the left must be different.";
    if (hasRepeats(used.map((p) => p.match))) return "Each answer on the right must be different.";
  }
  if (type === "ORDER") {
    const used = parts.items.filter((i) => i.text.trim());
    if (used.length < 2) return "Give at least two items to put in order.";
    if (hasRepeats(used.map((i) => i.text))) return "Each item must be different.";
  }
  if (type === "NUMBER") {
    if (parseNumber(parts.number.value) === null) return "Type the right number, like 12 or 3.5.";
    const allowed = parseNumber(parts.number.tolerance || "0");
    if (allowed === null || allowed < 0) return "The allowed difference must be 0 or more.";
  }
  return "";
}

/** What is sent for the type's own part of the question. */
function optionsFor(type: QuestionType, text: string, parts: Parts): QuestionInput["options"] {
  if (isChoice(type)) {
    return parts.options
      .filter((o) => o.text.trim())
      .map(({ id, text: words, correct }) => ({ ...(id ? { id } : {}), text: words.trim(), correct }));
  }
  if (type === "BLANK") {
    return Array.from({ length: countBlanks(text) }, (_, i) => ({ answers: splitAnswers(parts.blanks[i] ?? "") }));
  }
  if (type === "MATCH") {
    return parts.pairs
      .filter((p) => p.text.trim() || p.match.trim())
      .map(({ id, text: left, match }) => ({ ...(id ? { id } : {}), text: left.trim(), match: match.trim() }));
  }
  if (type === "ORDER") {
    return parts.items.filter((i) => i.text.trim()).map(({ id, text: words }) => ({ ...(id ? { id } : {}), text: words.trim() }));
  }
  if (type === "NUMBER") return [{ value: parts.number.value.trim(), tolerance: parts.number.tolerance.trim() || "0" }];
  return [];
}

const TYPE_NOTES: Partial<Record<QuestionType, string>> = {
  AUDIO: "Students record their answer on the website, or upload an audio file (up to 100 MB).",
  VIDEO: "Students record a video on the website, or upload one (up to 1 GB).",
  FILE: "Students upload photos of their work, or a PDF.",
};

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
  const [type, setType] = useState<QuestionType>(question?.type ?? defaultQuestionType(exam.kind));
  const [text, setText] = useState(question?.text ?? "");
  const [marks, setMarks] = useState(String(question?.marks ?? defaultMarks));
  const [explanation, setExplanation] = useState(question?.explanation ?? "");
  const [parts, setParts] = useState<Parts>(() => startingParts(question));
  const [image, setImage] = useState<File | null>(null);
  const [dropImage, setDropImage] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const options = parts.options;
  const setOptions = (change: (rows: OptionRow[]) => OptionRow[]) => setParts((p) => ({ ...p, options: change(p.options) }));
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
    const problem = problemWith(type, text, marks, parts);
    setError(problem);
    if (problem || saving) return;
    const data: QuestionInput = {
      type,
      text: text.trim(),
      marks: Number(marks),
      explanation: explanation.trim(),
      options: optionsFor(type, text, parts),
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

  const explanationLabel = isChoice(type)
    ? "Why it is right (optional, shown with the result)"
    : isAuto(type)
      ? "Explanation (optional, shown with the result)"
      : "Model answer (optional, shown with the result)";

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
        <textarea
          id="q-text"
          rows={3}
          value={text}
          disabled={locked}
          onChange={(e) => setText(e.target.value)}
          placeholder={type === "BLANK" ? "The Natya Shastra was written by ___." : undefined}
          className={inputCls}
        />
        {TYPE_NOTES[type] && <p className="text-xs text-zinc-500 mt-2">{TYPE_NOTES[type]}</p>}
      </div>

      {isChoice(type) && (
        <div>
          <div className="flex items-center justify-between gap-3 mb-1.5">
            <p className={`${labelCls} mb-0`}>Options (tick the right {type === "SINGLE" ? "answer" : "answers"})</p>
            {!locked && type === "SINGLE" && (
              <button
                type="button"
                className="text-xs font-semibold text-[#facc15] hover:underline"
                onClick={() => setOptions(() => ["True", "False"].map((words, i) => ({ key: Date.now() + i, text: words, correct: false })))}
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

      {type === "BLANK" && (
        <BlanksEditor
          text={text}
          answers={parts.blanks}
          locked={locked}
          onChange={(blanks) => setParts((p) => ({ ...p, blanks }))}
          onAddBlank={() => setText((t) => `${t}${t && !t.endsWith(" ") ? " " : ""}___`)}
        />
      )}
      {type === "MATCH" && <PairsEditor pairs={parts.pairs} locked={locked} onChange={(pairs) => setParts((p) => ({ ...p, pairs }))} />}
      {type === "ORDER" && <OrderEditor items={parts.items} locked={locked} onChange={(items) => setParts((p) => ({ ...p, items }))} />}
      {type === "NUMBER" && (
        <NumberEditor
          value={parts.number.value}
          tolerance={parts.number.tolerance}
          onChange={(change) => setParts((p) => ({ ...p, number: { ...p.number, ...change } }))}
        />
      )}

      <div>
        <label htmlFor="q-explain" className={labelCls}>{explanationLabel}</label>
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
