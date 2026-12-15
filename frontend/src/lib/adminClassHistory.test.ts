import { describe, expect, it } from "vitest";
import {
  EMPTY_ADMIN_HISTORY_FILTERS,
  activeFilterCount,
  adminHistoryQuery,
  dateRangeFor,
  describeDateRange,
  historyPickerOptions,
  type AdminHistoryFilters,
  type HistoryBatch,
} from "./adminClassHistory";

const NOW = new Date(2026, 10, 28, 10, 44); // 28 Nov 2026, local time
const f = (o: Partial<AdminHistoryFilters> = {}): AdminHistoryFilters => ({ ...EMPTY_ADMIN_HISTORY_FILTERS, ...o });

// Synthetic data only.
const BATCHES: HistoryBatch[] = [
  { id: 40, course: 7, course_title: "G 76 BNJ", instructor: 5, instructor_name: "Teacher A", batch_type: "GROUP" },
  { id: 33, course: 9, course_title: "CMJ Unit 2", instructor: 6, instructor_name: "Teacher B", mentor: 8, mentor_name: "Mentor M", batch_type: "ONE_TO_ONE" },
  { id: 21, course: 7, course_title: "G 76 BNJ", instructor: 5, instructor_name: "Teacher A", mentor: 8, mentor_name: "Mentor M", batch_type: "GROUP", substitute_teachers: [6] },
];

describe("admin live class history filters", () => {
  it("turns date presets into inclusive local date ranges", () => {
    expect(dateRangeFor(f(), NOW)).toEqual({ from: "", to: "" });
    expect(dateRangeFor(f({ datePreset: "today" }), NOW)).toEqual({ from: "2026-11-28", to: "2026-11-28" });
    expect(dateRangeFor(f({ datePreset: "yesterday" }), NOW)).toEqual({ from: "2026-11-27", to: "2026-11-27" });
    expect(dateRangeFor(f({ datePreset: "last7" }), NOW)).toEqual({ from: "2026-11-22", to: "2026-11-28" });
    expect(dateRangeFor(f({ datePreset: "last30" }), NOW)).toEqual({ from: "2026-10-30", to: "2026-11-28" });
    expect(dateRangeFor(f({ datePreset: "this_month" }), NOW)).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(dateRangeFor(f({ datePreset: "last_month" }), NOW)).toEqual({ from: "2026-10-01", to: "2026-10-31" });
    expect(dateRangeFor(f({ datePreset: "last_month" }), new Date(2026, 0, 15))).toEqual({ from: "2025-12-01", to: "2025-12-31" });
  });

  it("accepts a custom range in either order, or with one end open", () => {
    expect(dateRangeFor(f({ datePreset: "custom", dateFrom: "2026-11-01", dateTo: "2026-11-15" }), NOW))
      .toEqual({ from: "2026-11-01", to: "2026-11-15" });
    expect(dateRangeFor(f({ datePreset: "custom", dateFrom: "2026-11-15", dateTo: "2026-11-01" }), NOW))
      .toEqual({ from: "2026-11-01", to: "2026-11-15" });
    expect(dateRangeFor(f({ datePreset: "custom", dateFrom: "2026-11-01" }), NOW)).toEqual({ from: "2026-11-01", to: "" });
  });

  it("builds the server query with page, every filter and the admin's time zone", () => {
    expect(adminHistoryQuery(f(), 1, 20, NOW, "Asia/Kolkata")).toBe("page=1&page_size=20");
    expect(
      adminHistoryQuery(
        f({
          q: " carnatic ", datePreset: "this_month", course: "7", batch: "21", teacher: "5", mentor: "8",
          provider: "UPLOADED", recording: "with", report: "in_review", attendance: "to_identify",
          classType: "series", batchType: "GROUP", sort: "oldest",
        }),
        3, 50, NOW, "Asia/Kolkata",
      ),
    ).toBe(
      "page=3&page_size=50&date_from=2026-11-01&date_to=2026-11-30&tz=Asia%2FKolkata&course=7&batch=21&teacher=5&mentor=8"
        + "&provider=UPLOADED&has_recording=true&report=in_review&attendance=to_identify&class_type=series&batch_type=GROUP"
        + "&q=carnatic&sort=oldest",
    );
    expect(adminHistoryQuery(f({ recording: "without" }), 0, 20, NOW, "UTC")).toBe("page=1&page_size=20&has_recording=false");
  });

  it("counts active filters (not the sort order) and describes the date range", () => {
    expect(activeFilterCount(f())).toBe(0);
    expect(activeFilterCount(f({ sort: "oldest" }))).toBe(0);
    expect(activeFilterCount(f({ datePreset: "custom" }))).toBe(0); // no dates picked yet
    expect(activeFilterCount(f({ teacher: "5", datePreset: "today", q: "x", report: "missing", batchType: "GROUP" }))).toBe(5);
    expect(describeDateRange(f(), NOW)).toBe("");
    expect(describeDateRange(f({ datePreset: "today" }), NOW)).toMatch(/28 Nov 2026/);
    expect(describeDateRange(f({ datePreset: "last_month" }), NOW)).toMatch(/1 Oct 2026 – 31 Oct 2026/);
    expect(describeDateRange(f({ datePreset: "custom", dateTo: "2026-11-05" }), NOW)).toMatch(/^Until 5 Nov 2026/);
  });

  it("offers courses, teachers and mentors once each, and only the batches that still fit", () => {
    const all = historyPickerOptions(BATCHES, f());
    expect(all.courses).toEqual([
      { value: "9", label: "CMJ Unit 2" },
      { value: "7", label: "G 76 BNJ" },
    ]);
    expect(all.teachers.map((t) => t.label)).toEqual(["Teacher A", "Teacher B"]);
    expect(all.mentors).toEqual([{ value: "8", label: "Mentor M" }]);
    expect(all.batches.map((b) => b.label)).toEqual(["One-to-One Batch #33", "Group Batch #40", "Group Batch #21"]);
    expect(all.batches[0].hint).toBe("CMJ Unit 2 · Teacher B");

    expect(historyPickerOptions(BATCHES, f({ course: "7" })).batches.map((b) => b.value)).toEqual(["40", "21"]);
    // A teacher's batches include the ones they substitute in.
    expect(historyPickerOptions(BATCHES, f({ teacher: "6" })).batches.map((b) => b.value)).toEqual(["33", "21"]);
    expect(historyPickerOptions(BATCHES, f({ mentor: "8", batchType: "GROUP" })).batches.map((b) => b.value)).toEqual(["21"]);
    expect(historyPickerOptions([], f())).toEqual({ courses: [], teachers: [], mentors: [], batches: [] });
  });
});
