import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import DailyCheckPanel from "./DailyCheckPanel";
import { DAY } from "@/lib/dailyCheck.fixture";

const fetchMock = vi.fn();

function reply(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: () => Promise.resolve(body) } as Response);
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

describe("DailyCheckPanel", () => {
  it("shows the day's gaps and the details behind each card", async () => {
    fetchMock.mockImplementation(() => reply(DAY));
    render(<DailyCheckPanel />);
    const attendanceCard = await screen.findByTestId("daily-card-attendance");
    expect(fetchMock.mock.calls[0][0]).toContain("/api/courses/admin/daily-check/?date=");
    expect(within(attendanceCard).getByText("1")).toBeTruthy();

    // Attendance card (default): only the class without teacher attendance.
    let table = screen.getByTestId("daily-classes");
    expect(within(table).getByText("Tara")).toBeTruthy();
    expect(within(table).queryByText("Live class")).toBeNull();

    // Opening a class shows its students.
    fireEvent.click(screen.getByTestId("daily-class-10"));
    expect(within(screen.getByTestId("daily-class-students-10")).getByText("+919800000001")).toBeTruthy();

    // Report card: both finished classes.
    fireEvent.click(screen.getByTestId("daily-card-report"));
    table = screen.getByTestId("daily-classes");
    expect(within(table).getByText("Live class")).toBeTruthy();
    expect(within(table).getByText("Tara")).toBeTruthy();

    // Teacher filter from the By teacher table.
    fireEvent.click(screen.getAllByText("Priji C")[0]);
    table = screen.getByTestId("daily-classes");
    expect(within(table).queryByText("Tara")).toBeNull();

    // Students absent: student-level list with class, batch and teacher.
    fireEvent.click(screen.getByTestId("daily-card-absent"));
    const students = screen.getByTestId("daily-students");
    expect(within(students).getByText("Bala")).toBeTruthy();
    expect(within(students).getByText("Group Batch #682")).toBeTruthy();
  });

  it("loads another day from the 7-day strip", async () => {
    fetchMock.mockImplementation(() => reply(DAY));
    render(<DailyCheckPanel />);
    await screen.findByTestId("daily-card-attendance");
    fireEvent.click(screen.getByLabelText("Previous day"));
    await screen.findByTestId("daily-card-attendance");
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(fetchMock.mock.calls.at(-1)![0]).not.toEqual(fetchMock.mock.calls[0][0]);
  });

  it("shows the server's error", async () => {
    fetchMock.mockImplementation(() => reply({ detail: "date must be YYYY-MM-DD." }, false, 400));
    render(<DailyCheckPanel />);
    expect(await screen.findByText("date must be YYYY-MM-DD.")).toBeTruthy();
  });
});
