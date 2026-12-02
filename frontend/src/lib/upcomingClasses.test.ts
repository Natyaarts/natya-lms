import { describe, expect, it } from "vitest";
import { mergeTodayAndUpcoming } from "./upcomingClasses";

const c = (id: number, start: string, status = "SCHEDULED") => ({ id, scheduled_start: start, status });

describe("mergeTodayAndUpcoming", () => {
  it("joins today's and upcoming classes once each, earliest first", () => {
    const today = [c(1, "2026-12-02T00:30:00Z", "COMPLETED"), c(3, "2026-12-02T04:30:00Z")];
    const upcoming = [c(3, "2026-12-02T04:30:00Z"), c(4, "2026-12-03T04:30:00Z"), c(2, "2026-12-02T02:30:00Z", "LIVE")];
    expect(mergeTodayAndUpcoming(today, upcoming).map((r) => r.id)).toEqual([1, 2, 3, 4]);
  });

  it("leaves cancelled classes to the Cancelled tab", () => {
    expect(mergeTodayAndUpcoming([c(1, "2026-12-02T00:30:00Z", "CANCELLED")], [c(2, "2026-12-03T00:30:00Z")]).map((r) => r.id)).toEqual([2]);
  });

  it("copes with an empty or missing side", () => {
    expect(mergeTodayAndUpcoming([], [])).toEqual([]);
    expect(mergeTodayAndUpcoming(undefined as never, [c(5, "2026-12-03T00:30:00Z")]).map((r) => r.id)).toEqual([5]);
  });
});
