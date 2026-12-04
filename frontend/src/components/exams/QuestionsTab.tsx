"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, ListPlus, Pencil, Plus, Trash2 } from "lucide-react";
import { fmtMarks, isAuto, isSubmission, plural, questionTypeLabel } from "@/lib/exams";
import { deleteQuestion, orderQuestions, type ExamQuestion, type TeacherExamDetail } from "@/lib/examsApi";
import { AnswerKey, QuestionText } from "./AnswerView";
import PasteQuestions from "./PasteQuestions";
import QuestionEditor from "./QuestionEditor";
import {
  cardCls,
  ConfirmModal,
  ErrorLine,
  errorMessage,
  iconBtn,
  NoticeLine,
  primaryBtn,
  QuestionImage,
  secondaryBtn,
} from "./ui";

export default function QuestionsTab({
  exam,
  onChange,
}: {
  exam: TeacherExamDetail;
  onChange: (exam: TeacherExamDetail) => void;
}) {
  // "new" with a number, so "Save and add another" starts again with empty boxes.
  const [editing, setEditing] = useState<{ id: number } | { fresh: number } | null>(null);
  const [pasting, setPasting] = useState(false);
  const [removing, setRemoving] = useState<ExamQuestion | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [removeError, setRemoveError] = useState("");

  const locked = exam.started_count > 0;
  const canEdit = exam.can_manage;
  const last = exam.questions[exam.questions.length - 1];

  const move = async (index: number, by: number) => {
    const ids = exam.questions.map((q) => q.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    setBusy(true);
    setError("");
    try {
      onChange(await orderQuestions(exam.id, ids));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setRemoveError("");
    try {
      onChange(await deleteQuestion(exam.id, removing.id));
      setRemoving(null);
    } catch (err) {
      setRemoveError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saved = (next: TeacherExamDetail, again: boolean, warning = "") => {
    onChange(next);
    setError(warning);
    setEditing(again ? { fresh: Date.now() } : null);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-400">
          {plural(exam.question_count, "question")}, {fmtMarks(exam.total_marks)} marks in total
        </p>
        {canEdit && !locked && (
          <div className="flex flex-wrap gap-2">
            {/* Pasted questions are choices or typed answers; these exams have recordings and work instead. */}
            {!isSubmission(exam.kind) && (
              <button type="button" className={secondaryBtn} onClick={() => setPasting(true)}>
                <ListPlus className="w-4 h-4" /> Paste many
              </button>
            )}
            <button type="button" className={primaryBtn} onClick={() => setEditing({ fresh: Date.now() })}>
              <Plus className="w-4 h-4" /> Add question
            </button>
          </div>
        )}
      </div>
      {locked && canEdit && (
        <NoticeLine>Students have started. You can still correct a right answer; marks are worked out again.</NoticeLine>
      )}
      <ErrorLine>{error}</ErrorLine>

      {exam.questions.length === 0 && !editing && (
        <div className={`${cardCls} p-10 text-center text-sm text-zinc-500`}>
          No questions yet. Add them one by one, or paste many together.
        </div>
      )}

      {exam.questions.map((q, i) =>
        editing && "id" in editing && editing.id === q.id ? (
          <QuestionEditor key={q.id} exam={exam} question={q} onSaved={saved} onClose={() => setEditing(null)} />
        ) : (
          <div key={q.id} className={`${cardCls} p-5`}>
            <div className="flex items-start gap-4">
              <span className="text-sm font-bold text-[#facc15] pt-0.5">{i + 1}.</span>
              <div className="flex-1 min-w-0">
                <QuestionText question={q} className="text-sm font-medium text-white" />
                <p className="text-xs text-zinc-500 mt-1">
                  {questionTypeLabel(q.type)}, {fmtMarks(q.marks)} {q.marks === 1 ? "mark" : "marks"}
                </p>
                <QuestionImage url={q.image_url} />
                {isAuto(q.type) && (
                  <div className="mt-3">
                    <AnswerKey question={q} />
                  </div>
                )}
                {q.explanation && (
                  <p className="text-xs text-zinc-400 mt-3 whitespace-pre-wrap break-words">
                    <span className="font-semibold text-zinc-300">{isAuto(q.type) ? "Why: " : "Model answer: "}</span>
                    {q.explanation}
                  </p>
                )}
              </div>
              {canEdit && (
                <div className="flex flex-col sm:flex-row -mr-2 -mt-1 shrink-0">
                  {!locked && (
                    <>
                      <button type="button" className={iconBtn} disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move question ${i + 1} up`} title="Move up">
                        <ArrowUp className="w-4 h-4" />
                      </button>
                      <button type="button" className={iconBtn} disabled={busy || i === exam.questions.length - 1} onClick={() => move(i, 1)} aria-label={`Move question ${i + 1} down`} title="Move down">
                        <ArrowDown className="w-4 h-4" />
                      </button>
                    </>
                  )}
                  <button type="button" className={iconBtn} disabled={busy} onClick={() => setEditing({ id: q.id })} aria-label={`Change question ${i + 1}`} title="Change">
                    <Pencil className="w-4 h-4" />
                  </button>
                  {!locked && (
                    <button type="button" className={`${iconBtn} hover:text-red-400`} disabled={busy} onClick={() => { setRemoveError(""); setRemoving(q); }} aria-label={`Remove question ${i + 1}`} title="Remove">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        ),
      )}

      {editing && "fresh" in editing && (
        <QuestionEditor
          key={editing.fresh}
          exam={exam}
          defaultMarks={last?.marks ?? 1}
          onSaved={saved}
          onClose={() => setEditing(null)}
        />
      )}
      {canEdit && !locked && !editing && exam.questions.length > 2 && (
        <button type="button" className={`${secondaryBtn} w-full`} onClick={() => setEditing({ fresh: Date.now() })}>
          <Plus className="w-4 h-4" /> Add question
        </button>
      )}

      {pasting && (
        <PasteQuestions
          exam={exam}
          onSaved={(next) => {
            onChange(next);
            setPasting(false);
          }}
          onClose={() => setPasting(false)}
        />
      )}
      {removing && (
        <ConfirmModal
          title="Remove this question?"
          confirmLabel="Remove"
          danger
          busy={busy}
          error={removeError}
          onConfirm={remove}
          onClose={() => setRemoving(null)}
        >
          <span className="line-clamp-4 break-words">{removing.text}</span>
        </ConfirmModal>
      )}
    </div>
  );
}
