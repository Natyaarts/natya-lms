"use client";

import { useMemo, useState } from "react";
import { fmtMarks, parseQuestions, plural } from "@/lib/exams";
import { addQuestions, type TeacherExamDetail } from "@/lib/examsApi";
import { ErrorLine, errorMessage, inputCls, labelCls, Modal, primaryBtn, secondaryBtn } from "./ui";

const EXAMPLE = `1. Who wrote the Natya Shastra?
A) Bharata
B) Kalidasa
C) Panini
Answer: A

2. Which of these are classical dances?
A) Bharatanatyam
B) Bhangra
C) Kathak
Answer: A, C
Marks: 2`;

/** Adds many questions typed elsewhere (Word, WhatsApp, a notes app). */
export default function PasteQuestions({
  exam,
  onSaved,
  onClose,
}: {
  exam: TeacherExamDetail;
  onSaved: (exam: TeacherExamDetail) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [marks, setMarks] = useState("1");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { questions, problems } = useMemo(() => parseQuestions(text, exam.kind, Number(marks)), [text, exam.kind, marks]);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      onSaved(await addQuestions(exam.id, questions));
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };

  return (
    <Modal title="Paste questions" onClose={onClose} wide>
      <div className="space-y-4">
        <p className="text-sm text-zinc-400">
          Paste your questions here. Write each one like the example, with the right answer under it.
        </p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={12}
          placeholder={EXAMPLE}
          aria-label="Questions"
          className={`${inputCls} font-mono text-xs leading-relaxed`}
        />
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-40">
            <label htmlFor="paste-marks" className={labelCls}>Marks for each question</label>
            <input id="paste-marks" type="number" min="0.5" step="0.5" value={marks} onChange={(e) => setMarks(e.target.value)} className={inputCls} />
          </div>
          {!text && (
            <button type="button" className="text-sm font-semibold text-[#facc15] hover:underline pb-2.5" onClick={() => setText(EXAMPLE)}>
              Try the example
            </button>
          )}
        </div>

        {questions.length > 0 && (
          <div className="border border-white/10 rounded-xl divide-y divide-white/5 max-h-56 overflow-y-auto">
            {questions.map((q, i) => (
              <div key={i} className="px-4 py-2.5 text-sm">
                <p className="text-zinc-200 break-words">
                  {i + 1}. {q.text} <span className="text-zinc-500">({fmtMarks(q.marks)} {q.marks === 1 ? "mark" : "marks"})</span>
                </p>
                {q.options.length > 0 && (
                  <p className="text-xs text-zinc-500 mt-0.5 break-words">
                    {q.options.map((o, n) => (
                      <span key={n} className={o.correct ? "text-green-400 font-semibold" : ""}>
                        {n > 0 && " · "}
                        {o.text}
                      </span>
                    ))}
                  </p>
                )}
                {q.options.length === 0 && exam.kind !== "MCQ" && <p className="text-xs text-zinc-500 mt-0.5">Typed answer</p>}
              </div>
            ))}
          </div>
        )}
        {problems.length > 0 && (
          <ul className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3 space-y-1" role="alert">
            {problems.slice(0, 6).map((p) => (
              <li key={p}>{p}</li>
            ))}
            {problems.length > 6 && <li>and {problems.length - 6} more</li>}
          </ul>
        )}
        <ErrorLine>{error}</ErrorLine>
        <div className="flex flex-wrap gap-3">
          <button type="button" className={primaryBtn} disabled={saving || questions.length === 0 || problems.length > 0} onClick={save}>
            {saving ? "Adding..." : questions.length ? `Add ${plural(questions.length, "question")}` : "Add questions"}
          </button>
          <button type="button" className={secondaryBtn} onClick={onClose} disabled={saving}>Cancel</button>
        </div>
      </div>
    </Modal>
  );
}
