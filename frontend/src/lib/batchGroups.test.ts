import { describe, it, expect, vi } from "vitest";
import {
  classWhen,
  fetchAllPages,
  groupBatchesByCourse,
  groupUpcoming,
  splitClasses,
  summarizeUpcoming,
  timeRange,
  type BatchRow,
  type ClassRow,
} from "./batchGroups";

// Synthetic data only. Batch list order is newest first, as the API returns it.
const BATCHES: BatchRow[] = [
  { id: 40, course: 7, course_title: "G 76 BNJ", instructor_name: "Teacher A", batch_type: "GROUP", student_count: 0 },
  { id: 33, course: 9, course_title: "CMJ Unit 2", instructor_name: "Teacher B", mentor_name: "Mentor M", batch_type: "ONE_TO_ONE", student_count: 1 },
  { id: 21, course: 7, course_title: "G 76 BNJ", instructor_name: "Teacher A", mentor_name: "Mentor M", batch_type: "GROUP", student_count: 24 },
  { id: 12, course: 7, course_title: "G 76 BNJ", instructor_username: "teacher_c", batch_type: "GROUP", student_count: 3 },
];

const cls = (id: number, batch: number | null, start: string, status = "SCHEDULED", duration = 60): ClassRow => ({
  id,
  batch,
  scheduled_start: start,
  duration_minutes: duration,
  status,
  title: `Class ${id}`,
});

describe("groupBatchesByCourse", () => {
  it("shows each course once, in the order its newest batch appears", () => {
    const groups = groupBatchesByCourse(BATCHES);
    expect(groups.map((g) => g.title)).toEqual(["G 76 BNJ", "CMJ Unit 2"]);
    expect(groups[0].batches.map((b) => b.id)).toEqual([12, 21, 40]); // oldest batch first inside a course
    expect(groups[1].batches.map((b) => b.id)).toEqual([33]);
  });

  it("collects instructors, mentors, batch types and the student total", () => {
    const [g76] = groupBatchesByCourse(BATCHES);
    expect(g76.instructors).toEqual(["teacher_c", "Teacher A"]);
    expect(g76.mentors).toEqual(["Mentor M"]);
    expect(g76.batchTypes).toEqual(["GROUP"]);
    expect(g76.studentTotal).toBe(27);
  });

  it("does not change or drop any batch", () => {
    const input = BATCHES.map((b) => ({ ...b }));
    const groups = groupBatchesByCourse(input);
    expect(groups.flatMap((g) => g.batches).map((b) => b.id).sort()).toEqual([12, 21, 33, 40]);
    expect(input).toEqual(BATCHES);
  });

  it("falls back to the course id when the title is missing", () => {
    expect(groupBatchesByCourse([{ id: 1, course: 5 }])[0].title).toBe("Course #5");
  });
});

describe("scheduled class summary", () => {
  const upcoming = [
    cls(1, 21, "2026-12-04T12:30:00Z"),
    cls(2, 21, "2026-12-02T12:30:00Z"),
    cls(3, 40, "2026-12-03T12:30:00Z"),
    cls(4, null, "2026-12-01T12:30:00Z"),
  ];

  it("counts upcoming classes per batch and finds the soonest", () => {
    const map = summarizeUpcoming(upcoming);
    expect(map.get(21)).toEqual({ count: 2, next: upcoming[1] });
    expect(map.get(40)?.count).toBe(1);
    expect(map.has(12)).toBe(false);
  });

  it("totals a course and flags batches that have scheduled classes but no students", () => {
    const [g76] = groupBatchesByCourse(BATCHES);
    const result = groupUpcoming(g76, summarizeUpcoming(upcoming));
    expect(result.count).toBe(3);
    expect(result.next?.id).toBe(2);
    expect(result.emptyBatchesWithClasses.map((b) => b.id)).toEqual([40]);
  });

  it("does not flag an empty batch that has no scheduled classes", () => {
    const [g76] = groupBatchesByCourse(BATCHES);
    const result = groupUpcoming(g76, summarizeUpcoming([cls(1, 21, "2026-12-04T12:30:00Z")]));
    expect(result.emptyBatchesWithClasses).toEqual([]);
  });
});

describe("classWhen (IST)", () => {
  it("shows date, start and end in India time", () => {
    const w = classWhen({ scheduled_start: "2026-12-02T12:30:00Z", duration_minutes: 60 });
    expect(w).toEqual({ date: "Wed, 2 Dec 2026", start: "6:00 PM", end: "7:00 PM", endsNextDay: false });
    expect(timeRange(w)).toBe("6:00 PM – 7:00 PM");
  });

  it("uses the IST date even when it differs from the UTC date", () => {
    expect(classWhen({ scheduled_start: "2026-12-02T20:00:00Z", duration_minutes: 45 })).toMatchObject({
      date: "Thu, 3 Dec 2026",
      start: "1:30 AM",
      end: "2:15 AM",
    });
  });

  it("marks a class that ends after midnight", () => {
    const w = classWhen({ scheduled_start: "2026-12-02T18:00:00Z", duration_minutes: 60 });
    expect(timeRange(w)).toBe("11:30 PM – 12:30 AM (+1 day)");
  });

  it("writes September as Sep in every browser", () => {
    expect(classWhen({ scheduled_start: "2026-09-15T12:00:00Z" }).date).toBe("Tue, 15 Sep 2026");
  });

  it("copes with a missing duration or a bad date", () => {
    expect(timeRange(classWhen({ scheduled_start: "2026-12-02T12:30:00Z", duration_minutes: null }))).toBe("6:00 PM");
    expect(classWhen({ scheduled_start: "not a date" })).toEqual({ date: "—", start: "—", end: "", endsNextDay: false });
  });
});

describe("splitClasses", () => {
  it("puts scheduled-future and live classes first (soonest first), the rest newest first", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    const rows = [
      cls(1, 1, "2026-12-05T12:30:00Z"),
      cls(2, 1, "2026-11-20T12:30:00Z", "COMPLETED"),
      cls(3, 1, "2026-12-03T12:30:00Z"),
      cls(4, 1, "2026-11-30T12:30:00Z", "LIVE"),
      cls(5, 1, "2026-12-04T12:30:00Z", "CANCELLED"),
      cls(6, 1, "2026-11-25T12:30:00Z"), // scheduled but already past
    ];
    const { upcoming, past } = splitClasses(rows, now);
    expect(upcoming.map((c) => c.id)).toEqual([4, 3, 1]);
    expect(past.map((c) => c.id)).toEqual([5, 6, 2]);
  });
});

describe("fetchAllPages", () => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  it("loads every page by page number", async () => {
    const fetcher = vi.fn(async (path: string) => {
      const page = Number(new URLSearchParams(path.split("?")[1]).get("page"));
      return json({ results: [{ id: page }], next: page < 3 ? "http://x/?page=" + (page + 1) : null });
    });
    const rows = await fetchAllPages<{ id: number }>(fetcher, "/api/courses/live-classes/?batch=4&page_size=100");
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(fetcher.mock.calls.map(([p]) => p)).toEqual([
      "/api/courses/live-classes/?batch=4&page_size=100&page=1",
      "/api/courses/live-classes/?batch=4&page_size=100&page=2",
      "/api/courses/live-classes/?batch=4&page_size=100&page=3",
    ]);
  });

  it("accepts a plain list, and fails on an error response", async () => {
    expect(await fetchAllPages(async () => json([{ id: 1 }]), "/x/")).toEqual([{ id: 1 }]);
    await expect(fetchAllPages(async () => json({}, 500), "/x/")).rejects.toThrow("HTTP 500");
  });
});
