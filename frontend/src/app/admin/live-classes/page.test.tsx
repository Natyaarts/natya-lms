import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import LiveClassesPage from "./page";

// Synthetic data only. Course 7 has three separate batches; course 9 has one.
const BATCHES = [
  { id: 40, course: 7, course_title: "G 76 BNJ", instructor: 5, instructor_name: "Teacher A", batch_type: "GROUP", student_count: 0, created_at: "2026-11-20T05:00:00Z" },
  { id: 33, course: 9, course_title: "CMJ Unit 2", instructor: 6, instructor_name: "Teacher B", batch_type: "ONE_TO_ONE", student_count: 1, created_at: "2026-11-10T05:00:00Z" },
  { id: 21, course: 7, course_title: "G 76 BNJ", instructor: 5, instructor_name: "Teacher A", mentor_name: "Mentor M", batch_type: "GROUP", student_count: 24, created_at: "2026-11-01T05:00:00Z" },
  { id: 12, course: 7, course_title: "G 76 BNJ", instructor: 7, instructor_name: "Teacher C", batch_type: "GROUP", student_count: 1, created_at: "2026-10-01T05:00:00Z" },
];
const lc = (id: number, batch: number, start: string, status = "SCHEDULED") => ({
  id, batch, title: `Adavu ${id}`, scheduled_start: start, duration_minutes: 60, status,
  instructor_name: "Teacher A", course_title: "G 76 BNJ", batch_name: `Group Batch #${batch}`, meeting_provider: "ZOOM",
});
const UPCOMING = [lc(101, 21, "2099-12-02T12:30:00Z"), lc(103, 40, "2099-12-03T12:30:00Z")];
const BY_BATCH: Record<string, unknown[]> = {
  "21": [UPCOMING[0], lc(201, 21, "2026-10-01T12:30:00Z", "COMPLETED")],
  "40": [UPCOMING[1]],
  "33": [],
  "12": [],
};
const STUDENTS: Record<string, unknown[]> = {
  "21": [
    { id: 1, student: 901, student_name: "Anu K", student_username: "anu", student_phone: "+910000000901", created_at: "2026-11-02T05:00:00Z" },
    { id: 2, student: 902, student_name: "Bala R", student_username: "bala", student_phone: "+910000000902", created_at: "2026-11-02T05:00:00Z" },
  ],
  "12": [{ id: 3, student: 903, student_name: "Chitra S", student_username: "chitra", created_at: "2026-10-02T05:00:00Z" }],
  "40": [],
  "33": [{ id: 4, student: 904, student_name: "Devi P", student_username: "devi", created_at: "2026-11-11T05:00:00Z" }],
};

const HISTORY = [
  { ...lc(301, 21, "2026-12-01T12:30:00Z", "COMPLETED"), title: "No recording class", recording_url: "" },
  {
    ...lc(302, 21, "2026-11-30T12:30:00Z", "COMPLETED"), title: "Uploaded by hand", meeting_provider: "OTHER", meeting_url: "",
    is_recording_only: true, recording_url: "https://bucket.s3.ap-south-1.amazonaws.com/recordings/manual/batch_21/x.mp4?sig=1",
  },
];

describe("Admin Live Classes: Batches tab (course headings, independent batch rows)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  beforeEach(() => {
    fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname;
      const method = init?.method || "GET";
      if (path === "/api/auth/user/") return json({ id: 1, username: "admin", is_superuser: true, is_staff: true });
      if (path === "/api/courses/live-batches/" && method === "GET") return json(BATCHES);
      const students = path.match(/^\/api\/courses\/live-batches\/(\d+)\/students\/$/);
      if (students && method === "GET") return json(STUDENTS[students[1]] || []);
      if (path.startsWith("/api/courses/live-batches/") && method === "DELETE") return new Response(null, { status: 204 });
      if (path === "/api/courses/live-classes/upcoming/") return json({ count: UPCOMING.length, next: null, results: UPCOMING });
      if (path === "/api/courses/live-classes/upcoming-by-batch/") {
        // One upcoming class per batch in this data, so each is its batch's next.
        return json(UPCOMING.map((c) => ({ batch: c.batch, upcoming_count: 1, next: c })));
      }
      if (path === "/api/courses/live-classes/history/") {
        if (url.searchParams.get("q") === "zzz") return json({ count: 0, next: null, results: [] });
        return json({ count: HISTORY.length, next: null, results: HISTORY });
      }
      const report = path.match(/^\/api\/courses\/live-classes\/(\d+)\/report\/$/);
      if (report && method === "GET") return json({ detail: "No report submitted for this live class yet." }, 404);
      if (report && method === "POST") return json({ ...JSON.parse(String(init?.body)), is_visible_to_students: false, teacher_name: "admin" }, 201);
      if (path === "/api/courses/live-classes/") {
        const rows = BY_BATCH[url.searchParams.get("batch") || ""] || [];
        return json({ count: rows.length, next: null, results: rows });
      }
      return json([]);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const openBatchesTab = async () => {
    render(<LiveClassesPage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Batches \(4\)/ }));
    await screen.findByTestId("batch-group-7");
  };
  const footer = () => screen.getByText(/Showing/).closest("span")!;
  const group = (id: number) => screen.getByTestId(`batch-group-${id}`);
  const row = (id: number) => screen.getByTestId(`batch-row-${id}`);

  it("shows each course once as a heading, with its batches as separate rows; pages count courses", async () => {
    await openBatchesTab();
    expect(screen.getAllByRole("heading", { name: "G 76 BNJ" })).toHaveLength(1);
    expect(within(group(7)).getByText("3 Separate Batches")).toBeInTheDocument();
    expect(within(group(7)).getAllByTestId(/^batch-row-/).map((r) => r.dataset.testid)).toEqual([
      "batch-row-12", "batch-row-21", "batch-row-40",
    ]);
    expect(within(group(9)).getByText("1 Batch")).toBeInTheDocument();
    expect(footer()).toHaveTextContent("Showing 1 to 2 of 2 courses (4 batches)");
    expect(await within(row(21)).findByText(/Wed, 2 Dec 2099/)).toBeInTheDocument();
    // Classes are scheduled from a batch: one Schedule Class button per batch, none at the top of the page.
    expect(screen.getAllByRole("button", { name: /Schedule Class/ })).toHaveLength(4);
  });

  it("keeps the existing search and instructor / mentor / type filters", async () => {
    await openBatchesTab();
    const search = screen.getByPlaceholderText("Search batches by course, mentor, or instructor...");

    fireEvent.change(search, { target: { value: "cmj" } });
    expect(screen.queryByTestId("batch-group-7")).not.toBeInTheDocument();
    expect(group(9)).toBeInTheDocument();
    expect(footer()).toHaveTextContent("of 1 course (1 batch, filtered from 4)");

    fireEvent.change(search, { target: { value: "40" } }); // a batch id
    expect(within(group(7)).getByText("1 shown · 2 hidden by filters")).toBeInTheDocument();
    expect(within(group(7)).getAllByTestId(/^batch-row-/).map((r) => r.dataset.testid)).toEqual(["batch-row-40"]);
    fireEvent.change(search, { target: { value: "" } });

    const selects = screen.getAllByRole("combobox");
    const instructorFilter = selects.find((s) => within(s).queryByText("All Instructors"))!;
    fireEvent.change(instructorFilter, { target: { value: "Teacher C" } });
    expect(within(group(7)).getAllByTestId(/^batch-row-/).map((r) => r.dataset.testid)).toEqual(["batch-row-12"]);
    expect(screen.queryByTestId("batch-group-9")).not.toBeInTheDocument();
    fireEvent.change(instructorFilter, { target: { value: "ALL" } });

    const mentorFilter = selects.find((s) => within(s).queryByText("All Mentors"))!;
    fireEvent.change(mentorFilter, { target: { value: "ASSIGNED" } });
    expect(within(group(7)).getAllByTestId(/^batch-row-/).map((r) => r.dataset.testid)).toEqual(["batch-row-21"]);
    expect(within(group(7)).getByText("1 shown · 2 hidden by filters")).toBeInTheDocument();
    expect(screen.queryByTestId("batch-group-9")).not.toBeInTheDocument();
    fireEvent.change(mentorFilter, { target: { value: "ALL" } });

    const typeFilter = selects.find((s) => within(s).queryByText(/All (Types|Batch Types)/))!;
    fireEvent.change(typeFilter, { target: { value: "ONE_TO_ONE" } });
    expect(screen.queryByTestId("batch-group-7")).not.toBeInTheDocument();
    expect(group(9)).toBeInTheDocument();
  });

  it("every batch row shows its ID and its own Manage, Schedule and Delete actions", async () => {
    await openBatchesTab();
    expect(screen.getAllByTestId(/^batch-row-/)).toHaveLength(4);
    for (const id of [12, 21, 40, 33]) {
      const r = row(id);
      expect(within(r).getByRole("button", { name: `Batch #${id}` })).toBeInTheDocument();
      expect(within(r).getByRole("button", { name: /Manage Students/ })).toBeInTheDocument();
      expect(within(r).getByRole("button", { name: /Schedule Class/ })).toBeInTheDocument();
      expect(within(r).getByTitle("Delete Batch")).toBeInTheDocument();
    }
    expect(await within(row(40)).findByText(/No students in this batch, so no student can see or join/)).toBeInTheDocument();
  });

  it("Manage Students opens the batch box straight on its students", async () => {
    await openBatchesTab();
    fireEvent.click(within(row(21)).getByRole("button", { name: /Manage Students/ }));
    const dialog = await screen.findByRole("dialog", { name: "Batch #21" });
    expect(within(dialog).getByRole("tab", { name: /Students/ })).toHaveAttribute("aria-selected", "true");
    const members = within(dialog).getByRole("region", { name: "Students in this batch" });
    expect(await within(members).findByText("Anu K")).toBeInTheDocument();
    expect(within(members).getByText("Bala R")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Batch #21" })).not.toBeInTheDocument();
  });

  it("clicking a batch shows only that batch's students and classes; its window and delete still work", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await openBatchesTab();
    fireEvent.click(within(row(21)).getByRole("button", { name: "Batch #21" }));
    const d21 = within(row(21)).getByTestId("batch-details-21");
    expect(await within(d21).findByText("Anu K")).toBeInTheDocument();
    expect(within(d21).getByText("Bala R")).toBeInTheDocument();
    expect(within(d21).queryByText("Chitra S")).not.toBeInTheDocument();
    const cls = await within(d21).findByTestId("class-row-101");
    expect(cls).toHaveTextContent("Wed, 2 Dec 2099");
    expect(cls).toHaveTextContent("6:00 PM – 7:00 PM");
    expect(cls).toHaveTextContent("SCHEDULED");
    expect(within(d21).getByTestId("class-row-201")).toHaveTextContent("COMPLETED");
    expect(within(d21).queryByTestId("class-row-103")).not.toBeInTheDocument(); // batch #40's class

    // "Open batch window" opens the existing window for this batch.
    fireEvent.click(within(d21).getByRole("button", { name: /Open batch window/ }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("G 76 BNJ");

    // Delete still asks first and calls the same endpoint as before (mocked here).
    fireEvent.click(within(row(40)).getByTitle("Delete Batch"));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u, i]) => String(u).endsWith("/api/courses/live-batches/40/") && i?.method === "DELETE")).toBe(true),
    );
    expect(window.confirm).toHaveBeenCalledTimes(1);
  });

  it("History: Upload recording for a batch and date, Upload video on a class without one", async () => {
    render(<LiveClassesPage />);
    fireEvent.click(await screen.findByRole("button", { name: /^history$/i }));
    await screen.findAllByText("No recording class");
    expect(screen.getAllByText("Recording only").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Uploaded/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: /Upload recording/ }));
    let dialog = await screen.findByRole("dialog", { name: "Upload class recording" });
    expect(within(dialog).getByLabelText("Search batches")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getAllByRole("button", { name: /Upload video/ })[0]);
    dialog = await screen.findByRole("dialog", { name: "Upload class recording" });
    expect(within(dialog).getByText("No recording class")).toBeInTheDocument();
    expect(within(dialog).queryByLabelText("Search batches")).not.toBeInTheDocument();
  });

  it("History: filters are applied on the server; the list never reloads on a timer", async () => {
    const intervals = vi.spyOn(window, "setInterval");
    const historyCalls = () =>
      fetchMock.mock.calls.map(([u]) => new URL(String(u))).filter((u) => u.pathname === "/api/courses/live-classes/history/");
    const lastHistory = () => historyCalls().at(-1)!.searchParams;

    render(<LiveClassesPage />);
    fireEvent.click(await screen.findByRole("button", { name: /^history$/i }));
    await screen.findAllByText("No recording class");
    expect(screen.getByTestId("history-total")).toHaveTextContent("2 completed classes");
    expect(lastHistory().get("page")).toBe("1");
    expect(lastHistory().get("page_size")).toBe("20");

    // Date: a preset sends calendar days plus the browser's time zone.
    fireEvent.click(screen.getByRole("button", { name: "Date" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Date filter" })).getByRole("option", { name: /Last 7 days/ }));
    await waitFor(() => expect(lastHistory().get("date_from")).toMatch(/^\d{4}-\d{2}-\d{2}$/));
    expect(lastHistory().get("tz")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Date filter" })).toBeNull();

    // A custom range is applied with one click.
    fireEvent.click(screen.getByRole("button", { name: "Date: Last 7 days" }));
    fireEvent.change(screen.getByLabelText("From date"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("To date"), { target: { value: "2026-11-30" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply range" }));
    await waitFor(() => expect(lastHistory().get("date_to")).toBe("2026-11-30"));
    expect(lastHistory().get("date_from")).toBe("2026-11-01");

    // Course: a searchable list built from the batches.
    fireEvent.click(screen.getByRole("button", { name: "Course" }));
    const box = screen.getByRole("combobox", { name: "Search courses" });
    fireEvent.change(box, { target: { value: "cmj" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(lastHistory().get("course")).toBe("9"));
    expect(screen.getByRole("button", { name: "Course: CMJ Unit 2" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Report" }));
    fireEvent.click(screen.getByRole("option", { name: "No report" }));
    await waitFor(() => expect(lastHistory().get("report")).toBe("missing"));

    // Less common filters live under "More filters"; a chosen one gets its own pill.
    fireEvent.click(screen.getByRole("button", { name: "More filters" }));
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Provider" })).getByRole("radio", { name: "Uploaded video" }));
    await waitFor(() => expect(lastHistory().get("provider")).toBe("UPLOADED"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("button", { name: "Provider: Uploaded video" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sort: Newest first" }));
    fireEvent.click(screen.getByRole("option", { name: "Oldest first" }));
    await waitFor(() => expect(lastHistory().get("sort")).toBe("oldest"));

    // Each chosen filter has its own remove (x).
    fireEvent.click(screen.getByRole("button", { name: "Remove Course filter" }));
    await waitFor(() => expect(lastHistory().get("course")).toBeNull());
    expect(lastHistory().get("report")).toBe("missing");
    expect(screen.getByTestId("history-total")).toHaveTextContent("completed class");

    // Nothing found: say so, and offer to clear every filter (the sort order stays).
    fireEvent.change(screen.getByRole("textbox", { name: "Search class history" }), { target: { value: "zzz" } });
    expect(await screen.findByText("No completed classes match these filters.")).toBeInTheDocument();
    expect(lastHistory().get("q")).toBe("zzz");
    fireEvent.click(screen.getAllByRole("button", { name: "Clear all filters" })[0]);
    await screen.findAllByText("No recording class");
    const cleared = lastHistory();
    expect(["q", "date_from", "report", "provider"].map((k) => cleared.get(k))).toEqual([null, null, null, null]);
    expect(cleared.get("sort")).toBe("oldest");
    expect(screen.getByRole("textbox", { name: "Search class history" })).toHaveValue("");

    // No timed auto-reload of the list (it used to redraw every 15-45 s).
    expect(intervals.mock.calls.filter(([, ms]) => ms === 15000 || ms === 45000)).toHaveLength(0);
    const before = historyCalls().length;
    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    await waitFor(() => expect(historyCalls().length).toBe(before + 1));
  });

  it("History: Add report opens the class report form; saving closes it and reloads the list", async () => {
    const historyCalls = () =>
      fetchMock.mock.calls.filter(([u]) => new URL(String(u)).pathname === "/api/courses/live-classes/history/").length;
    render(<LiveClassesPage />);
    fireEvent.click(await screen.findByRole("button", { name: /^history$/i }));
    await screen.findAllByText("No recording class");

    fireEvent.click(screen.getAllByRole("button", { name: /Add report/ })[0]);
    const dialog = await screen.findByRole("dialog", { name: "No recording class" });
    expect(await within(dialog).findByText("Not written yet")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "What was covered" }), { target: { value: "Adavus 1-3" } });

    const before = historyCalls();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save report" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText(/Class report saved/)).toBeInTheDocument();
    await waitFor(() => expect(historyCalls()).toBe(before + 1));
    const post = fetchMock.mock.calls.find(([u, i]) => String(u).endsWith("/live-classes/301/report/") && i?.method === "POST");
    expect(JSON.parse(String(post![1].body))).toMatchObject({ topics_covered: "Adavus 1-3", student_engagement: "GOOD" });
  });
});
