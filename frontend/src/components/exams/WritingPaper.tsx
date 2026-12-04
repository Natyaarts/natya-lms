"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { Check, ChevronLeft, ChevronRight, Clock, Loader2, Upload, WifiOff } from "lucide-react";
import { fmtLeft, fmtMarks, isChoice, isMedia, plural } from "@/lib/exams";
import {
  deleteAnswerFile,
  getAttempt,
  getAttemptClock,
  submitAttempt,
  uploadAnswerFile,
  uploadBigFile,
  ApiError,
  FORM_UPLOAD_LIMIT,
  type AnswerDraft,
  type AnswerFile,
  type GivenAnswer,
  type MyPaper,
  type PaperClock,
  type PaperQuestion,
  type QuestionType,
} from "@/lib/examsApi";
import AnswerFiles from "./AnswerFiles";
import { BlanksInput, MatchInput, NumberInput, OrderInput } from "./AnswerInputs";
import { hasAnswer, QuestionText } from "./AnswerView";
import Recorder from "./Recorder";
import { readUnsaved, useAnswerSaver, type SaveState } from "./useAnswerSaver";
import {
  cardCls,
  ConfirmModal,
  ErrorLine,
  errorMessage,
  inputCls,
  PlainText,
  primaryBtn,
  QuestionImage,
  secondaryBtn,
  useLeaveWarning,
} from "./ui";

const MB = 1024 * 1024;

/** What can be uploaded for each kind of question. The server checks the same. */
const UPLOADS = {
  files: { types: /\.(jpe?g|png|webp|pdf)$/i, max: 20 * MB, limit: "20 MB", wrong: "Please choose a photo (JPG, PNG, WEBP) or a PDF." },
  audio: { types: /\.(mp3|m4a|aac|wav|ogg|oga|opus|webm)$/i, max: 100 * MB, limit: "100 MB", wrong: "Please choose an audio file (MP3, M4A, WAV, OGG or WEBM)." },
  video: { types: /\.(mp4|mov|m4v|webm|3gp|mkv)$/i, max: 1024 * MB, limit: "1 GB", wrong: "Please choose a video (MP4, MOV or WEBM)." },
};
const uploadsFor = (type: QuestionType) => (type === "AUDIO" ? UPLOADS.audio : type === "VIDEO" ? UPLOADS.video : UPLOADS.files);

// Some phones give a recording no ending in its name; the server goes by the ending.
const ENDINGS: Record<string, string> = {
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/3gpp": "3gp", "audio/mpeg": "mp3",
  "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac", "audio/wav": "wav", "audio/ogg": "ogg", "audio/webm": "webm",
};
function withEnding(file: File) {
  if (/\.[a-z0-9]{2,4}$/i.test(file.name)) return file;
  const ending = ENDINGS[file.type.split(";")[0]];
  return ending ? new File([file], `${file.name || "recording"}.${ending}`, { type: file.type }) : file;
}
// The teacher may give more time or end the exam while it is being written.
const CLOCK_MS = 30_000;
const RETRY_MS = 3000;

type Answers = Record<number, GivenAnswer>;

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
  const [uploading, setUploading] = useState<{ questionId: number; done: number; total: number; share: number | null } | null>(
    null,
  );
  const [pictures, setPictures] = useState(() => picturesOf(paper));
  const alive = useRef(true);
  const finishing = useRef(false);
  useLeaveWarning(Boolean(uploading));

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
    if (uploading) {
      setSubmitError("A file is still uploading. Please wait until it has finished.");
      return;
    }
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

  const change = (q: PaperQuestion, part: AnswerDraft, typing = false) => {
    setRefused((all) => ({ ...all, [q.id]: "" }));
    setAnswers((all) => ({ ...all, [q.id]: { ...all[q.id], ...part } }));
    queue(q.id, part, typing);
  };

  const setFiles = (questionId: number, files: AnswerFile[]) =>
    setAnswers((all) => ({ ...all, [questionId]: { ...all[questionId], files } }));

  const upload = (q: PaperQuestion, e: ChangeEvent<HTMLInputElement>) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = "";
    void sendFiles(q, files);
  };

  const sendFiles = async (q: PaperQuestion, chosen: File[]) => {
    if (chosen.length === 0 || uploading) return;
    setRefused((all) => ({ ...all, [q.id]: "" }));
    const rules = uploadsFor(q.type);
    for (const [i, picked] of chosen.entries()) {
      const file = withEnding(picked);
      setUploading({ questionId: q.id, done: i, total: chosen.length, share: null });
      let problem = "";
      if (!rules.types.test(file.name)) problem = rules.wrong;
      else if (file.size > rules.max) problem = `The file is too big. The limit is ${rules.limit}.`;
      else {
        try {
          const sent =
            isMedia(q.type) && file.size > FORM_UPLOAD_LIMIT
              ? await uploadBigFile(paper.id, q.id, file, (share) =>
                  setUploading({ questionId: q.id, done: i, total: chosen.length, share }),
                )
              : await uploadAnswerFile(paper.id, q.id, file);
          setFiles(q.id, sent.files);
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
  const answered = paper.questions.filter((q) => hasAnswer(answers[q.id])).length;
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
              <QuestionText question={question} className="text-base font-medium leading-relaxed" />
              <QuestionImage key={question.id} url={pictures[question.id] ?? question.image_url} onRenew={renewPictures} />
            </div>

            <AnswerBox
              key={question.id}
              question={question}
              answer={answers[question.id]}
              negative={paper.exam.negative_marks}
              disabled={submitting}
              uploading={uploading?.questionId === question.id ? uploadText(uploading) : ""}
              share={uploading?.questionId === question.id ? uploading.share : null}
              onChange={(part, typing) => change(question, part, typing)}
              onUpload={(e) => upload(question, e)}
              onRecorded={(file) => void sendFiles(question, [file])}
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
          waiting={Boolean(uploading)}
          error={submitError}
          onConfirm={submit}
          onClose={() => {
            if (!submitting) setAsking(false);
          }}
        >
          {uploading && (
            <span className="block mb-2 text-amber-400 font-semibold" role="status">
              A file is still uploading. You can submit when it has finished.
            </span>
          )}
          {answered === total ? (
            <>
              You have answered {total === 1 ? "the question" : `all ${total} questions`}. You can&apos;t change
              anything after this.
            </>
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

function uploadText({ done, total, share }: { done: number; total: number; share: number | null }) {
  const which = total > 1 ? ` ${done + 1} of ${total}` : "";
  return `Uploading${which}...${share === null ? "" : ` ${Math.floor(share * 100)}%`}`;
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

const DAY = 24 * 60 * 60_000;

function TimeLeft({ ms }: { ms: number }) {
  const low = ms < 5 * 60_000;
  // Work sent in by a last date can be days away, where a ticking clock would read 71:57:09.
  const days = Math.floor(ms / DAY);
  return (
    <span
      role="timer"
      aria-label="Time left"
      className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm sm:text-base font-bold tabular-nums border ${
        low ? "text-red-400 bg-red-500/10 border-red-500/30" : "text-white bg-white/5 border-white/10"
      }`}
    >
      <Clock className="w-4 h-4" aria-hidden="true" />
      {days >= 1 ? `${plural(days, "day")} left` : fmtLeft(ms)}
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
    const done = hasAnswer(answers[q.id]);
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
  share,
  onChange,
  onUpload,
  onRecorded,
  onRemoveFile,
}: {
  question: PaperQuestion;
  answer: GivenAnswer;
  negative: number;
  disabled: boolean;
  uploading: string;
  share: number | null;
  onChange: (part: AnswerDraft, typing?: boolean) => void;
  onUpload: (e: ChangeEvent<HTMLInputElement>) => void;
  onRecorded: (file: File) => void;
  onRemoveFile: (file: AnswerFile) => void;
}) {
  const response = answer.response ?? [];
  if (question.type === "BLANK") {
    return <BlanksInput question={question} value={response} disabled={disabled} onChange={(value) => onChange({ response: value }, true)} />;
  }
  if (question.type === "MATCH") {
    return <MatchInput question={question} value={response} disabled={disabled} onChange={(value) => onChange({ response: value })} />;
  }
  if (question.type === "ORDER") {
    return <OrderInput question={question} value={answer.selected} disabled={disabled} onChange={(value) => onChange({ selected: value })} />;
  }
  if (question.type === "NUMBER") {
    return <NumberInput value={answer.text} disabled={disabled} onChange={(value) => onChange({ text: value }, true)} />;
  }
  if (isMedia(question.type)) {
    const video = question.type === "VIDEO";
    const busy = disabled || Boolean(uploading);
    return (
      <div className="space-y-4">
        <p className="text-xs text-zinc-500">
          {video
            ? "Record a video here, or choose one from your phone or computer (up to 1 GB)."
            : "Record your answer here, or choose an audio file (up to 100 MB)."}{" "}
          You can add up to 5. Keep this page open until the upload has finished.
        </p>
        <AnswerFiles files={answer.files} sound={!video} onRemove={onRemoveFile} disabled={busy} />
        {uploading && <UploadBar label={uploading} share={share} />}
        <div className="flex flex-wrap items-start gap-2">
          <Recorder kind={video ? "video" : "audio"} disabled={busy || answer.files.length >= 5} onKeep={onRecorded} />
          <label className={`${secondaryBtn} cursor-pointer ${busy || answer.files.length >= 5 ? "opacity-50 pointer-events-none" : ""}`}>
            <Upload className="w-4 h-4" />
            {video ? "Choose a video" : "Choose an audio file"}
            <input type="file" accept={video ? "video/*" : "audio/*"} className="sr-only" disabled={busy} onChange={onUpload} />
          </label>
        </div>
      </div>
    );
  }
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

function UploadBar({ label, share }: { label: string; share: number | null }) {
  return (
    <div className="space-y-1.5" role="status">
      <p className="text-sm text-zinc-300 flex items-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> {label}
      </p>
      {share !== null && (
        <div className="h-2 rounded-full bg-white/10 overflow-hidden max-w-md">
          <div className="h-full bg-[#facc15] transition-[width]" style={{ width: `${Math.floor(share * 100)}%` }} />
        </div>
      )}
    </div>
  );
}
