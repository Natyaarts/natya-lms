import { describe, expect, it } from "vitest";
import { classCsv, classesForCard, formatPhone, istTime, plural, shiftDate, studentCsv, studentsForCard } from "./dailyCheck";
import { DAY } from "./dailyCheck.fixture";

describe("dailyCheck", () => {
  it("filters classes for each card", () => {
    expect(classesForCard(DAY, "all").map((c) => c.id)).toEqual([10, 11, 12]);
    expect(classesForCard(DAY, "attendance").map((c) => c.id)).toEqual([10]);
    expect(classesForCard(DAY, "report").map((c) => c.id)).toEqual([10, 11]);
    expect(classesForCard(DAY, "recording").map((c) => c.id)).toEqual([10]);
    expect(classesForCard(DAY, "not_held").map((c) => c.id)).toEqual([12]);
  });

  it("filters by teacher and search words", () => {
    expect(classesForCard(DAY, "report", 6).map((c) => c.id)).toEqual([11]);
    expect(classesForCard(DAY, "all", undefined, "682").map((c) => c.id)).toEqual([11]);
    expect(classesForCard(DAY, "all", undefined, "chitra").map((c) => c.id)).toEqual([11]);
  });

  it("lists students by outcome with their class", () => {
    expect(studentsForCard(DAY, "not_verified").map((r) => [r.name, r.cls.id])).toEqual([["Anu", 10]]);
    expect(studentsForCard(DAY, "absent").map((r) => [r.name, r.cls.teacher_name])).toEqual([["Bala", "Priji C"]]);
    expect(studentsForCard(DAY, "absent", 5)).toEqual([]);
  });

  it("moves across month ends and shows India time", () => {
    expect(shiftDate("2027-01-01", -1)).toBe("2026-12-31");
    expect(shiftDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(istTime("2027-01-01T00:30:00Z")).toBe("6:00 am");
  });

  it("exports CSV with quoting", () => {
    const csv = classCsv("2027-01-01", classesForCard(DAY, "attendance"));
    expect(csv.split("\n")[1]).toContain("Tara,Bharatanatyam L1,Group Batch #248,Thara K");
    expect(csv.split("\n")[1]).toContain("Not added");
    expect(studentCsv("2027-01-01", studentsForCard(DAY, "absent")).split("\n")[1]).toContain("Bala,,Absent");
  });

  it("formats Indian phone numbers and counts", () => {
    expect(formatPhone("+919961237152")).toBe("+91 99612 37152");
    expect(formatPhone("+353871234567")).toBe("+353871234567");
    expect(formatPhone("")).toBe("");
    expect(plural(1, "student")).toBe("1 student");
    expect(plural(3, "class", "classes")).toBe("3 classes");
  });
});
