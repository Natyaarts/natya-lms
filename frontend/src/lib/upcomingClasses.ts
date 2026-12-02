/**
 * Live Classes "Today & Upcoming" tab: one list instead of separate Today and
 * Upcoming tabs. Today's classes (any status except cancelled, so teachers can
 * still open attendance/reports for classes already held today) plus every
 * upcoming or live class, without duplicates, earliest first.
 */
export interface ScheduledClass {
  id: number;
  scheduled_start: string;
  status?: string | null;
}

export function mergeTodayAndUpcoming<T extends ScheduledClass>(today: T[], upcoming: T[]): T[] {
  const byId = new Map<number, T>();
  for (const row of [...(today || []), ...(upcoming || [])]) {
    if (!row || row.status === "CANCELLED" || byId.has(row.id)) continue;
    byId.set(row.id, row);
  }
  const time = (r: T) => {
    const t = new Date(r.scheduled_start).getTime();
    return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER;
  };
  return [...byId.values()].sort((a, b) => time(a) - time(b) || a.id - b.id);
}
