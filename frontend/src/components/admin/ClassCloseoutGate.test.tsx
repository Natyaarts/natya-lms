import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import ClassCloseoutGate from "./ClassCloseoutGate";
import * as api from "@/lib/classCloseoutApi";

const row = (id: number, overdue: boolean): api.CloseoutSummary => ({
  id, title: `Class ${id}`, course_title: "", batch_name: "BN 44", scheduled_start: "2026-12-22T12:30:00Z",
  ends_at: "2026-12-22T13:30:00Z", deadline: "2026-12-22T18:30:00Z", overdue, has_report: false,
  closed_at: null, not_held: false, excused: false,
});

describe("ClassCloseoutGate", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("shows a banner while nothing is overdue", async () => {
    vi.spyOn(api, "fetchMyPendingCloseouts").mockResolvedValue({ results: [row(1, false)], overdue_count: 0 });
    render(<ClassCloseoutGate pathname="/admin/courses" blocking />);
    expect(await screen.findByText(/1 class needs attendance/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("blocks teachers once a class is overdue", async () => {
    vi.spyOn(api, "fetchMyPendingCloseouts").mockResolvedValue({ results: [row(1, true)], overdue_count: 1 });
    render(<ClassCloseoutGate pathname="/admin/courses" blocking />);
    expect(await screen.findByRole("dialog", { name: "Classes waiting to be closed" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close class" })).toBeInTheDocument();
  });

  it("never blocks Live Classes, so the next class can start", async () => {
    vi.spyOn(api, "fetchMyPendingCloseouts").mockResolvedValue({ results: [row(1, true)], overdue_count: 1 });
    render(<ClassCloseoutGate pathname="/admin/live-classes" blocking />);
    expect(await screen.findByText(/1 class needs attendance/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not block admins", async () => {
    vi.spyOn(api, "fetchMyPendingCloseouts").mockResolvedValue({ results: [row(1, true)], overdue_count: 1 });
    render(<ClassCloseoutGate pathname="/admin/users" blocking={false} />);
    expect(await screen.findByText(/1 class needs attendance/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("never locks anyone out when the check fails", async () => {
    const f = vi.spyOn(api, "fetchMyPendingCloseouts").mockRejectedValue(new Error("down"));
    const { container } = render(<ClassCloseoutGate pathname="/admin/courses" blocking />);
    await vi.waitFor(() => expect(f).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
