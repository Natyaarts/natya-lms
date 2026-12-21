"use client";

// Under a recorded-course video: the Complete button and the video's questions.
import { useEffect, useState } from "react";
import { Check, CheckCircle2, Lightbulb, Loader2, RotateCcw } from "lucide-react";
import { type LessonState, answerQuestion, completeLesson, getLessonState, watchAgainLabel } from "@/lib/lessonQuestions";

interface Props {
  lessonId: number;
  /** From the course outline. */
  completed: boolean;
  /** True once the player has reported that the video was watched to the end. */
  watched: boolean;
  courseCompleted: boolean;
  onCompleted: () => void;
  onWatchAgain: (seconds: number) => void;
}

const primary =
  "inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-[#facc15] text-black text-sm font-semibold hover:bg-yellow-400 disabled:opacity-40 disabled:hover:bg-[#facc15] transition-colors";

const plural = (n: number) => `${n} question${n === 1 ? "" : "s"}`;

export default function LessonCompletePanel({ lessonId, completed, watched, courseCompleted, onCompleted, onWatchAgain }: Props) {
  const [state, setState] = useState<LessonState | null>(null);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  // Asked again when the player reports the end: only then does the server send the questions.
  useEffect(() => {
    let stop = false;
    getLessonState(lessonId).then(
      (s) => !stop && setState(s),
      (e: Error) => !stop && setError(e.message),
    );
    return () => {
      stop = true;
    };
  }, [lessonId, watched, completed]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (completed || state?.completed) {
    return (
      <div role="status" className="mt-8 flex items-center gap-3 rounded-2xl border border-green-500/25 bg-green-500/10 px-5 py-4">
        <CheckCircle2 className="w-5 h-5 text-green-400 shrink-0" aria-hidden />
        <p className="text-sm font-semibold text-green-300">
          {courseCompleted ? "Video completed. You have finished the whole course." : "Video completed"}
        </p>
      </div>
    );
  }
  if (!state) {
    return error ? <p role="alert" className="mt-8 text-sm text-red-300">{error}</p> : null;
  }

  const index = state.questions.findIndex((q) => !q.correct);
  const question = open && index >= 0 ? state.questions[index] : null;

  const complete = () => {
    if (state.questions_left > 0) return setOpen(true);
    run(async () => {
      setState(await completeLesson(lessonId));
      onCompleted();
    });
  };

  if (!question) {
    let message = "You have watched this video.";
    if (!state.watched) {
      message = state.question_count
        ? `Watch the video to the end, then answer ${plural(state.question_count)} to complete it.`
        : "Watch the video to the end to complete it.";
    } else if (state.questions_left) {
      message = `Answer ${plural(state.questions_left)} to complete this video.`;
    }
    return (
      <div className="mt-8 rounded-2xl border border-white/10 bg-white/[0.03] px-5 py-4 flex flex-col sm:flex-row sm:items-center gap-4">
        <div className="flex-1">
          <p className="text-sm text-zinc-300">{message}</p>
          {error && <p role="alert" className="mt-1 text-sm text-red-300">{error}</p>}
        </div>
        <button type="button" onClick={complete} disabled={!state.watched || busy} className={primary}>
          {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Check className="w-4 h-4" aria-hidden />}
          Complete this video
        </button>
      </div>
    );
  }

  const check = () =>
    run(async () => {
      const result = await answerQuestion(lessonId, question.id, chosen);
      setState(result.state);
      setChosen([]);
      if (result.state.completed) onCompleted();
    });
  const toggle = (id: number) =>
    setChosen((list) => {
      if (!question.choose_many) return [id];
      return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
    });
  const help = question.help;

  return (
    <section aria-label="Questions about this video" className="mt-8 rounded-2xl border border-white/10 bg-white/[0.03] p-5 md:p-6">
      <p className="text-xs font-semibold text-zinc-400">
        Question {index + 1} of {state.question_count}
      </p>
      <fieldset disabled={busy} className="mt-2 min-w-0">
        <legend className="text-base md:text-lg font-semibold text-white whitespace-pre-line break-words">{question.text}</legend>
        {question.choose_many && <p className="mt-1 text-xs text-zinc-400">Choose all the correct answers.</p>}
        <div className="mt-4 space-y-2">
          {question.options.map((o) => {
            const on = chosen.includes(o.id);
            return (
              <label
                key={o.id}
                className={`flex items-center gap-3 rounded-xl border px-4 py-3 text-sm cursor-pointer transition-colors ${
                  on ? "border-[#facc15]/60 bg-[#facc15]/10 text-white" : "border-white/10 text-zinc-300 hover:border-white/25"
                }`}
              >
                <input
                  type={question.choose_many ? "checkbox" : "radio"}
                  name={`question-${question.id}`}
                  checked={on}
                  onChange={() => toggle(o.id)}
                  className="w-4 h-4 accent-[#facc15] shrink-0"
                />
                <span className="min-w-0 break-words">{o.text}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {help && (
        <div role="alert" className="mt-4 rounded-xl border border-amber-400/25 bg-amber-400/10 p-4">
          <p className="text-sm font-semibold text-amber-200">Not correct yet. Try again.</p>
          {help.hint && (
            <p className="mt-1.5 flex gap-2 text-sm text-zinc-200">
              <Lightbulb className="w-4 h-4 mt-0.5 text-amber-300 shrink-0" aria-hidden />
              <span className="whitespace-pre-line min-w-0 break-words">{help.hint}</span>
            </p>
          )}
          {help.watch_from !== null && (
            <button
              type="button"
              onClick={() => onWatchAgain(help.watch_from as number)}
              className="mt-3 inline-flex items-center gap-2 px-4 py-2 rounded-full border border-amber-300/40 text-sm font-semibold text-amber-200 hover:bg-amber-400/10"
            >
              <RotateCcw className="w-4 h-4" aria-hidden />
              {watchAgainLabel(help)}
            </button>
          )}
        </div>
      )}
      {error && <p role="alert" className="mt-4 text-sm text-red-300">{error}</p>}

      <button type="button" onClick={check} disabled={busy || chosen.length === 0} className={`${primary} mt-5`}>
        {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden />}
        Check answer
      </button>
    </section>
  );
}
