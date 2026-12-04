"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import {
  cardCls,
  ConfirmModal,
  errorMessage,
  KindPill,
  LoadProblem,
  PassPill,
  PhasePill,
  PlainText,
  primaryBtn,
  secondaryBtn,
  Spinner,
} from "@/components/exams/ui";
import { examFacts, fmtMarks, fmtRange, fmtWhen, plural } from "@/lib/exams";
import { getMyExam, startExam, type MyExamDetail } from "@/lib/examsApi";

const REFRESH_MS = 20_000;

/** One exam before and after writing it. */
export default function MyExamPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = Number(params.id);
  const [exam, setExam] = useState<MyExamDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState("");

  const load = useCallback(async () => {
    try {
      setExam(await getMyExam(id));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state changes after the reply
    void load();
  }, [load]);

  // The Start button appears by itself when the exam opens.
  const waiting = exam?.phase === "UPCOMING";
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const start = async () => {
    if (busy) return;
    setBusy(true);
    setStartError("");
    try {
      const paper = await startExam(id);
      router.push(`/exams/attempt/${paper.id}`);
    } catch (e) {
      setStartError(errorMessage(e));
      setBusy(false);
      void load();
    }
  };

  return (
    <main className="min-h-screen bg-black text-white">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-28 pb-24 space-y-5">
        <Link href="/exams" className="inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white">
          <ArrowLeft className="w-4 h-4" /> Exams
        </Link>

        {!exam ? (
          error ? <LoadProblem error={error} onRetry={load} signIn="/login" /> : <Spinner label="Loading exam..." />
        ) : (
          <>
            <div className={`${cardCls} p-6`}>
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <PhasePill phase={exam.phase} />
                <KindPill kind={exam.kind} />
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold break-words">{exam.title}</h1>
              {exam.classes.length > 0 && <p className="text-sm text-zinc-400 mt-2 break-words">{exam.classes.join(", ")}</p>}
              <p className="text-sm text-zinc-400 mt-1">{fmtRange(exam.starts_at, exam.ends_at)}</p>
              <p className="text-sm text-zinc-500 mt-1">{examFacts(exam)}</p>
              {exam.negative_marks > 0 && (
                <p className="text-sm text-amber-400 mt-1">
                  {fmtMarks(exam.negative_marks)} {exam.negative_marks === 1 ? "mark is" : "marks are"} cut for each wrong choice.
                </p>
              )}
              {exam.instructions && <PlainText text={exam.instructions} className="text-sm text-zinc-300 leading-relaxed mt-5" />}

              <div className="mt-6 flex flex-wrap items-center gap-3">
                {exam.active_attempt_id ? (
                  <Link href={`/exams/attempt/${exam.active_attempt_id}`} className={primaryBtn}>Continue</Link>
                ) : exam.can_start ? (
                  <button type="button" className={primaryBtn} onClick={() => { setStartError(""); setAsking(true); }}>
                    {exam.kind === "MOCK" ? (exam.tries_used ? "Practise again" : "Practise") : "Start exam"}
                  </button>
                ) : (
                  <p className="text-sm text-zinc-300">{whyNot(exam)}</p>
                )}
              </div>
              {exam.kind === "PRACTICAL" && exam.result && (
                <div className="mt-5 border-t border-white/5 pt-5">
                  <p className="flex flex-wrap items-center gap-3">
                    <span className="text-3xl font-bold text-[#facc15]">
                      {exam.result.absent ? "Absent" : `${fmtMarks(exam.result.score)} / ${fmtMarks(exam.result.max_score)}`}
                    </span>
                    <PassPill passed={exam.result.passed} />
                  </p>
                  {exam.result.remarks && <PlainText text={exam.result.remarks} className="text-sm text-zinc-300 mt-3" />}
                </div>
              )}
            </div>

            {exam.tries.length > 0 && (
              <div className={`${cardCls} divide-y divide-white/5`}>
                {exam.tries.map((t) => (
                  <div key={t.attempt_id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold">
                        {exam.tries.length > 1 || exam.kind === "MOCK" ? `Try ${t.number}` : "Your paper"}
                      </p>
                      <p className="text-xs text-zinc-500">
                        {t.submitted_at ? `Submitted ${fmtWhen(t.submitted_at)}` : "Not submitted yet"}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      {t.result && (
                        <span className="flex items-center gap-2 text-sm font-bold">
                          {fmtMarks(t.result.score)} / {fmtMarks(t.result.max_score)} <PassPill passed={t.result.passed} />
                        </span>
                      )}
                      {t.status !== "IN_PROGRESS" && (
                        <Link href={`/exams/attempt/${t.attempt_id}`} className={secondaryBtn}>
                          {t.result ? "See result" : "Open"}
                        </Link>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>

      {asking && exam && (
        <ConfirmModal
          title={exam.kind === "MOCK" ? "Start the mock test?" : "Start the exam?"}
          confirmLabel="Start"
          busy={busy}
          error={startError}
          onConfirm={start}
          onClose={() => {
            if (!busy) setAsking(false);
          }}
        >
          {exam.duration_minutes
            ? `You will have ${plural(exam.duration_minutes, "minute")}. The time keeps running even if you close the page.`
            : exam.ends_at
              ? `You can write until ${fmtWhen(exam.ends_at)}.`
              : "There is no time limit."}{" "}
          Your answers are saved as you go.
        </ConfirmModal>
      )}
    </main>
  );
}

function whyNot(exam: MyExamDetail): string {
  if (exam.kind === "PRACTICAL") {
    return exam.result ? "" : exam.phase === "UPCOMING" ? "This is taken live with your teacher." : "Your marks will be here when your teacher gives them out.";
  }
  if (exam.phase === "UPCOMING") return "You can start when it opens. Keep this page open, the Start button will appear.";
  if (exam.my_state === "MISSED") return "This exam is over. You did not take it.";
  if (exam.my_state === "HANDED_IN") return "Submitted. You will get a notification when your marks are ready.";
  if (exam.phase === "ENDED") return "This exam is over.";
  return "You have used all your tries.";
}
