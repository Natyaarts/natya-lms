import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import LiveClassesPage from "./page";

// Synthetic data only.
const BATCHES = [
  { id: 40, course: 7, course_title: "G 76 BNJ", instructor: 5, instructor_name: "Teacher A", batch_type: "GROUP", student_count: 0, created_at: "2026-11-20T05:00:00Z" },
  { id: 33, course: 9, course_title: "CMJ Unit 2", instructor: 6, instructor_name: "Teacher B", batch_type: "ONE_TO_ONE", student_count: 1, created_at: "2026-11-10T05:00:00Z" },
  { id: 21, course: 7, course_title: "G 76 BNJ", instructor: 5, instructor_name: "Teacher A", mentor_name: "Mentor M", batch_type: "GROUP", student_count: 24, created_at: "2026-11-01T05:00:00Z" },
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
};

describe("Admin Live Classes: Batches tab grouped by course", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  beforeEach(() => {
    fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = url.pathname;
      if (path === "/api/auth/user/") return json({ id: 1, username: "admin", is_superuser: true, is_staff: true });
      if (path === "/api/courses/live-batches/" && (!init?.method || init.method === "GET")) return json(BATCHES);
      if (path.startsWith("/api/courses/live-batches/") && init?.method === "DELETE") return new Response(null, { status: 204 });
      if (path === "/api/courses/live-classes/upcoming/") return json({ count: UPCOMING.length, next: null, results: UPCOMING });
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
  });

  const openBatchesTab = async () => {
    render(<LiveClassesPage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Batches \(3\)/ }));
    await screen.findByTestId("batch-group-7");
  };
  const footer = () => screen.getByText(/Showing/).closest("span")!;

  it("shows each course once, with paging counted in courses", async () => {
    await openBatchesTab();
    expect(screen.getAllByText("G 76 BNJ")).toHaveLength(1);
    expect(within(screen.getByTestId("batch-group-7")).getByText("2 batches")).toBeInTheDocument();
    expect(screen.getByTestId("batch-group-9")).toBeInTheDocument();
    expect(footer()).toHaveTextContent("Showing 1 to 2 of 2 courses (3 batches)");
    expect(screen.getAllByText("Batch enrolments").length).toBeGreaterThan(0);
    expect(screen.queryByText("Students")).not.toBeInTheDocument();
    expect(await within(screen.getByTestId("batch-group-7")).findByText("Wed, 2 Dec 2099")).toBeInTheDocument();
    // The page's Schedule Class button is still there.
    expect(screen.getAllByRole("button", { name: /Schedule Class/ }).length).toBeGreaterThan(0);
  });

  it("keeps the existing search and instructor / mentor / type filters", async () => {
    await openBatchesTab();
    const search = screen.getByPlaceholderText("Search batches by course, mentor, or instructor...");

    fireEvent.change(search, { target: { value: "cmj" } });
    expect(screen.queryByTestId("batch-group-7")).not.toBeInTheDocument();
    expect(screen.getByTestId("batch-group-9")).toBeInTheDocument();
    expect(footer()).toHaveTextContent("of 1 course (1 batch, filtered from 3)");

    fireEvent.change(search, { target: { value: "40" } }); // a batch id
    expect(within(screen.getByTestId("batch-group-7")).getByText("1 of 2 batches shown (filtered)")).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "" } });

    const selects = screen.getAllByRole("combobox");
    const instructorFilter = selects.find((s) => within(s).queryByText("All Instructors"))!;
    fireEvent.change(instructorFilter, { target: { value: "Teacher B" } });
    expect(screen.queryByTestId("batch-group-7")).not.toBeInTheDocument();
    expect(screen.getByTestId("batch-group-9")).toBeInTheDocument();
    expect(within(screen.getByTestId("batch-group-9")).getByText("1 batch")).toBeInTheDocument(); // its only batch: not "filtered"
    fireEvent.change(instructorFilter, { target: { value: "ALL" } });

    const mentorFilter = selects.find((s) => within(s).queryByText("All Mentors"))!;
    fireEvent.change(mentorFilter, { target: { value: "ASSIGNED" } });
    const g76 = screen.getByTestId("batch-group-7");
    expect(within(g76).getByText("1 of 2 batches shown (filtered)")).toBeInTheDocument();
    fireEvent.click(within(g76).getByRole("button", { name: /View classes/ }));
    expect(within(g76).getByText(/1 more batch of this course is hidden by the current search or filters/)).toBeInTheDocument();
    expect(within(g76).queryByTestId("batch-row-40")).not.toBeInTheDocument();
    expect(within(g76).getByTestId("batch-row-21")).toBeInTheDocument();
    expect(screen.queryByTestId("batch-group-9")).not.toBeInTheDocument();
    fireEvent.change(mentorFilter, { target: { value: "ALL" } });

    const typeFilter = selects.find((s) => within(s).queryByText(/All (Types|Batch Types)/))!;
    fireEvent.change(typeFilter, { target: { value: "ONE_TO_ONE" } });
    expect(screen.queryByTestId("batch-group-7")).not.toBeInTheDocument();
    expect(screen.getByTestId("batch-group-9")).toBeInTheDocument();
  });

  it("View classes shows the batches with the existing actions, and the classes", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await openBatchesTab();
    const g76 = screen.getByTestId("batch-group-7");
    fireEvent.click(within(g76).getByRole("button", { name: /View classes/ }));

    const b21 = within(g76).getByTestId("batch-row-21");
    expect(within(b21).getByRole("button", { name: /Manage Students/ })).toBeInTheDocument();
    expect(within(b21).getByRole("button", { name: /Schedule Class/ })).toBeInTheDocument();
    expect(within(b21).getByTitle("Delete Batch")).toBeInTheDocument();
    expect(await within(within(g76).getByTestId("batch-row-40")).findByText(/No students in this batch/)).toBeInTheDocument();

    const row = await within(g76).findByTestId("class-row-101");
    expect(row).toHaveTextContent("Wed, 2 Dec 2099");
    expect(row).toHaveTextContent("6:00 PM – 7:00 PM");
    expect(row).toHaveTextContent("SCHEDULED");
    expect(within(g76).getByTestId("class-row-201")).toHaveTextContent("COMPLETED");

    // Batch details opens the existing Manage Batch window (it loads that batch's students).
    fireEvent.click(within(b21).getByRole("button", { name: "Batch #21" }));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/api/courses/live-batches/21/students/"))).toBe(true),
    );

    // Delete still asks first and calls the same endpoint as before (mocked here).
    fireEvent.click(within(within(screen.getByTestId("batch-group-7")).getByTestId("batch-row-40")).getByTitle("Delete Batch"));
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u, i]) => String(u).endsWith("/api/courses/live-batches/40/") && i?.method === "DELETE")).toBe(true),
    );
    expect(window.confirm).toHaveBeenCalledTimes(1);
  });

  it("every batch keeps its ID and its Manage, Schedule and Delete actions", async () => {
    await openBatchesTab();
    for (const [courseId, batchIds] of [[7, [21, 40]], [9, [33]]] as const) {
      const g = screen.getByTestId(`batch-group-${courseId}`);
      fireEvent.click(within(g).getByRole("button", { name: /View classes/ }));
      for (const id of batchIds) {
        const row = within(g).getByTestId(`batch-row-${id}`);
        expect(within(row).getByRole("button", { name: `Batch #${id}` })).toBeInTheDocument();
        expect(within(row).getByRole("button", { name: /Manage Students/ })).toBeInTheDocument();
        expect(within(row).getByRole("button", { name: /Schedule Class/ })).toBeInTheDocument();
        expect(within(row).getByTitle("Delete Batch")).toBeInTheDocument();
      }
    }
    // Every batch from the API is reachable: 3 batch rows for 3 batches.
    expect(screen.getAllByTestId(/^batch-row-/)).toHaveLength(3);
  });
});
