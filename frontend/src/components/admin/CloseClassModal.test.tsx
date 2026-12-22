import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import CloseClassModal from "./CloseClassModal";
import * as api from "@/lib/classCloseoutApi";

const DETAIL: api.CloseoutDetail = {
  id: 7, title: "Adavu basics", course_title: "Bharatanatyam", batch_name: "BN 44",
  scheduled_start: "2026-12-22T12:30:00Z", ends_at: "2026-12-22T13:30:00Z", deadline: "2026-12-22T18:30:00Z",
  overdue: false, has_report: false, closed_at: null, not_held: false, excused: false,
  students: [
    { student: 1, name: "Anu", status: "PRESENT", minutes: 55, from_zoom: true, notes: "" },
    { student: 2, name: "Bala", status: null, minutes: 0, from_zoom: false, notes: "" },
  ],
  report: null, required: true, can_close_now: true, not_held_reason: "", was_late: false,
  batch_id: 44, duration_minutes: 60, meeting_provider: "ZOOM", meeting_url: "", description: "",
};

describe("CloseClassModal", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("needs every student marked and the required report fields", async () => {
    vi.spyOn(api, "fetchCloseout").mockResolvedValue(DETAIL);
    const submit = vi.spyOn(api, "submitCloseout").mockResolvedValue({ closed_at: "x", was_late: false });
    const done = vi.fn();
    render(<CloseClassModal classId={7} onClose={vi.fn()} onDone={done} />);

    expect(await screen.findByText("Anu")).toBeInTheDocument();
    expect(screen.getByText("Zoom: 55 min")).toBeInTheDocument();
    expect(screen.getByText("1 of 2 marked")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Submit and close class" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("1 not marked");

    fireEvent.click(within(screen.getByRole("group", { name: "Attendance for Bala" })).getByRole("button", { name: "Absent" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit and close class" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Write what was covered");

    fireEvent.change(screen.getByLabelText(/What was covered/), { target: { value: "Tatta adavu 1-8" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit and close class" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose how engaged");
    expect(submit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("radio", { name: /Good/ }));
    fireEvent.click(screen.getByRole("button", { name: "Submit and close class" }));
    await waitFor(() => expect(submit).toHaveBeenCalled());
    const [id, attendance, report] = submit.mock.calls[0];
    expect(id).toBe(7);
    expect(attendance).toEqual([{ student: 1, status: "PRESENT" }, { student: 2, status: "ABSENT" }]);
    expect(report).toMatchObject({ topics_covered: "Tatta adavu 1-8", student_engagement: "GOOD" });
    await waitFor(() => expect(done).toHaveBeenCalledWith("Class closed. Thank you!"));
  });

  it("'rest absent' fills only students not yet marked", async () => {
    vi.spyOn(api, "fetchCloseout").mockResolvedValue(DETAIL);
    render(<CloseClassModal classId={7} onClose={vi.fn()} onDone={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Rest absent" }));
    expect(within(screen.getByRole("group", { name: "Attendance for Anu" })).getByRole("button", { name: "Present" })).toHaveAttribute("aria-pressed", "true");
    expect(within(screen.getByRole("group", { name: "Attendance for Bala" })).getByRole("button", { name: "Absent" })).toHaveAttribute("aria-pressed", "true");
  });

  it("records a class that did not happen, with a reason", async () => {
    vi.spyOn(api, "fetchCloseout").mockResolvedValue(DETAIL);
    const notHeld = vi.spyOn(api, "markNotHeld").mockResolvedValue({ closed_at: "x" });
    render(<CloseClassModal classId={7} onClose={vi.fn()} onDone={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "The class did not happen?" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Write why");
    fireEvent.change(screen.getByLabelText(/Why\?/), { target: { value: "No students joined" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(notHeld).toHaveBeenCalledWith(7, "No students joined", undefined));
  });

  it("shows server errors", async () => {
    vi.spyOn(api, "fetchCloseout").mockRejectedValue(new Error("Only the class teacher or an admin can close this class."));
    render(<CloseClassModal classId={7} onClose={vi.fn()} onDone={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Only the class teacher");
  });

  it("schedules a make-up class for a class that did not happen", async () => {
    vi.spyOn(api, "fetchCloseout").mockResolvedValue(DETAIL);
    const create = vi.spyOn(api, "createMakeupClass").mockResolvedValue({ id: 99 });
    const notHeld = vi.spyOn(api, "markNotHeld").mockResolvedValue({ closed_at: "x" });
    const done = vi.fn();
    render(<CloseClassModal classId={7} onClose={vi.fn()} onDone={done} />);
    fireEvent.click(await screen.findByRole("button", { name: "The class did not happen?" }));
    fireEvent.change(screen.getByLabelText(/Why\?/), { target: { value: "Teacher unwell" } });
    fireEvent.click(screen.getByLabelText("Schedule a make-up class"));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose the date and time");
    expect(create).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2099-01-05" } });
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "18:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(notHeld).toHaveBeenCalledWith(7, "Teacher unwell", 99));
    const [original, start] = create.mock.calls[0];
    expect(original.batch_id).toBe(44);
    expect(start.getFullYear()).toBe(2099);
    expect(done.mock.calls[0][0]).toMatch(/Make-up class scheduled/);
  });

  it("refuses a make-up time in the past", async () => {
    vi.spyOn(api, "fetchCloseout").mockResolvedValue(DETAIL);
    const create = vi.spyOn(api, "createMakeupClass");
    render(<CloseClassModal classId={7} onClose={vi.fn()} onDone={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "The class did not happen?" }));
    fireEvent.change(screen.getByLabelText(/Why\?/), { target: { value: "Teacher unwell" } });
    fireEvent.click(screen.getByLabelText("Schedule a make-up class"));
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2020-01-05" } });
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "18:30" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("must be in the future");
    expect(create).not.toHaveBeenCalled();
  });
});
