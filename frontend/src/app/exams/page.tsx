"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ClipboardList } from "lucide-react";
import { cardCls, KindPill, LoadProblem, PassPill, PhasePill, Pill, primaryBtn, secondaryBtn, Spinner } from "@/components/exams/ui";
import { examFacts, fmtMarks, fmtRange, groupMyExams } from "@/lib/exams";
import { ApiError, listMyExams, type MyExam } from "@/lib/examsApi";

const REFRESH_MS = 60_000;

/** A student's exams. */
export default function MyExamsPage() {
  const [exams, setExams] = useState<MyExam[] | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      setExams(await listMyExams());
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state changes after the reply
    void load();
    // An upcoming exam opens while this page is on screen.
    const refresh = () => {
      if (!document.hidden) void load();
    };
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load]);

  const groups = exams ? groupMyExams([...exams]) : null;
  const signedOut = error instanceof ApiError && error.status === 401;

  return (
    <main className="min-h-screen bg-black text-white">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 pt-32 pb-24">
        <h1 className="text-4xl font-bold flex items-center gap-3 mb-8">
          <ClipboardList className="w-8 h-8 text-[#facc15]" aria-hidden="true" />
          Exams
        </h1>

        {!groups || signedOut ? (
          error ? <LoadProblem error={error} onRetry={load} signIn="/login" /> : <Spinner label="Loading your exams..." />
        ) : exams?.length === 0 ? (
          <div className={`${cardCls} p-12 text-center text-sm text-zinc-400`}>
            No exams yet. When your teacher sets one, it will be here.
          </div>
        ) : (
          <div className="space-y-10">
            <Group title="Open now" exams={groups.open} />
            <Group title="Upcoming" exams={groups.upcoming} />
            <Group title="Finished" exams={groups.finished} done />
          </div>
        )}
      </div>
    </main>
  );
}

function Group({ title, exams, done = false }: { title: string; exams: MyExam[]; done?: boolean }) {
  if (exams.length === 0) return null;
  return (
    <section>
      <h2 className="text-lg font-bold mb-4">{title}</h2>
      <div className="grid gap-4 md:grid-cols-2">
        {exams.map((e) => (
          <ExamCard key={e.id} exam={e} done={done} />
        ))}
      </div>
    </section>
  );
}

function ExamCard({ exam, done }: { exam: MyExam; done: boolean }) {
  return (
    <div className={`${cardCls} p-5 flex flex-col`}>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        {/* Still open for others, but this student has nothing left to do. */}
        <PhasePill phase={done ? "ENDED" : exam.phase} />
        <KindPill kind={exam.kind} />
      </div>
      <h3 className="text-base font-bold break-words">
        <Link href={`/exams/${exam.id}`} className="hover:text-[#facc15]">{exam.title}</Link>
      </h3>
      {exam.classes.length > 0 && <p className="text-sm text-zinc-400 mt-1 break-words">{exam.classes.join(", ")}</p>}
      <p className="text-sm text-zinc-400 mt-1">{fmtRange(exam.starts_at, exam.ends_at)}</p>
      <p className="text-xs text-zinc-500 mt-1">{examFacts(exam)}</p>
      <div className="mt-4 pt-4 border-t border-white/5 flex flex-wrap items-center justify-between gap-3">
        <MyStatus exam={exam} />
        <MyAction exam={exam} />
      </div>
    </div>
  );
}

function MyStatus({ exam }: { exam: MyExam }) {
  if (exam.result) {
    return (
      <span className="flex items-center gap-2 text-sm">
        {exam.result.absent ? (
          <span className="text-zinc-300">Absent</span>
        ) : (
          <span className="font-bold text-white">
            {fmtMarks(exam.result.score)} / {fmtMarks(exam.result.max_score)}
          </span>
        )}
        <PassPill passed={exam.result.passed} />
      </span>
    );
  }
  if (exam.my_state === "HANDED_IN") return <span className="text-sm text-zinc-300">Submitted, waiting for marks</span>;
  if (exam.my_state === "WAITING") return <span className="text-sm text-zinc-300">Waiting for marks</span>;
  if (exam.my_state === "MISSED") return <Pill className="bg-red-500/10 text-red-400 border-red-500/20">Not taken</Pill>;
  if (exam.my_state === "WRITING") return <Pill className="bg-blue-500/10 text-blue-400 border-blue-500/20">Started</Pill>;
  if (exam.kind === "PRACTICAL") return <span className="text-sm text-zinc-400">Taken live with your teacher</span>;
  return <span />;
}

function MyAction({ exam }: { exam: MyExam }) {
  if (exam.active_attempt_id) {
    return <Link href={`/exams/attempt/${exam.active_attempt_id}`} className={primaryBtn}>Continue</Link>;
  }
  if (exam.can_start) {
    return (
      <Link href={`/exams/${exam.id}`} className={primaryBtn}>
        {exam.kind === "MOCK" ? (exam.tries_used ? "Practise again" : "Practise") : "Start"}
      </Link>
    );
  }
  if (exam.result && exam.kind !== "PRACTICAL") {
    return <Link href={`/exams/attempt/${exam.result.attempt_id}`} className={secondaryBtn}>See result</Link>;
  }
  return <Link href={`/exams/${exam.id}`} className={secondaryBtn}>Details</Link>;
}
