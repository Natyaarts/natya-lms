"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, ClipboardList, Plus, Search } from "lucide-react";
import { cardCls, inputCls, KindPill, LoadProblem, PhasePill, Pill, primaryBtn, secondaryBtn, Spinner } from "@/components/exams/ui";
import { examFacts, fmtRange, isLive, plural } from "@/lib/exams";
import { listExams, type ExamPage, type TeacherExam } from "@/lib/examsApi";

const TABS = [
  { value: "", label: "All" },
  { value: "draft", label: "Drafts" },
  { value: "upcoming", label: "Upcoming" },
  { value: "open", label: "Open now" },
  { value: "ended", label: "Finished" },
];
const PAGE_SIZE = 20;

/** Exams a teacher conducts (all of them, for admins). */
export default function TeacherExamsPage() {
  const [phase, setPhase] = useState("");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ExamPage | null>(null);
  const [error, setError] = useState<unknown>(null);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const result = await listExams({ phase, search, page });
      if (mine === latest.current) {
        setData(result);
        setError(null);
      }
    } catch (e) {
      if (mine === latest.current) setError(e);
    }
  }, [phase, search, page]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state changes after the reply
    void load();
  }, [load]);

  // Search a moment after the last letter.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(timer);
  }, [typed]);

  const choose = (value: string) => {
    if (value === phase) return;
    setPhase(value);
    setPage(1);
    setData(null);
  };

  const pages = data ? Math.max(1, Math.ceil(data.count / PAGE_SIZE)) : 1;

  return (
    <div className="pb-20 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-[#facc15]/10 flex items-center justify-center text-[#facc15] shrink-0">
            <ClipboardList className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-3xl font-bold">Exams</h1>
            <p className="text-sm text-zinc-500">Tests and exams for your classes.</p>
          </div>
        </div>
        <Link href="/admin/exams/new" className={primaryBtn}>
          <Plus className="w-4 h-4" /> New exam
        </Link>
      </div>

      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex gap-2 overflow-x-auto no-scrollbar -mx-1 px-1" role="tablist" aria-label="Exams">
          {TABS.map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={phase === t.value}
              onClick={() => choose(t.value)}
              className={`px-4 py-2 rounded-full text-sm font-semibold whitespace-nowrap border transition-colors ${
                phase === t.value
                  ? "bg-[#facc15] text-black border-[#facc15]"
                  : "bg-zinc-900 text-zinc-400 border-white/10 hover:text-white"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="relative lg:w-72">
          <Search className="w-4 h-4 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="Search exam or class"
            aria-label="Search exam or class"
            className={`${inputCls} pl-10`}
          />
        </div>
      </div>

      {error ? (
        <LoadProblem error={error} onRetry={load} signIn="/admin/login" />
      ) : !data ? (
        <Spinner label="Loading exams..." />
      ) : data.results.length === 0 ? (
        <div className={`${cardCls} p-12 text-center`}>
          <p className="text-sm text-zinc-400">
            {search ? `No exam found for "${search}".` : phase ? "Nothing here right now." : "No exams yet. Press New exam to make the first one."}
          </p>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {data.results.map((exam) => (
            <ExamCard key={exam.id} exam={exam} />
          ))}
        </div>
      )}

      {data && pages > 1 && (
        <div className="flex items-center justify-center gap-3">
          <button type="button" className={secondaryBtn} disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            <ChevronLeft className="w-4 h-4" /> Previous
          </button>
          <span className="text-sm text-zinc-400">Page {page} of {pages}</span>
          <button type="button" className={secondaryBtn} disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            Next <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}

function ExamCard({ exam }: { exam: TeacherExam }) {
  const practical = isLive(exam.kind);
  return (
    <Link href={`/admin/exams/${exam.id}`} className={`${cardCls} p-5 block hover:border-[#facc15]/40 transition-colors`}>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <PhasePill phase={exam.phase} />
        <KindPill kind={exam.kind} />
        {exam.results_published_at && <Pill className="bg-green-500/10 text-green-400 border-green-500/20">Results given</Pill>}
      </div>
      <h2 className="text-base font-bold text-white break-words">{exam.title}</h2>
      <p className="text-sm text-zinc-400 mt-1 break-words">{exam.classes.map((c) => c.label).join(", ") || "No class"}</p>
      <p className="text-sm text-zinc-400 mt-1">{fmtRange(exam.starts_at, exam.ends_at)}</p>
      <p className="text-xs text-zinc-500 mt-1">{examFacts(exam)}</p>
      {exam.status === "PUBLISHED" && (
        <p className="text-xs text-zinc-400 mt-3 pt-3 border-t border-white/5">
          {practical
            ? `${exam.handed_in_count} of ${plural(exam.student_count, "student")} marked`
            : `${exam.handed_in_count} of ${plural(exam.student_count, "student")} submitted`}
          {exam.to_mark_count > 0 && <span className="text-amber-400 font-semibold">, {exam.to_mark_count} to mark</span>}
        </p>
      )}
    </Link>
  );
}
