"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import FinishedPaper from "@/components/exams/FinishedPaper";
import { LoadProblem, Spinner } from "@/components/exams/ui";
import WritingPaper from "@/components/exams/WritingPaper";
import { getAttempt, type MyPaper } from "@/lib/examsApi";

/** Writing an exam, and after that its result. */
export default function ExamAttemptPage() {
  const params = useParams<{ attemptId: string }>();
  const id = Number(params.attemptId);
  const [paper, setPaper] = useState<MyPaper | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      setPaper(await getAttempt(id));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state changes after the reply
    void load();
  }, [load]);

  const finished = useCallback((done: MyPaper) => {
    setPaper(done);
    window.scrollTo({ top: 0 });
  }, []);

  if (!paper) {
    return (
      <main className="min-h-dvh bg-black text-white max-w-xl w-full mx-auto px-4 pt-16">
        {error ? <LoadProblem error={error} onRetry={load} signIn="/login" /> : <Spinner label="Opening your exam..." />}
      </main>
    );
  }
  return paper.status === "IN_PROGRESS" ? (
    <WritingPaper key={paper.id} paper={paper} onFinished={finished} />
  ) : (
    <main className="min-h-dvh bg-black text-white">
      <FinishedPaper paper={paper} />
    </main>
  );
}
