import { describe, it, expect } from "vitest";
import { fileKind, programCounts, programWhenWhere } from "./programsApi";

const file = (name: string, size = 1000) => ({ name, size }) as File;

describe("programsApi helpers", () => {
  it("sorts files into photos and videos and explains the rest", () => {
    expect(fileKind(file("stage.JPG"))).toEqual({ kind: "PHOTO" });
    expect(fileKind(file("a.webp"))).toEqual({ kind: "PHOTO" });
    expect(fileKind(file("finale.mov"))).toEqual({ kind: "VIDEO" });
    expect(fileKind(file("IMG_1.HEIC"))).toEqual({ problem: expect.stringContaining("HEIC") });
    expect(fileKind(file("big.jpg", 41 * 1024 * 1024))).toEqual({ problem: expect.stringContaining("40 MB") });
    expect(fileKind(file("huge.mp4", 2 * 1024 ** 3))).toEqual({ problem: expect.stringContaining("1 GB") });
    expect(fileKind(file("notes.pdf"))).toEqual({ problem: expect.stringContaining("Choose") });
  });

  it("writes date, place and counts", () => {
    expect(programWhenWhere({ event_date: "2026-12-28", place: "Kochi" })).toBe("28 Dec 2026 · Kochi");
    expect(programWhenWhere({ event_date: null, place: "Kochi" })).toBe("Kochi");
    expect(programCounts({ photo_count: 86, video_count: 1 })).toBe("86 photos · 1 video");
    expect(programCounts({ photo_count: 0, video_count: 0 })).toBe("");
  });
});
