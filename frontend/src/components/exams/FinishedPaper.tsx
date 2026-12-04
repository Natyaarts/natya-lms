"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { fmtMarks, fmtWhen, isAuto, isChoice } from "@/lib/exams";
import type { MyPaper } from "@/lib/examsApi";
import AnswerView, { hasAnswer, QuestionText } from "./AnswerView";
import { cardCls, PassPill, PlainText, QuestionImage, secondaryBtn } from "./ui";

/** A submitted paper, as its student may see it right now. */
export default function FinishedPaper({ paper }: { paper: MyPaper }) {
  const { exam, result } = paper;
  const review = paper.questions.length > 0;
  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 pt-8 pb-24 space-y-5">
      <Link href="/exams" className="inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white">
        <ArrowLeft className="w-4 h-4" /> Exams
      </Link>

      <div className={`${cardCls} p-6`}>
        <h1 className="text-2xl font-bold break-words">{exam.title}</h1>
        {paper.submitted_at && (
          <p className="text-sm text-zinc-500 mt-1">
            {paper.auto_submitted ? "Time ran out. Your saved answers were submitted on " : "Submitted on "}
            {fmtWhen(paper.submitted_at)}
          </p>
        )}
        {result ? (
          <div className="mt-5 flex flex-wrap items-center gap-4">
            <p className="text-4xl font-bold text-[#facc15]">
              {fmtMarks(result.score)} <span className="text-lg text-zinc-400">/ {fmtMarks(result.max_score)}</span>
            </p>
            <p className="text-lg text-zinc-300">{fmtMarks(result.percentage)}%</p>
            <PassPill passed={result.passed} />
          </div>
        ) : (
          <p className="mt-5 text-sm text-zinc-300">
            Your answers are submitted. You will get a notification when your marks are ready.
          </p>
        )}
        {result?.remarks && (
          <div className="mt-5 border-t border-white/5 pt-4">
            <p className="text-xs font-semibold text-zinc-500 mb-1">Your teacher says</p>
            <PlainText text={result.remarks} className="text-sm text-zinc-200" />
          </div>
        )}
        {result && !review && (
          <p className="mt-5 text-sm text-zinc-500">You can see each question here after the exam is over.</p>
        )}
        {exam.kind === "MOCK" && exam.phase === "OPEN" && (
          <Link href={`/exams/${exam.id}`} className={`${secondaryBtn} mt-5`}>Practise again</Link>
        )}
      </div>

      {paper.questions.map((q, i) => (
        <div key={q.id} className={`${cardCls} p-5`}>
          <div className="flex items-start gap-4">
            <span className="text-sm font-bold text-[#facc15] pt-0.5">{i + 1}.</span>
            <div className="flex-1 min-w-0 space-y-3">
              <div>
                <QuestionText question={q} className="text-sm font-medium text-white" />
                <QuestionImage url={q.image_url} />
              </div>
              {(isChoice(q.type) || hasAnswer(q.answer)) && <AnswerView question={q} answer={q.answer} />}
              <p className="text-sm text-zinc-400">
                {!hasAnswer(q.answer) && "Not answered. "}
                <span className="font-semibold text-white">{fmtMarks(q.answer.marks)}</span> / {fmtMarks(q.marks)}
              </p>
              {q.answer.feedback && (
                <p className="text-sm text-zinc-300 break-words">
                  <span className="font-semibold text-white">Teacher&apos;s note: </span>
                  {q.answer.feedback}
                </p>
              )}
              {q.explanation && (
                <p className="text-sm text-zinc-400 whitespace-pre-wrap break-words">
                  <span className="font-semibold text-zinc-300">{isAuto(q.type) ? "Why: " : "Model answer: "}</span>
                  {q.explanation}
                </p>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
