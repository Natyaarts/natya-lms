import { describe, it, expect } from "vitest";
import { fileKind, groupPhotos, moveTo, programCounts, programWhenWhere, type ProgramMedia } from "./programsApi";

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

describe("moveTo", () => {
  it("takes the item out and puts it in the new place", () => {
    expect(moveTo([1, 2, 3, 4, 5], 0, 3)).toEqual([2, 3, 4, 1, 5]);
    expect(moveTo([1, 2, 3, 4, 5], 4, 1)).toEqual([1, 5, 2, 3, 4]);
    expect(moveTo([1, 2, 3], 1, 2)).toEqual([1, 3, 2]);
  });
  it("leaves the list alone for the same place or a place outside it", () => {
    const list = [1, 2, 3];
    expect(moveTo(list, 1, 1)).toBe(list);
    expect(moveTo(list, -1, 2)).toBe(list);
    expect(moveTo(list, 0, 3)).toBe(list);
  });
});

describe("groupPhotos", () => {
  const ph = (id: number, section: number | null) =>
    ({ id, kind: "PHOTO", url: null, thumb_url: null, width: null, height: null, caption: "", section }) as ProgramMedia;

  it("groups by section in the sections' order, keeps empty sections, puts the rest last", () => {
    const groups = groupPhotos([ph(1, 2), ph(2, null), ph(3, 1), ph(4, 2), ph(5, 99)], [
      { id: 1, name: "Chilanka Pooja" },
      { id: 2, name: "On stage" },
      { id: 3, name: "Backstage" },
    ]);
    expect(groups.map((g) => [g.section?.name ?? "none", g.items.map((p) => p.id)])).toEqual([
      ["Chilanka Pooja", [3]],
      ["On stage", [1, 4]],
      ["Backstage", []],
      ["none", [2, 5]],
    ]);
  });

  it("no sections: one group, or nothing when there are no photos", () => {
    expect(groupPhotos([ph(1, null)]).map((g) => g.key)).toEqual(["none"]);
    expect(groupPhotos([], [])).toEqual([]);
  });
});
