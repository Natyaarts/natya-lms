import { describe, expect, it } from "vitest";
import { substituteNames, substituteOptions, substitutePayload, teacherName } from "./batchSubstitutes";

const teachers = [
  { id: 1, username: "vrinda", first_name: "Vrinda", last_name: "K", is_teacher: true },
  { id: 2, username: "anu_t", first_name: "Anu", is_teacher: true },
  { id: 3, username: "priya", is_teacher: true },
  { id: 4, username: "reshma", first_name: "Reshma", is_mentor: true },
];

describe("batch substitute teachers", () => {
  it("names a teacher", () => {
    expect(teacherName(teachers[0])).toBe("Vrinda K");
    expect(teacherName(teachers[2])).toBe("priya");
    expect(teacherName({ id: 9 })).toBe("Teacher #9");
  });

  it("never offers the batch's own instructor", () => {
    expect(substituteOptions(teachers, "1", "", []).map((t) => t.id)).not.toContain(1);
    expect(substituteOptions(teachers, 1, "", []).map((t) => t.id)).not.toContain(1);
    expect(substituteOptions(teachers, "", "", []).map((t) => t.id)).toContain(1);
  });

  it("searches name and username, ticked first", () => {
    expect(substituteOptions(teachers, 1, "anu", []).map((t) => t.id)).toEqual([2]);
    expect(substituteOptions(teachers, 1, "RESH", []).map((t) => t.id)).toEqual([4]);
    expect(substituteOptions(teachers, 1, "", [4]).map((t) => t.id)).toEqual([4, 2, 3]);
  });

  it("sends unique ids without the instructor", () => {
    expect(substitutePayload([2, 2, 1, 4], "1")).toEqual([2, 4]);
    expect(substitutePayload([], 1)).toEqual([]);
  });

  it("lists names for a batch row", () => {
    expect(substituteNames([{ id: 2, name: "Anu" }, { id: 3, name: "", username: "priya" }])).toBe("Anu, priya");
    expect(substituteNames(undefined)).toBe("");
  });
});
