/**
 * Batch substitute teachers (Manage Batch): extra teachers who can see the batch,
 * schedule and conduct its classes. The backend field is LiveBatch.substitute_teachers
 * (ids); substitute_teacher_details carries their names.
 */
export interface TeacherOption {
  id: number;
  username?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  is_teacher?: boolean;
  is_mentor?: boolean;
}

export interface SubstituteDetail {
  id: number;
  name?: string | null;
  username?: string | null;
}

export function teacherName(u: TeacherOption): string {
  const full = `${u.first_name || ""} ${u.last_name || ""}`.trim();
  return full || u.username || `Teacher #${u.id}`;
}

/**
 * Teachers that can be picked as substitutes: never the batch's own instructor;
 * matching the search on name or username; ticked ones first, then by name.
 */
export function substituteOptions(
  teachers: TeacherOption[],
  instructorId: string | number | null | undefined,
  query: string,
  selectedIds: number[],
): TeacherOption[] {
  const q = (query || "").trim().toLowerCase();
  const selected = new Set(selectedIds);
  const primary = instructorId == null || instructorId === "" ? null : Number(instructorId);
  return (teachers || [])
    .filter((u) => u && u.id !== primary)
    .filter((u) => !q || teacherName(u).toLowerCase().includes(q) || (u.username || "").toLowerCase().includes(q))
    .sort((a, b) => {
      const sa = selected.has(a.id) ? 0 : 1;
      const sb = selected.has(b.id) ? 0 : 1;
      return sa - sb || teacherName(a).localeCompare(teacherName(b));
    });
}

/** Ids sent to the backend: unique, without the batch's own instructor. */
export function substitutePayload(ids: number[], instructorId: string | number | null | undefined): number[] {
  const primary = instructorId == null || instructorId === "" ? null : Number(instructorId);
  return Array.from(new Set(ids)).filter((id) => Number.isFinite(id) && id !== primary);
}

/** "Anu, Priya" for a batch row. */
export function substituteNames(details: SubstituteDetail[] | null | undefined): string {
  return (details || [])
    .map((d) => (d.name || d.username || "").trim())
    .filter(Boolean)
    .join(", ");
}
