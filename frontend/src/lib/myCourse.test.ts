import { describe, it, expect } from "vitest";
import {
  batchesForCourse,
  batchTitle,
  comingClasses,
  formatWhen,
  fromClass,
  fromEarlier,
  hasCourseWork,
  isLiveCourse,
  lessonCount,
  mentorOf,
  sortNewestFirst,
  substitutesOf,
  teacherOf,
  type Batch,
  type ClassRow,
} from "./myCourse";

describe("the course", () => {
  it("knows a live course", () => {
    expect(isLiveCourse({ course_type: "LIVE" })).toBe(true);
    expect(isLiveCourse({ course_type: "RECORDED" })).toBe(false);
    expect(isLiveCourse(null)).toBe(false);
  });

  it("counts lessons across modules", () => {
    expect(lessonCount({ modules: [{ lessons: [1, 2] }, { lessons: [] }, { lessons: [3] }] })).toBe(3);
    expect(lessonCount({ modules: [] })).toBe(0);
    expect(lessonCount(undefined)).toBe(0);
  });

  it("has course work only with lessons or tests: a live course with none is not 'complete'", () => {
    expect(hasCourseWork({ modules: [] })).toBe(false);
    expect(hasCourseWork({ modules: [{ lessons: [], assessments: [] }] })).toBe(false);
    expect(hasCourseWork({ modules: [{ lessons: [1], assessments: [] }] })).toBe(true);
    expect(hasCourseWork({ modules: [{ lessons: [], assessments: [1] }] })).toBe(true);
    expect(hasCourseWork(null)).toBe(false);
  });
});

describe("batches", () => {
  const batch = (over: Partial<Batch>): Batch => ({ id: 1, course: 17, ...over });

  it("keeps only this course's batches, oldest first, from a list or a paged reply", () => {
    const rows = [batch({ id: 9 }), batch({ id: 3, course: 5 }), batch({ id: 4 })];
    expect(batchesForCourse(rows, 17).map((b) => b.id)).toEqual([4, 9]);
    expect(batchesForCourse({ results: rows }, 17).map((b) => b.id)).toEqual([4, 9]);
    expect(batchesForCourse(null, 17)).toEqual([]);
  });

  it("names the batch, the teacher and the mentor", () => {
    expect(batchTitle({ id: 12, batch_type: "ONE_TO_ONE" })).toBe("1-on-1 batch #12");
    expect(batchTitle({ id: 12, batch_type: "GROUP" })).toBe("Group batch #12");
    expect(teacherOf(batch({ instructor_name: " Asha Menon ", instructor_username: "asha" }))).toBe("Asha Menon");
    expect(teacherOf(batch({ instructor_name: "", instructor_username: "asha" }))).toBe("asha");
    expect(teacherOf(batch({}))).toBe("");
    expect(mentorOf(batch({ mentor_name: "Ravi" }))).toBe("Ravi");
    expect(mentorOf(null)).toBe("");
  });

  it("lists substitute teachers once, without the main teacher", () => {
    const b = batch({
      instructor_name: "Asha",
      substitute_teacher_details: [
        { id: 1, name: "Meera" },
        { id: 2, name: "Asha" },
        { id: 3, name: "", username: "deepa" },
        { id: 4, name: "Meera" },
      ],
    });
    expect(substitutesOf(b)).toEqual(["Meera", "deepa"]);
    expect(substitutesOf(batch({}))).toEqual([]);
  });
});

describe("upcoming classes", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const row = (id: number, start: string, status = "SCHEDULED", duration = 60): ClassRow => ({
    id,
    scheduled_start: start,
    status,
    duration_minutes: duration,
  });

  it("joins today's and upcoming classes, earliest first, without repeats", () => {
    const today = [row(2, "2026-12-09T14:00:00Z"), row(1, "2026-12-09T11:30:00Z", "LIVE")];
    const upcoming = [row(3, "2026-12-10T10:00:00Z"), row(2, "2026-12-09T14:00:00Z")];
    expect(comingClasses(today, upcoming, now).map((c) => c.id)).toEqual([1, 2, 3]);
  });

  it("drops finished, cancelled and long-past classes", () => {
    const today = [
      row(1, "2026-12-09T08:00:00Z", "COMPLETED"),
      row(2, "2026-12-09T13:00:00Z", "CANCELLED"),
      row(3, "2026-12-09T10:00:00Z"), // planned to end at 11:00, never started
      row(4, "2026-12-09T11:30:00Z"), // started late: still on until 12:30
    ];
    expect(comingClasses(today, [], now).map((c) => c.id)).toEqual([4]);
  });
});

describe("recordings", () => {
  it("makes a recording from a finished class only when it has a recording link", () => {
    const item = fromClass({
      id: 5,
      title: "Adavu practice",
      scheduled_start: "2026-12-01T12:30:00Z",
      duration_minutes: 60,
      instructor_name: "Asha",
      recording_url: "https://cdn.example/rec.mp4",
    });
    expect(item).toEqual({
      key: "class-5",
      source: "class",
      title: "Adavu practice",
      startIso: "2026-12-01T12:30:00Z",
      teacher: "Asha",
      duration: "60 min",
      url: "https://cdn.example/rec.mp4",
    });
    expect(fromClass({ id: 6, scheduled_start: "2026-12-01T12:30:00Z", recording_url: "" })).toBeNull();
  });

  it("makes a recording from the earlier platform only when it has a video", () => {
    const item = fromEarlier({
      id: 8,
      title: "Varnam",
      teacher_name: "Ravi",
      actual_start: "2025-05-01T10:00:00Z",
      duration: "58 min",
      files: [
        { id: 80, file_type: "VTT" },
        { id: 81, file_type: "MP4" },
      ],
    });
    expect(item).toMatchObject({ key: "earlier-8", source: "earlier", title: "Varnam", teacher: "Ravi", fileId: 81, duration: "58 min" });
    expect(fromEarlier({ id: 9, files: [{ id: 90, file_type: "VTT" }] })).toBeNull();
    expect(fromEarlier({ id: 10, files: null })).toBeNull();
  });

  it("sorts newest first, undated last", () => {
    const at = (key: string, startIso: string | null) => ({ key, source: "class" as const, title: key, startIso, teacher: "", duration: "" });
    const sorted = sortNewestFirst([at("a", "2026-01-01T00:00:00Z"), at("b", null), at("c", "2026-06-01T00:00:00Z")]);
    expect(sorted.map((i) => i.key)).toEqual(["c", "a", "b"]);
  });

  it("formats a date and time, or nothing", () => {
    expect(formatWhen("2026-12-09T12:00:00Z")).toMatch(/2026/);
    expect(formatWhen("2026-12-09T12:00:00Z")).toContain(" · ");
    expect(formatWhen(null)).toBe("");
    expect(formatWhen("not a date")).toBe("");
  });
});
