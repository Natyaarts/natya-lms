"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import AnswerFiles from "@/components/exams/AnswerFiles";
import OptionList from "@/components/exams/OptionList";
import {
  cardCls,
  ErrorLine,
  errorMessage,
  inputCls,
  labelCls,
  LoadProblem,
  NoticeLine,
  PassPill,
  Pill,
  PlainText,
  primaryBtn,
  QuestionImage,
  secondaryBtn,
  Spinner,
  useLeaveWarning,
} from "@/components/exams/ui";
import { fmtMarks, fmtWhen, isChoice } from "@/lib/exams";
import { getPaper, savePaper, type MarkingPaper, type PaperQuestion } from "@/lib/examsApi";

interface Entry {
  marks: string;
  feedback: string;
}

const written = (paper: MarkingPaper) => paper.questions.filter((q) => !isChoice(q.type));
const isBlank = (q: PaperQuestion) => !q.answer.text.trim() && q.answer.files.length === 0;
const entriesOf = (paper: MarkingPaper): Record<number, Entry> =>
  Object.fromEntries(
    written(paper).map((q) => [
      q.id,
      { marks: q.answer.marks === null || q.answer.marks === undefined ? "" : String(q.answer.marks), feedback: q.answer.feedback ?? "" },
    ]),
  );

/** One student's paper: read it, and mark its written answers. */
export default function MarkPaperPage() {
  const params = useParams<{ id: string; attemptId: string }>();
  const router = useRouter();
  const attemptId = Number(params.attemptId);
  const back = `/admin/exams/${params.id}`;
  const [paper, setPaper] = useState<MarkingPaper | null>(null);
  const [entries, setEntries] = useState<Record<number, Entry>>({});
  const [remarks, setRemarks] = useState("");
  const [loadError, setLoadError] = useState<unknown>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  const show = useCallback((next: MarkingPaper) => {
    setPaper(next);
    setEntries(entriesOf(next));
    setRemarks(next.remarks);
  }, []);

  const load = useCallback(async () => {
    try {
      show(await getPaper(attemptId));
      setLoadError(null);
    } catch (e) {
      setLoadError(e);
    }
  }, [attemptId, show]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state changes after the reply
    void load();
  }, [load]);

  const unsaved =
    paper !== null && (remarks !== paper.remarks || JSON.stringify(entries) !== JSON.stringify(entriesOf(paper)));
  useLeaveWarning(unsaved);

  // After "Save and open next paper" the old paper must not stay on screen with the new address.
  if (!paper || paper.id !== attemptId) {
    return loadError ? (
      <LoadProblem error={loadError} onRetry={load} signIn="/admin/login" />
    ) : (
      <Spinner label="Loading paper..." />
    );
  }

  const change = (id: number, part: Partial<Entry>) => {
    setMessage("");
    setError("");
    setEntries((all) => ({ ...all, [id]: { ...all[id], ...part } }));
  };
  const toMark = written(paper);
  const left = toMark.filter((q) => entries[q.id]?.marks === "").length;
  const writing = paper.status === "IN_PROGRESS";

  const save = async (next: boolean) => {
    if (saving) return;
    const bad = toMark.find((q) => {
      const value = entries[q.id].marks;
      return value !== "" && !(Number(value) >= 0 && Number(value) <= q.marks);
    });
    if (bad) {
      setError(`Question ${paper.questions.indexOf(bad) + 1}: marks must be from 0 to ${fmtMarks(bad.marks)}.`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const saved = await savePaper(attemptId, {
        answers: toMark.map((q) => ({
          question_id: q.id,
          marks: entries[q.id].marks === "" ? null : Number(entries[q.id].marks),
          feedback: entries[q.id].feedback.trim(),
        })),
        remarks: remarks.trim(),
      });
      if (next && saved.next_to_mark) {
        setMessage("");
        router.push(`${back}/papers/${saved.next_to_mark}`);
        return;
      }
      show(saved);
      setMessage(saved.status === "MARKED" ? "Saved. This paper is fully marked." : "Saved. Some answers still need marks.");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto pb-24 space-y-5">
      <Link
        href={back}
        onClick={(e) => {
          if (unsaved && !window.confirm("The marks are not saved. Leave without saving them?")) e.preventDefault();
        }}
        className="inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white"
      >
        <ArrowLeft className="w-4 h-4" /> {paper.exam_title}
      </Link>

      <div className={`${cardCls} p-5 flex flex-wrap items-center justify-between gap-4`}>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold break-words">{paper.student.name}</h1>
          <p className="text-sm text-zinc-500 mt-1">
            {paper.submitted_at ? `Submitted ${fmtWhen(paper.submitted_at)}` : "Still writing"}
            {paper.auto_submitted && " (time ran out)"}
            {paper.number > 1 && `, try ${paper.number}`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {paper.status === "MARKED" ? (
            <>
              <p className="text-xl font-bold whitespace-nowrap">
                {fmtMarks(paper.score)} <span className="text-sm text-zinc-500">/ {fmtMarks(paper.max_score)} ({fmtMarks(paper.percentage)}%)</span>
              </p>
              {paper.passed !== null && <PassPill passed={paper.passed} />}
            </>
          ) : (
            <Pill className="bg-amber-500/10 text-amber-400 border-amber-500/20">{writing ? "Writing now" : "To be marked"}</Pill>
          )}
        </div>
      </div>
      {writing && <NoticeLine>This student is still writing. You can mark the paper after it is submitted.</NoticeLine>}

      {paper.questions.map((q, i) => (
        <div key={q.id} className={`${cardCls} p-5`}>
          <div className="flex items-start gap-4">
            <span className="text-sm font-bold text-[#facc15] pt-0.5">{i + 1}.</span>
            <div className="flex-1 min-w-0 space-y-3">
              <div>
                <PlainText text={q.text} className="text-sm font-medium text-white" />
                <QuestionImage url={q.image_url} />
              </div>
              {isChoice(q.type) ? (
                <>
                  <OptionList options={q.options} selected={q.answer.selected} />
                  <p className="text-sm text-zinc-400">
                    {q.answer.selected.length === 0 && "Not answered. "}
                    <span className="font-semibold text-white">{fmtMarks(q.answer.marks)}</span> / {fmtMarks(q.marks)}
                  </p>
                </>
              ) : (
                <>
                  {isBlank(q) ? (
                    <p className="text-sm text-zinc-500">Not answered.</p>
                  ) : (
                    <div className="bg-black/30 border border-white/5 rounded-xl p-4 space-y-3">
                      {q.answer.text.trim() && <PlainText text={q.answer.text} className="text-sm text-zinc-200 leading-relaxed" />}
                      <AnswerFiles files={q.answer.files} />
                    </div>
                  )}
                  {q.explanation && (
                    <p className="text-xs text-zinc-400 whitespace-pre-wrap break-words">
                      <span className="font-semibold text-zinc-300">Model answer: </span>
                      {q.explanation}
                    </p>
                  )}
                  {!writing && entries[q.id] && (
                    <div className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)]">
                      <div>
                        <label htmlFor={`marks-${q.id}`} className={labelCls}>Marks (out of {fmtMarks(q.marks)})</label>
                        <div className="flex items-center gap-2">
                          <input
                            id={`marks-${q.id}`}
                            type="number"
                            min="0"
                            max={q.marks}
                            step="0.5"
                            value={entries[q.id].marks}
                            onChange={(e) => change(q.id, { marks: e.target.value })}
                            className={`${inputCls} w-24`}
                          />
                          <button type="button" className={`${secondaryBtn} px-3`} onClick={() => change(q.id, { marks: String(q.marks) })}>Full</button>
                          <button type="button" className={`${secondaryBtn} px-3`} onClick={() => change(q.id, { marks: "0" })}>0</button>
                        </div>
                      </div>
                      <div>
                        <label htmlFor={`feedback-${q.id}`} className={labelCls}>Note for the student (optional)</label>
                        <input
                          id={`feedback-${q.id}`}
                          value={entries[q.id].feedback}
                          maxLength={2000}
                          onChange={(e) => change(q.id, { feedback: e.target.value })}
                          className={inputCls}
                        />
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      ))}

      {!writing && (
        <div className={`${cardCls} p-5 space-y-4`}>
          <div>
            <label htmlFor="paper-remarks" className={labelCls}>Remarks on the whole paper (optional)</label>
            <textarea
              id="paper-remarks"
              rows={3}
              maxLength={2000}
              value={remarks}
              onChange={(e) => {
                setMessage("");
                setRemarks(e.target.value);
              }}
              className={inputCls}
            />
          </div>
          <ErrorLine>{error}</ErrorLine>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={primaryBtn} disabled={saving} onClick={() => save(false)}>
              {saving ? "Saving..." : "Save"}
            </button>
            {paper.next_to_mark && (
              <button type="button" className={secondaryBtn} disabled={saving} onClick={() => save(true)}>Save and open next paper</button>
            )}
            {message ? (
              <span className="text-sm text-green-400" role="status">{message}</span>
            ) : (
              left > 0 && <span className="text-sm text-amber-400">{left} {left === 1 ? "answer" : "answers"} without marks</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
