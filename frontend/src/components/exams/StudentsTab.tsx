"use client";

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import Link from "next/link";
import { Download, RefreshCw } from "lucide-react";
import { downloadText, fmtMarks, fmtWhen, plural, STUDENT_STATES, studentsCsv } from "@/lib/exams";
import { listExamStudents, type StudentRow, type StudentState, type TeacherExamDetail } from "@/lib/examsApi";
import PracticalMarks, { type MarksChanges } from "./PracticalMarks";
import { cardCls, LoadProblem, PassPill, Pill, secondaryBtn, Spinner } from "./ui";

const STATE_STYLE: Record<StudentState, string> = {
  NOT_STARTED: "bg-white/5 text-zinc-400 border-white/10",
  NOT_TAKEN: "bg-red-500/10 text-red-400 border-red-500/20",
  IN_PROGRESS: "bg-blue-500/10 text-blue-400 border-blue-500/20",
  SUBMITTED: "bg-amber-500/10 text-amber-400 border-amber-500/20",
  MARKED: "bg-green-500/10 text-green-400 border-green-500/20",
  ABSENT: "bg-red-500/10 text-red-400 border-red-500/20",
};

// While the exam is open (or someone still has a paper open), keep the list current.
const REFRESH_MS = 30_000;

export default function StudentsTab({
  exam,
  changes,
  setChanges,
  onChanged,
}: {
  exam: TeacherExamDetail;
  /** Practical marks typed but not saved. */
  changes: MarksChanges;
  setChanges: Dispatch<SetStateAction<MarksChanges>>;
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<StudentRow[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const practical = exam.kind === "PRACTICAL";

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await listExamStudents(exam.id));
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, [exam.id]);

  // Again when the exam opens or ends: "Not started" becomes "Did not take it".
  useEffect(() => {
    let cancelled = false;
    listExamStudents(exam.id)
      .then((r) => !cancelled && setRows(r))
      .catch((e) => !cancelled && setError(e));
    return () => {
      cancelled = true;
    };
  }, [exam.id, exam.phase]);

  const live = !practical && (exam.phase === "OPEN" || Boolean(rows?.some((r) => r.state === "IN_PROGRESS")));
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [live, load]);

  if (rows === null) {
    return error ? <LoadProblem error={error} onRetry={load} signIn="/admin/login" /> : <Spinner label="Loading students..." />;
  }

  const count = (...states: StudentState[]) => rows.filter((r) => states.includes(r.state)).length;
  const download = () =>
    downloadText(`${exam.title.replace(/[^\w\- ]+/g, "").trim() || "exam"} - marks.csv`, studentsCsv(rows), "text/csv;charset=utf-8");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-400">
          {practical
            ? `${plural(rows.length, "student")}, ${count("MARKED")} marked, ${count("ABSENT")} absent`
            : `${plural(rows.length, "student")}, ${count("SUBMITTED", "MARKED")} submitted, ${count("SUBMITTED")} to mark`}
        </p>
        <div className="flex flex-wrap gap-2">
          {!practical && (
            <button type="button" className={secondaryBtn} onClick={load} disabled={loading}>
              <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /> Refresh
            </button>
          )}
          <button type="button" className={secondaryBtn} onClick={download} disabled={rows.length === 0}>
            <Download className="w-4 h-4" /> Download marks
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className={`${cardCls} p-10 text-center text-sm text-zinc-500`}>No students in this class yet.</div>
      ) : practical ? (
        <PracticalMarks
          exam={exam}
          rows={rows}
          changes={changes}
          setChanges={setChanges}
          onSaved={(next) => {
            setRows(next);
            onChanged();
          }}
        />
      ) : (
        <div className={`${cardCls} overflow-hidden`}>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="hidden md:table-header-group">
                <tr className="bg-white/5 text-xs text-zinc-400">
                  <th className="px-4 py-3 font-semibold">Student</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 font-semibold">Marks</th>
                  <th className="px-4 py-3 font-semibold">Result</th>
                  <th className="px-4 py-3 font-semibold">Submitted</th>
                  <th className="px-4 py-3 font-semibold"><span className="sr-only">Paper</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {rows.map((r) => (
                  <tr key={r.student_id} className="text-zinc-300">
                    <td className="px-4 py-3">
                      <p className="font-semibold text-white">{r.name}</p>
                      <p className="text-xs text-zinc-500">
                        {r.classes.join(", ") || "No longer in the class"}
                        {r.tries > 1 && `, ${plural(r.tries, "try", "tries")}`}
                      </p>
                      {/* On a phone there is no room for the columns. */}
                      <div className="md:hidden mt-2 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Pill className={STATE_STYLE[r.state]}>{STUDENT_STATES[r.state]}</Pill>
                          {r.state === "MARKED" && <Marks row={r} />}
                          {r.passed !== null && <PassPill passed={r.passed} />}
                        </div>
                        {r.submitted_at && <p className="text-xs text-zinc-500"><Submitted at={r.submitted_at} late={r.auto_submitted} /></p>}
                      </div>
                    </td>
                    <td className="hidden md:table-cell px-4 py-3"><Pill className={STATE_STYLE[r.state]}>{STUDENT_STATES[r.state]}</Pill></td>
                    <td className="hidden md:table-cell px-4 py-3">{r.state === "MARKED" ? <Marks row={r} /> : <Nothing />}</td>
                    <td className="hidden md:table-cell px-4 py-3">{r.passed === null ? <Nothing /> : <PassPill passed={r.passed} />}</td>
                    <td className="hidden md:table-cell px-4 py-3 text-xs">
                      {r.submitted_at ? <Submitted at={r.submitted_at} late={r.auto_submitted} /> : <Nothing />}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {r.attempt_id && r.state !== "IN_PROGRESS" && (
                        <Link
                          href={`/admin/exams/${exam.id}/papers/${r.attempt_id}`}
                          className={`inline-block px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
                            r.state === "SUBMITTED" ? "bg-[#facc15] text-black hover:bg-[#eab308]" : "bg-white/5 text-zinc-200 hover:bg-white/10"
                          }`}
                        >
                          {r.state === "SUBMITTED" ? "Mark paper" : "Open paper"}
                        </Link>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Marks({ row }: { row: StudentRow }) {
  return (
    <span className="whitespace-nowrap">
      <span className="font-semibold text-white">{fmtMarks(row.score)}</span> / {fmtMarks(row.max_score)}
      <span className="text-xs text-zinc-500 ml-1.5">{fmtMarks(row.percentage)}%</span>
    </span>
  );
}

function Submitted({ at, late }: { at: string; late: boolean }) {
  return (
    <span className="whitespace-nowrap">
      {fmtWhen(at)}
      {late && <span className="block text-zinc-500">Time ran out</span>}
    </span>
  );
}

function Nothing() {
  return <span className="text-zinc-600">-</span>;
}
