"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Clock, Loader2, Upload, WifiOff } from "lucide-react";
import { fmtLeft, fmtMarks, isChoice, plural } from "@/lib/exams";
import {
  deleteAnswerFile,
  getAttempt,
  getAttemptClock,
  submitAttempt,
  uploadAnswerFile,
  ApiError,
  type AnswerFile,
  type GivenAnswer,
  type MyPaper,
  type PaperClock,
  type PaperQuestion,
} from "@/lib/examsApi";
import AnswerFiles from "./AnswerFiles";
import { readUnsaved, useAnswerSaver, type SaveState } from "./useAnswerSaver";
import { cardCls, ConfirmModal, ErrorLine, errorMessage, inputCls, PlainText, primaryBtn, QuestionImage, secondaryBtn } from "./ui";

const MAX_FILE_BYTES = 20 * 1024 * 1024;
const FILE_TYPES = /\.(jpe?g|png|webp|pdf)$/i;
// The teacher may give more time or end the exam while it is being written.
const CLOCK_MS = 30_000;
const RETRY_MS = 3000;

type Answers = Record<number, GivenAnswer>;

const isAnswered = (a: GivenAnswer) => a.selected.length > 0 || a.text.trim() !== "" || a.files.length > 0;

/** What the server has, with answers this browser had not sent yet on top. */
function startingAnswers(paper: MyPaper): Answers {
  const unsaved = readUnsaved(paper.id);
  return Object.fromEntries(
    paper.questions.map((q) => {
      const draft = unsaved.get(q.id);
      return [q.id, draft ? { ...q.answer, ...draft } : q.answer];
    }),
  );
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export default function WritingPaper({ paper, onFinished }: { paper: MyPaper; onFinished: (paper: MyPaper) => void }) {
  const [answers, setAnswers] = useState<Answers>(() => startingAnswers(paper));
  const [index, setIndex] = useState(0);
  const [clock, setClock] = useState(() => readClock(paper.deadline ?? null, paper.server_now ?? null));
  const [now, setNow] = useState(() => Date.now());
  const [asking, setAsking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [refused, setRefused] = useState<Record<number, string>>({});
  const [uploading, setUploading] = useState<{ questionId: number; done: number; total: number } | null>(null);
  const [pictures, setPictures] = useState(() => picturesOf(paper));
  const alive = useRef(true);
  const finishing = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Already submitted elsewhere, or time ran out on the server: show what it became. */
  const reload = useCallback(async () => {
    while (alive.current) {
      try {
        onFinished(await getAttempt(paper.id));
        return;
      } catch {
        await sleep(RETRY_MS);
      }
    }
  }, [paper.id, onFinished]);

  const applyClock = useCallback(
    (next: PaperClock) => {
      if (next.status !== "IN_PROGRESS") {
        if (!finishing.current) {
          finishing.current = true;
          setSubmitting(true);
          void reload();
        }
        return;
      }
      setClock(readClock(next.deadline, next.server_now));
    },
    [reload],
  );

  const { state, queue, flush, forget } = useAnswerSaver({
    attemptId: paper.id,
    onClock: applyClock,
    onClosed: () => {
      finishing.current = true;
      setSubmitting(true);
      void reload();
    },
    onRefused: (questionId, message) => setRefused((all) => ({ ...all, [questionId]: message })),
  });

  // Answers left over from a closed or reloaded page go out first.
  useEffect(() => {
    const known = new Set(paper.questions.map((q) => q.id));
    for (const [questionId, draft] of readUnsaved(paper.id)) if (known.has(questionId)) queue(questionId, draft);
  }, [paper.id, paper.questions, queue]);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 500);
    const check = setInterval(() => {
      getAttemptClock(paper.id).then(applyClock, () => undefined);
    }, CLOCK_MS);
    return () => {
      clearInterval(tick);
      clearInterval(check);
    };
  }, [paper.id, applyClock]);

  const left = clock.deadline === null ? null : clock.deadline - (now + clock.offset);
  const over = left !== null && left <= 0;

  const timeOver = useCallback(async () => {
    if (finishing.current) return;
    finishing.current = true;
    setAsking(false);
    setSubmitting(true);
    while (alive.current) {
      try {
        // Did the teacher give more time meanwhile?
        const current = await getAttemptClock(paper.id);
        const ends = current.deadline === null ? null : Date.parse(current.deadline);
        if (current.status === "IN_PROGRESS" && (ends === null || ends > Date.parse(current.server_now))) {
          finishing.current = false;
          setSubmitting(false);
          setSubmitError("");
          setClock(readClock(current.deadline, current.server_now));
          return;
        }
        await flush();
        const done = await submitAttempt(paper.id);
        forget();
        onFinished(done);
        return;
      } catch (e) {
        if (e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 429) {
          setSubmitError(e.message);
          return;
        }
        setSubmitError("No connection. Trying again...");
        await sleep(RETRY_MS);
      }
    }
  }, [paper.id, flush, forget, onFinished]);

  useEffect(() => {
    if (over) void timeOver();
  }, [over, timeOver]);

  const submit = async () => {
    if (finishing.current) return;
    finishing.current = true;
    setSubmitting(true);
    setSubmitError("");
    try {
      if (!(await flush())) throw new Error("Some answers are not saved yet. Please check your internet and try again.");
      const done = await submitAttempt(paper.id);
      forget();
      onFinished(done);
    } catch (e) {
      setSubmitError(errorMessage(e));
      finishing.current = false;
      setSubmitting(false);
    }
  };

  const change = (q: PaperQuestion, part: { selected: number[] } | { text: string }, typing = false) => {
    setRefused((all) => ({ ...all, [q.id]: "" }));
    setAnswers((all) => ({ ...all, [q.id]: { ...all[q.id], ...part } }));
    queue(q.id, part, typing);
  };

  const setFiles = (questionId: number, files: AnswerFile[]) =>
    setAnswers((all) => ({ ...all, [questionId]: { ...all[questionId], files } }));

  const upload = async (q: PaperQuestion, e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    if (files.length === 0 || uploading) return;
    setRefused((all) => ({ ...all, [q.id]: "" }));
    for (const [i, file] of files.entries()) {
      setUploading({ questionId: q.id, done: i, total: files.length });
      let problem = "";
      if (!FILE_TYPES.test(file.name)) problem = "Please choose a photo (JPG, PNG, WEBP) or a PDF.";
      else if (file.size > MAX_FILE_BYTES) problem = "The file is too big. The limit is 20 MB.";
      else {
        try {
          setFiles(q.id, (await uploadAnswerFile(paper.id, q.id, file)).files);
        } catch (err) {
          if (err instanceof ApiError && err.code === "handed_in") void reload();
          problem = errorMessage(err);
        }
      }
      if (problem) {
        setRefused((all) => ({ ...all, [q.id]: `${file.name}: ${problem}` }));
        break;
      }
    }
    setUploading(null);
  };

  const removeFile = async (q: PaperQuestion, file: AnswerFile) => {
    try {
      setFiles(q.id, (await deleteAnswerFile(paper.id, file.id)).files);
    } catch (err) {
      setRefused((all) => ({ ...all, [q.id]: errorMessage(err) }));
    }
  };

  /** Links to pictures end after some hours, and the internet may have been away. */
  const renewPictures = async () => {
    const latest = await getAttempt(paper.id).catch(() => null);
    if (latest?.status === "IN_PROGRESS") setPictures(picturesOf(latest));
  };

  const go = (to: number) => {
    setIndex(to);
    window.scrollTo({ top: 0 });
  };

  const question = paper.questions[index];
  const answered = paper.questions.filter((q) => isAnswered(answers[q.id])).length;
  const total = paper.questions.length;
  const lastOne = index === total - 1;

  return (
    <div className="min-h-dvh bg-black text-white pb-28">
      <header className="sticky top-0 z-30 bg-[#09090b] border-b border-white/10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm sm:text-base font-bold truncate">{paper.exam.title}</p>
            <SavedLine state={state} />
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {left !== null && <TimeLeft ms={left} />}
            <button type="button" className={primaryBtn} disabled={submitting} onClick={() => { setSubmitError(""); setAsking(true); }}>
              Submit
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 grid gap-5 lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
        <div className="space-y-4 min-w-0">
          {paper.exam.instructions && (
            <details className={`${cardCls} px-5 py-3 text-sm`}>
              <summary className="cursor-pointer font-semibold text-zinc-300">Instructions</summary>
              <PlainText text={paper.exam.instructions} className="text-zinc-400 mt-2" />
            </details>
          )}

          <nav aria-label="Questions" className="lg:hidden flex gap-2 overflow-x-auto no-scrollbar -mx-1 px-1 py-1">
            <Numbers questions={paper.questions} answers={answers} index={index} onChoose={go} />
          </nav>

          <section className={`${cardCls} p-5 sm:p-6 space-y-5`} aria-label={`Question ${index + 1}`}>
            <div className="flex items-start justify-between gap-4">
              <p className="text-sm font-bold text-[#facc15]">Question {index + 1} of {total}</p>
              <p className="text-xs text-zinc-500 whitespace-nowrap">
                {fmtMarks(question.marks)} {question.marks === 1 ? "mark" : "marks"}
              </p>
            </div>
            <div>
              <PlainText text={question.text} className="text-base font-medium leading-relaxed" />
              <QuestionImage key={question.id} url={pictures[question.id] ?? question.image_url} onRenew={renewPictures} />
            </div>

            <AnswerBox
              key={question.id}
              question={question}
              answer={answers[question.id]}
              negative={paper.exam.negative_marks}
              disabled={submitting}
              uploading={uploading?.questionId === question.id ? `Uploading ${uploading.done + 1} of ${uploading.total}...` : ""}
              onChange={(part, typing) => change(question, part, typing)}
              onUpload={(e) => upload(question, e)}
              onRemoveFile={(f) => removeFile(question, f)}
            />
            <ErrorLine>{refused[question.id]}</ErrorLine>
          </section>

          <div className="flex items-center justify-between gap-3">
            <button type="button" className={secondaryBtn} disabled={index === 0} onClick={() => go(index - 1)}>
              <ChevronLeft className="w-4 h-4" /> Previous
            </button>
            {lastOne ? (
              <button type="button" className={primaryBtn} disabled={submitting} onClick={() => { setSubmitError(""); setAsking(true); }}>
                Submit
              </button>
            ) : (
              <button type="button" className={primaryBtn} onClick={() => go(index + 1)}>
                Next <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <aside className={`${cardCls} p-5 hidden lg:block sticky top-20`}>
          <p className="text-sm font-semibold mb-3">{answered} of {total} answered</p>
          <nav aria-label="All questions" className="grid grid-cols-5 gap-2 max-h-[60vh] overflow-y-auto p-1 -m-1">
            <Numbers questions={paper.questions} answers={answers} index={index} onChoose={go} />
          </nav>
        </aside>
      </div>

      {submitting && !asking && (
        <div className="fixed inset-0 z-40 bg-black/70 backdrop-blur-sm flex items-center justify-center p-6">
          <div className={`${cardCls} p-8 text-center max-w-sm`} role="status">
            <Loader2 className="w-8 h-8 mx-auto mb-4 animate-spin text-[#facc15]" />
            <p className="font-semibold text-white">{over ? "Time is over. Submitting your answers..." : "Please wait..."}</p>
            {submitError && <p className="text-sm text-zinc-400 mt-2">{submitError}</p>}
          </div>
        </div>
      )}
      {asking && (
        <ConfirmModal
          title="Submit your answers?"
          confirmLabel="Submit"
          busy={submitting}
          error={submitError}
          onConfirm={submit}
          onClose={() => {
            if (!submitting) setAsking(false);
          }}
        >
          {answered === total ? (
            <>You have answered all {total} questions. You can&apos;t change them after this.</>
          ) : (
            <>
              You have answered {answered} of {total}.{" "}
              <span className="text-amber-400 font-semibold">{plural(total - answered, "question")} not answered.</span>{" "}
              You can&apos;t change anything after this.
            </>
          )}
        </ConfirmModal>
      )}
    </div>
  );
}

const picturesOf = (paper: MyPaper): Record<number, string | null> =>
  Object.fromEntries(paper.questions.map((q) => [q.id, q.image_url]));

/** The deadline, and how far this device's clock is from the server's. */
function readClock(deadline: string | null, serverNow: string | null) {
  return {
    deadline: deadline ? Date.parse(deadline) : null,
    offset: serverNow ? Date.parse(serverNow) - Date.now() : 0,
  };
}

function TimeLeft({ ms }: { ms: number }) {
  const low = ms < 5 * 60_000;
  return (
    <span
      role="timer"
      aria-label="Time left"
      className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm sm:text-base font-bold tabular-nums border ${
        low ? "text-red-400 bg-red-500/10 border-red-500/30" : "text-white bg-white/5 border-white/10"
      }`}
    >
      <Clock className="w-4 h-4" aria-hidden="true" />
      {fmtLeft(ms)}
    </span>
  );
}

function SavedLine({ state }: { state: SaveState }) {
  if (state === "offline") {
    return (
      <p className="text-xs text-amber-400 flex items-center gap-1.5" role="status">
        <WifiOff className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> Not saved, trying again
      </p>
    );
  }
  return (
    <p className="text-xs text-zinc-500 flex items-center gap-1.5" role="status">
      {state === "saving" ? "Saving..." : <><Check className="w-3.5 h-3.5 text-green-400 shrink-0" aria-hidden="true" /> Saved</>}
    </p>
  );
}

function Numbers({
  questions,
  answers,
  index,
  onChoose,
}: {
  questions: PaperQuestion[];
  answers: Answers;
  index: number;
  onChoose: (index: number) => void;
}) {
  return questions.map((q, i) => {
    const done = isAnswered(answers[q.id]);
    return (
      <button
        key={q.id}
        type="button"
        onClick={() => onChoose(i)}
        aria-label={`Question ${i + 1}${done ? ", answered" : ", not answered"}`}
        aria-current={i === index ? "true" : undefined}
        className={`w-10 h-10 shrink-0 rounded-lg text-sm font-semibold border transition-colors ${
          done ? "bg-green-500/15 text-green-400 border-green-500/30" : "bg-white/5 text-zinc-400 border-white/10"
        } ${i === index ? "ring-2 ring-[#facc15]" : "hover:bg-white/10"}`}
      >
        {i + 1}
      </button>
    );
  });
}

function AnswerBox({
  question,
  answer,
  negative,
  disabled,
  uploading,
  onChange,
  onUpload,
  onRemoveFile,
}: {
  question: PaperQuestion;
  answer: GivenAnswer;
  negative: number;
  disabled: boolean;
  uploading: string;
  onChange: (part: { selected: number[] } | { text: string }, typing?: boolean) => void;
  onUpload: (e: ChangeEvent<HTMLInputElement>) => void;
  onRemoveFile: (file: AnswerFile) => void;
}) {
  if (isChoice(question.type)) {
    const single = question.type === "SINGLE";
    return (
      <fieldset disabled={disabled} className="space-y-2">
        <legend className="text-xs text-zinc-500 mb-2">
          {single ? "Choose one answer." : "Choose one or more answers."}
          {negative > 0 && ` ${fmtMarks(negative)} ${negative === 1 ? "mark is" : "marks are"} cut for a wrong answer.`}
        </legend>
        {question.options.map((o, i) => {
          const chosen = answer.selected.includes(o.id);
          return (
            <label
              key={o.id}
              className={`flex items-start gap-3 px-4 py-3 rounded-xl border cursor-pointer transition-colors ${
                chosen ? "border-[#facc15]/60 bg-[#facc15]/10" : "border-white/10 hover:bg-white/5"
              }`}
            >
              <input
                type={single ? "radio" : "checkbox"}
                name={`question-${question.id}`}
                checked={chosen}
                onChange={() =>
                  onChange({
                    selected: single
                      ? [o.id]
                      : chosen
                        ? answer.selected.filter((id) => id !== o.id)
                        : [...answer.selected, o.id],
                  })
                }
                className="w-5 h-5 accent-[#facc15] shrink-0 mt-0.5"
              />
              <span className="text-sm leading-relaxed min-w-0 break-words">
                <span className="font-semibold mr-2">{"ABCDEFGHIJ"[i]}.</span>
                {o.text}
              </span>
            </label>
          );
        })}
        {answer.selected.length > 0 && (
          <button type="button" className="text-sm text-zinc-400 hover:text-white underline" onClick={() => onChange({ selected: [] })}>
            Clear my answer
          </button>
        )}
      </fieldset>
    );
  }

  const typed = question.type !== "FILE";
  const files = question.type !== "SHORT";
  return (
    <div className="space-y-4">
      {typed && (
        <textarea
          value={answer.text}
          rows={question.type === "SHORT" ? 3 : 10}
          maxLength={20000}
          disabled={disabled}
          onChange={(e) => onChange({ text: e.target.value }, true)}
          placeholder="Type your answer"
          aria-label="Your answer"
          className={`${inputCls} text-base leading-relaxed`}
        />
      )}
      {files && (
        <div className="space-y-3">
          <p className="text-xs text-zinc-500">
            {typed ? "You can also add photos of your answer sheet, or a PDF." : "Add photos of your answer sheet, or a PDF."} Up to 10 files, 20 MB each.
          </p>
          <AnswerFiles files={answer.files} onRemove={onRemoveFile} disabled={disabled || Boolean(uploading)} />
          <label className={`${secondaryBtn} cursor-pointer ${disabled || uploading ? "opacity-50 pointer-events-none" : ""}`}>
            {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
            {uploading || "Add photos or PDF"}
            <input
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className="sr-only"
              disabled={disabled || Boolean(uploading)}
              onChange={onUpload}
            />
          </label>
        </div>
      )}
    </div>
  );
}
