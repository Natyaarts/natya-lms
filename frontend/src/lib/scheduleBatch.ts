// Admin Live Classes -> Schedule a Live Class: which batch the form starts on.
// The form used to start on "+ Create a new batch", so scheduling a class without changing it
// left a copy of the course's batch behind. Now it starts on the course's main batch.

import type { BatchRow } from "./batchGroups";

// "new" = create a batch; "" = nothing chosen yet; otherwise a batch id.
export type BatchChoice = string;

export function batchesOfCourse(batches: BatchRow[], courseId: string | number): BatchRow[] {
  return (Array.isArray(batches) ? batches : []).filter((b) => b && String(b.course) === String(courseId));
}

// The course's main batch: the group batch with the most students (the oldest one on a tie).
// A course with only one batch uses that one. Several one-to-one batches have no main batch:
// each belongs to one student, so the person scheduling has to pick.
export function mainBatchFor(batches: BatchRow[], courseId: string | number): BatchRow | null {
  const own = batchesOfCourse(batches, courseId);
  const groups = own
    .filter((b) => b.batch_type !== "ONE_TO_ONE" && (b.student_count ?? 0) > 0)
    .sort((a, b) => (b.student_count ?? 0) - (a.student_count ?? 0) || a.id - b.id);
  if (groups.length) return groups[0];
  return own.length === 1 ? own[0] : null;
}

export function defaultBatchChoice(batches: BatchRow[], courseId: string | number): BatchChoice {
  if (!courseId) return "new";
  const main = mainBatchFor(batches, courseId);
  if (main) return String(main.id);
  return batchesOfCourse(batches, courseId).length ? "" : "new";
}

// Main batch first, then the rest by id.
export function orderedBatchOptions(batches: BatchRow[], courseId: string | number): BatchRow[] {
  const main = mainBatchFor(batches, courseId);
  return batchesOfCourse(batches, courseId).sort(
    (a, b) => Number(b.id === main?.id) - Number(a.id === main?.id) || a.id - b.id
  );
}

export function batchOptionLabel(b: BatchRow, mainId?: number | null): string {
  const type = b.batch_type === "ONE_TO_ONE" ? "One-to-One" : "Group";
  const teacher = (b.instructor_name || b.instructor_username || "").trim() || "No teacher";
  const n = b.student_count ?? 0;
  const main = mainId != null && b.id === mainId ? " (main batch)" : "";
  return `Batch #${b.id} · ${type} · ${teacher} · ${n} student${n === 1 ? "" : "s"}${main}`;
}
