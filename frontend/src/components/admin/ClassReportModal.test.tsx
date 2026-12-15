import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import ClassReportModal, { reportAccess, type ReportViewer } from "./ClassReportModal";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Synthetic data only.
const CLASS = {
  id: 501,
  title: "Adavu practice",
  scheduled_start: "2026-12-14T12:30:00Z",
  course_title: "G 182 CMS",
  batch_name: "Group Batch #894",
  instructor: 31,
  instructor_name: "Asha Menon",
  batch_mentor_id: 41,
  batch_mentor_name: "Ravi Kumar",
};
const ADMIN = { id: 7, is_superuser: true };
const TEACHER = { id: 31, is_teacher: true };
const MENTOR = { id: 41 };

const REPORT = {
  topics_covered: "Alarippu, Adavus 1-3",
  student_engagement: "GOOD",
  engagement_notes: "",
  areas_of_improvement: "",
  homework_instructions: "Practice 15 minutes",
  mentor_feedback: "",
  is_visible_to_students: false,
  teacher_name: "Asha Menon",
  updated_at: "2026-12-14T14:00:00Z",
  visible_to_students_toggled_by_name: null,
};

type Call = { method: string; path: string; body?: Record<string, unknown> };

function api(initial: Record<string, unknown> | null, answers: { save?: () => Response; load?: (() => Response)[] } = {}) {
  const calls: Call[] = [];
  let report = initial ? { ...initial } : null;
  const loads = [...(answers.load || [])];
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    const method = init?.method || "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    if (path === "/api/courses/live-classes/501/report/" && method === "GET") {
      const next = loads.shift();
      if (next) return next();
      return report ? json(report) : json({ detail: "No report submitted for this live class yet." }, 404);
    }
    if (path === "/api/courses/live-classes/501/report/") {
      if (answers.save) return answers.save();
      report = { ...REPORT, ...(report || {}), ...body };
      return json(report, initial ? 200 : 201);
    }
    if (path === "/api/courses/live-classes/501/toggle-report-visibility/") {
      report = { ...report, ...body, visible_to_students_toggled_by_name: "Ravi Kumar" };
      return json(report);
    }
    return json({}, 404);
  });
  return { fetcher, calls, posts: () => calls.filter((c) => c.method === "POST") };
}

function open(viewer: ReportViewer, a: ReturnType<typeof api>) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  render(<ClassReportModal fetcher={a.fetcher} liveClass={CLASS} viewer={viewer} onClose={onClose} onSaved={onSaved} />);
  return { onClose, onSaved };
}

const topicsBox = () => screen.getByRole("textbox", { name: "What was covered" });

describe("ClassReportModal", () => {
  it("new report: asks for the topics, then saves and shares it in one go (admin)", async () => {
    const a = api(null);
    const { onSaved } = open(ADMIN, a);

    expect(await screen.findByText("Not written yet")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Adavu practice" })).toBeInTheDocument();
    expect(document.activeElement).toBe(topicsBox());

    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    expect(await screen.findByText("Write what was covered in this class.")).toBeInTheDocument();
    expect(topicsBox()).toHaveAttribute("aria-invalid", "true");
    expect(a.posts()).toHaveLength(0);

    fireEvent.change(topicsBox(), { target: { value: "Alarippu in Tisra Ekam" } });
    expect(screen.queryByText("Write what was covered in this class.")).toBeNull();

    // Engagement is a set of cards; arrow keys move the choice.
    expect(screen.getByRole("radio", { name: /Good/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: /Excellent/ }));
    expect(screen.getByRole("radio", { name: /Excellent/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(screen.getByRole("radio", { name: /Excellent/ }), { key: "ArrowRight" });
    expect(screen.getByRole("radio", { name: /Good/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(screen.getByRole("radio", { name: /Good/ }), { key: "ArrowLeft" });
    expect(screen.getByRole("radio", { name: /Excellent/ })).toHaveAttribute("aria-checked", "true");

    fireEvent.change(screen.getByLabelText(/Practice before the next class/), { target: { value: "Adavus 1-4 daily" } });
    fireEvent.change(screen.getByRole("textbox", { name: "Mentor feedback" }), { target: { value: "Well taught." } });

    const share = screen.getByRole("switch", { name: "Share with students" });
    expect(share).toHaveAttribute("aria-checked", "false");
    fireEvent.click(share);
    expect(share).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("Students will see it once you save")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save report" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("Class report saved and shared with the batch's students."));
    expect(a.posts()).toEqual([
      {
        method: "POST",
        path: "/api/courses/live-classes/501/report/",
        body: {
          topics_covered: "Alarippu in Tisra Ekam",
          student_engagement: "EXCELLENT",
          engagement_notes: "",
          areas_of_improvement: "",
          homework_instructions: "Adavus 1-4 daily",
        },
      },
      {
        method: "POST",
        path: "/api/courses/live-classes/501/toggle-report-visibility/",
        body: { is_visible_to_students: true, mentor_feedback: "Well taught." },
      },
    ]);
  });

  it("teacher: edits their report; no share switch, and only the report is saved", async () => {
    const a = api(REPORT);
    const { onSaved, onClose } = open(TEACHER, a);

    expect(await screen.findByText("Private · in review")).toBeInTheDocument();
    expect(screen.getByText("Written by Asha Menon", { exact: false })).toBeInTheDocument();
    expect(topicsBox()).toHaveValue("Alarippu, Adavus 1-3");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Mentor feedback" })).toBeNull();
    expect(screen.getByText("Private until a mentor or admin shares it with students")).toBeInTheDocument();

    // Nothing changed yet: Save is off and Escape just closes.
    expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText(/Practice before the next class/), { target: { value: "Practice 20 minutes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("Class report saved."));
    expect(a.posts()).toHaveLength(1);
    expect(a.posts()[0].path).toBe("/api/courses/live-classes/501/report/");
    expect(a.posts()[0].body).toMatchObject({ homework_instructions: "Practice 20 minutes", topics_covered: "Alarippu, Adavus 1-3" });
  });

  it("mentor: reads the teacher's part, adds feedback and shares it", async () => {
    const a = api(REPORT);
    const { onSaved } = open(MENTOR, a);

    expect(await screen.findByText("Alarippu, Adavus 1-3")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "What was covered" })).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getByText("Only mentors and admins can see it")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Mentor feedback" }), { target: { value: "Good progress." } });
    fireEvent.click(screen.getByRole("switch", { name: "Share with students" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("Class report saved and shared with the batch's students."));
    expect(a.posts()).toEqual([
      {
        method: "POST",
        path: "/api/courses/live-classes/501/toggle-report-visibility/",
        body: { is_visible_to_students: true, mentor_feedback: "Good progress." },
      },
    ]);
  });

  it("mentor: says so plainly when the teacher hasn't written the report yet", async () => {
    open(MENTOR, api(null));
    expect(await screen.findByText("No report yet")).toBeInTheDocument();
    expect(screen.getByText(/Asha Menon hasn't written the report/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Save/ })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    // The corner X and the footer button.
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(2);
  });

  it("does not lose typed text by accident", async () => {
    const { onClose } = open(TEACHER, api(REPORT));
    await screen.findByText("Private · in review");
    fireEvent.change(topicsBox(), { target: { value: "Alarippu, Adavus 1-3, Jathiswaram" } });

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByText("You have unsaved changes. Close without saving?")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByText("You have unsaved changes. Close without saving?")).toBeNull();
    expect(topicsBox()).toHaveValue("Alarippu, Adavus 1-3, Jathiswaram");

    // A press on the dark backdrop asks too.
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement!);
    expect(screen.getByText("You have unsaved changes. Close without saving?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows the server's reason when saving fails and keeps the text", async () => {
    const a = api(REPORT, {
      save: () => json({ detail: "Only the assigned instructor or administrator can submit a class report." }, 403),
    });
    const { onSaved } = open(TEACHER, a);
    await screen.findByText("Private · in review");
    fireEvent.change(topicsBox(), { target: { value: "Changed topics" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Only the assigned instructor or administrator can submit a class report.");
    expect(onSaved).not.toHaveBeenCalled();
    expect(topicsBox()).toHaveValue("Changed topics");
    expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled();
  });

  it("Ctrl+Enter saves a new report", async () => {
    const a = api(null);
    const { onSaved } = open(TEACHER, a);
    await screen.findByText("Not written yet");
    fireEvent.change(topicsBox(), { target: { value: "Tattu Adavu" } });
    fireEvent.keyDown(topicsBox(), { key: "Enter", ctrlKey: true });
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith("Class report saved. A mentor or admin will review it and share it with students."),
    );
    expect(a.posts()).toHaveLength(1);
  });

  it("offers Try again when the report can't be loaded", async () => {
    const a = api(REPORT, { load: [() => json({ detail: "Server error" }, 500)] });
    open(ADMIN, a);
    expect(await screen.findByText("Couldn't open the report")).toBeInTheDocument();
    expect(screen.getByText("Server error")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Private · in review")).toBeInTheDocument();
    expect(topicsBox()).toHaveValue("Alarippu, Adavus 1-3");
  });
});

describe("reportAccess", () => {
  it("lets teachers write, mentors review and admins do both", () => {
    expect(reportAccess({ id: 7, is_staff: true }, CLASS)).toEqual({ canWrite: true, canReview: true });
    expect(reportAccess(TEACHER, CLASS)).toEqual({ canWrite: true, canReview: false });
    expect(reportAccess(MENTOR, CLASS)).toEqual({ canWrite: false, canReview: true });
    // A teacher who is this batch's mentor but doesn't teach the class only reviews.
    expect(reportAccess({ id: 41, is_teacher: true }, CLASS)).toEqual({ canWrite: false, canReview: true });
    // A substitute teacher writes.
    expect(reportAccess({ id: 55 }, { ...CLASS, substitute_instructor: 55 })).toEqual({ canWrite: true, canReview: false });
  });
});
