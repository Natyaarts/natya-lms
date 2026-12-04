"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import { fmtMarks, plural } from "@/lib/exams";
import { savePracticalMarks, type StudentRow, type TeacherExamDetail } from "@/lib/examsApi";
import { cardCls, ErrorLine, errorMessage, inputCls, NoticeLine, PassPill, primaryBtn } from "./ui";

export interface MarksEntry {
  marks: string;
  absent: boolean;
  remarks: string;
}

/** By student: only what was changed since the last save. */
export type MarksChanges = Record<number, MarksEntry>;

const saved = (r: StudentRow): MarksEntry => ({
  marks: r.absent || r.score === null ? "" : String(r.score),
  absent: r.absent,
  remarks: r.remarks,
});

/** A practical or viva: the teacher enters each student's marks. */
export default function PracticalMarks({
  exam,
  rows,
  changes,
  setChanges,
  onSaved,
}: {
  exam: TeacherExamDetail;
  rows: StudentRow[];
  // Held by the page, so looking at Settings does not lose them.
  changes: MarksChanges;
  setChanges: Dispatch<SetStateAction<MarksChanges>>;
  onSaved: (rows: StudentRow[]) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const published = exam.status === "PUBLISHED";
  const total = exam.practical_marks ?? 0;

  const entry = (r: StudentRow) => changes[r.student_id] ?? saved(r);
  const change = (r: StudentRow, part: Partial<MarksEntry>) => {
    setMessage("");
    setError("");
    setChanges((all) => {
      const next = { ...(all[r.student_id] ?? saved(r)), ...part };
      const rest = { ...all };
      delete rest[r.student_id];
      return JSON.stringify(next) === JSON.stringify(saved(r)) ? rest : { ...rest, [r.student_id]: next };
    });
  };

  const pending = rows.filter((r) => changes[r.student_id]);
  const wrong = (e: MarksEntry) => !e.absent && e.marks !== "" && !(Number(e.marks) >= 0 && Number(e.marks) <= total);

  const save = async () => {
    if (saving || pending.length === 0) return;
    const bad = pending.find((r) => wrong(entry(r)));
    if (bad) {
      setError(`${bad.name}: marks must be from 0 to ${fmtMarks(total)}.`);
      return;
    }
    const lonely = pending.find((r) => entry(r).remarks.trim() && entry(r).marks === "" && !entry(r).absent);
    if (lonely) {
      setError(`${lonely.name}: enter marks or tick Absent.`);
      return;
    }
    setSaving(true);
    setError("");
    try {
      const next = await savePracticalMarks(
        exam.id,
        pending.map((r) => {
          const e = entry(r);
          return {
            student_id: r.student_id,
            marks: e.absent || e.marks === "" ? null : Number(e.marks),
            absent: e.absent,
            remarks: e.remarks.trim(),
          };
        }),
      );
      setChanges({});
      setMessage("Saved");
      onSaved(next);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {!published && <NoticeLine>Publish this exam first. Then you can enter marks here.</NoticeLine>}
      <div className={`${cardCls} divide-y divide-white/5`}>
        {rows.map((r) => {
          const e = entry(r);
          return (
            <div key={r.student_id} className="p-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem_6rem_minmax(0,14rem)_4rem] sm:items-center">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white break-words">{r.name}</p>
                <p className="text-xs text-zinc-500 break-words">{r.classes.join(", ") || "No longer in the class"}</p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  max={total}
                  step="0.5"
                  value={e.marks}
                  disabled={!published || e.absent}
                  onChange={(ev) => change(r, { marks: ev.target.value })}
                  aria-label={`Marks of ${r.name}`}
                  className={`${inputCls} ${wrong(e) ? "border-red-500" : ""}`}
                />
                <span className="text-sm text-zinc-500 whitespace-nowrap">/ {fmtMarks(total)}</span>
              </div>
              <label className="flex items-center gap-2 text-sm text-zinc-300">
                <input
                  type="checkbox"
                  checked={e.absent}
                  disabled={!published}
                  onChange={(ev) => change(r, { absent: ev.target.checked, ...(ev.target.checked ? { marks: "" } : {}) })}
                  className="w-4 h-4 accent-[#facc15]"
                />
                Absent
              </label>
              <input
                value={e.remarks}
                maxLength={2000}
                disabled={!published}
                onChange={(ev) => change(r, { remarks: ev.target.value })}
                placeholder="Remarks (optional)"
                aria-label={`Remarks for ${r.name}`}
                className={inputCls}
              />
              <div className="sm:text-right">
                {!changes[r.student_id] && r.state === "MARKED" && r.passed !== null && <PassPill passed={r.passed} />}
              </div>
            </div>
          );
        })}
      </div>
      <div className="sticky bottom-0 py-2 bg-[#09090b] space-y-2">
        <ErrorLine>{error}</ErrorLine>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className={primaryBtn} disabled={!published || saving || pending.length === 0} onClick={save}>
            {saving ? "Saving..." : "Save marks"}
          </button>
          {pending.length > 0 ? (
            <span className="text-sm text-amber-400">{plural(pending.length, "student")} not saved yet</span>
          ) : (
            message && <span className="text-sm text-green-400" role="status">{message}</span>
          )}
        </div>
      </div>
    </div>
  );
}
