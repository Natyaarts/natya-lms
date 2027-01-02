import { describe, expect, it } from "vitest";
import { batchOptionLabel, defaultBatchChoice, mainBatchFor, orderedBatchOptions } from "./scheduleBatch";
import type { BatchRow } from "./batchGroups";

const b = (id: number, course: number, student_count: number, batch_type = "GROUP", instructor_name = "Vrinda K"): BatchRow => ({
  id, course, student_count, batch_type, instructor_name,
});

// G 246 BNS as it is on the live site: #716 is the real batch, the rest are copies.
const G246 = [b(754, 480, 13), b(716, 480, 17), b(918, 480, 13), b(1264, 480, 14)];

describe("Schedule form batch choice", () => {
  it("starts on the course's main batch, not on a new batch", () => {
    expect(mainBatchFor(G246, 480)?.id).toBe(716);
    expect(defaultBatchChoice(G246, "480")).toBe("716");
  });

  it("uses the oldest batch when two have the same number of students", () => {
    expect(defaultBatchChoice([b(30, 1, 5), b(12, 1, 5)], 1)).toBe("12");
  });

  it("skips empty batches", () => {
    expect(defaultBatchChoice([b(5, 1, 0), b(9, 1, 3)], 1)).toBe("9");
  });

  it("offers a new batch only when the course has none", () => {
    expect(defaultBatchChoice(G246, 99)).toBe("new");
    expect(defaultBatchChoice(G246, "")).toBe("new");
  });

  it("uses the only batch of a course, even an empty or one-to-one one", () => {
    expect(defaultBatchChoice([b(4, 2, 0)], 2)).toBe("4");
    expect(defaultBatchChoice([b(4, 2, 1, "ONE_TO_ONE")], 2)).toBe("4");
  });

  it("asks to pick when a course has only several one-to-one batches", () => {
    expect(defaultBatchChoice([b(4, 2, 1, "ONE_TO_ONE"), b(8, 2, 1, "ONE_TO_ONE")], 2)).toBe("");
  });

  it("lists the main batch first and labels it", () => {
    expect(orderedBatchOptions(G246, 480).map((x) => x.id)).toEqual([716, 754, 918, 1264]);
    expect(batchOptionLabel(G246[1], 716)).toBe("Batch #716 · Group · Vrinda K · 17 students (main batch)");
    expect(batchOptionLabel(b(8, 2, 1, "ONE_TO_ONE", ""), 716)).toBe("Batch #8 · One-to-One · No teacher · 1 student");
  });
});
