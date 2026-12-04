import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import BatchGroupList, { type BatchStudentRow } from "./BatchGroupList";
import { groupBatchesByCourse, type BatchRow, type ClassRow } from "@/lib/batchGroups";

// Synthetic data only. Course 7 has three separate batches; course 9 has one.
const BATCHES: BatchRow[] = [
  { id: 40, course: 7, course_title: "G 76 BNJ", instructor_name: "Teacher A", batch_type: "GROUP", student_count: 0, created_at: "2026-11-20T05:00:00Z" },
  { id: 33, course: 9, course_title: "CMJ Unit 2", instructor_name: "Teacher B", mentor_name: "Mentor N", batch_type: "ONE_TO_ONE", student_count: 1, max_participants: 1, created_at: "2026-11-10T05:00:00Z" },
  { id: 21, course: 7, course_title: "G 76 BNJ", instructor_name: "Teacher A", mentor_name: "Mentor M", batch_type: "GROUP", student_count: 24, max_participants: 30, created_at: "2026-11-01T05:00:00Z" },
  { id: 12, course: 7, course_title: "G 76 BNJ", instructor_name: "Teacher C", batch_type: "GROUP", student_count: 1, created_at: "2026-10-01T05:00:00Z" },
];

const cls = (id: number, batch: number, start: string, status = "SCHEDULED", instructor = "Teacher A"): ClassRow => ({
  id, batch, scheduled_start: start, duration_minutes: 60, status, title: `Adavu ${id}`, instructor_name: instructor,
});
// Far-future upcoming classes so they stay "upcoming" whenever the test runs.
const UPCOMING: ClassRow[] = [
  cls(101, 21, "2099-12-02T12:30:00Z"),
  cls(102, 21, "2099-12-04T12:30:00Z"),
  cls(103, 40, "2099-12-03T12:30:00Z"),
  cls(104, 33, "2099-12-05T04:30:00Z", "SCHEDULED", "Teacher B"),
];
const PAST_21: ClassRow[] = Array.from({ length: 12 }, (_, i) =>
  cls(200 + i, 21, `2026-10-${String(i + 1).padStart(2, "0")}T12:30:00Z`, i === 0 ? "CANCELLED" : "COMPLETED"),
);
const CLASSES: Record<string, ClassRow[]> = { "21": [UPCOMING[0], UPCOMING[1], ...PAST_21], "40": [UPCOMING[2]], "33": [UPCOMING[3]], "12": [] };
const stu = (id: number, student: number, name: string): BatchStudentRow => ({
  id, student, student_name: name, student_username: `u${student}`, student_phone: `+9100000${student}`, created_at: "2026-11-02T05:00:00Z",
});
const STUDENTS: Record<string, BatchStudentRow[]> = {
  "21": [stu(1, 901, "Anu K"), stu(2, 902, "Bala R")],
  "12": [stu(3, 903, "Chitra S")],
  "40": [],
  "33": [stu(4, 904, "Devi P")],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let fail: { upcoming: boolean; classes: boolean; students: boolean };
// Whether the API has the one-request per-batch summary (older API: 404).
let serveSummary = false;
const SUMMARY = [21, 33, 40].map((batch) => {
  const rows = UPCOMING.filter((c) => c.batch === batch);
  return { batch, upcoming_count: rows.length, next: rows[0] };
});
const makeFetcher = () =>
  vi.fn(async (path: string) => {
    const url = new URL(path, "http://api");
    if (url.pathname === "/api/courses/live-classes/upcoming-by-batch/") {
      if (!serveSummary) return json({ detail: "Not found." }, 404);
      return fail.upcoming ? json({}, 500) : json(SUMMARY);
    }
    if (url.pathname === "/api/courses/live-classes/upcoming/") {
      return fail.upcoming ? json({}, 500) : json({ count: UPCOMING.length, next: null, results: UPCOMING });
    }
    if (url.pathname === "/api/courses/live-classes/") {
      if (fail.classes) return json({}, 500);
      const rows = CLASSES[url.searchParams.get("batch") || ""] || [];
      return json({ count: rows.length, next: null, results: rows });
    }
    const m = url.pathname.match(/^\/api\/courses\/live-batches\/(\d+)\/students\/$/);
    if (m) return fail.students ? json({}, 500) : json(STUDENTS[m[1]] || []);
    return json({}, 404);
  });

type Props = React.ComponentProps<typeof BatchGroupList>;
const setup = (overrides: Partial<Props> = {}) => {
  const props = {
    groups: groupBatchesByCourse(BATCHES),
    fetcher: makeFetcher(),
    refreshToken: BATCHES as unknown,
    totalBatchesByCourse: new Map([[7, 3], [9, 1]]),
    onOpenBatch: vi.fn(),
    renderBatchActions: (b: BatchRow) => (
      <div>
        <button type="button">Manage Students #{b.id}</button>
        <button type="button">Schedule Class #{b.id}</button>
        <button type="button">Delete #{b.id}</button>
      </div>
    ),
    renderClassStatus: (c: ClassRow) => <span>status:{c.status}</span>,
    renderClassActions: (c: ClassRow) => <div><button type="button">Attendance #{c.id}</button></div>,
    ...overrides,
  };
  const utils = render(<BatchGroupList {...(props as Props)} />);
  return { ...utils, props };
};

const course = (id: number) => screen.getByTestId(`batch-group-${id}`);
const row = (id: number) => screen.getByTestId(`batch-row-${id}`);
const calls = (props: { fetcher: unknown }) => (props.fetcher as ReturnType<typeof vi.fn>).mock.calls.map(([p]) => String(p));

describe("BatchGroupList (course headings + independent batch rows)", () => {
  beforeEach(() => {
    fail = { upcoming: false, classes: false, students: false };
    serveSummary = false;
  });

  it("gets next class and counts in one request when the API has the per-batch summary", async () => {
    serveSummary = true;
    const { props } = setup();
    await waitFor(() => expect(row(21)).toHaveTextContent("Wed, 2 Dec 2099 · 6:00 PM – 7:00 PM"));
    expect(within(row(21)).getByText("Scheduled").nextSibling).toHaveTextContent("2");
    expect(row(33)).toHaveTextContent("Sat, 5 Dec 2099 · 10:00 AM – 11:00 AM");
    expect(row(12)).toHaveTextContent("No upcoming class");
    // Not one request per 100 upcoming classes any more.
    expect(calls(props).filter((p) => p.includes("/live-classes/upcoming/"))).toEqual([]);
    expect(calls(props).filter((p) => p.includes("/upcoming-by-batch/"))).toHaveLength(1);
  });

  it("shows the course as a heading with an explicit batch count, not as a batch", () => {
    setup();
    const g76 = course(7);
    expect(within(g76).getByRole("heading", { name: "G 76 BNJ" })).toBeInTheDocument();
    expect(within(g76).getByText("3 Separate Batches")).toBeInTheDocument();
    expect(within(course(9)).getByText("1 Batch")).toBeInTheDocument();
    // The heading carries no batch id, type, counts or actions.
    const header = within(g76).getByRole("heading", { name: "G 76 BNJ" }).closest("header")!;
    expect(within(header).queryByText(/Batch #/)).not.toBeInTheDocument();
    expect(within(header).queryByRole("button")).not.toBeInTheDocument();
    expect(within(header).queryByText("Group")).not.toBeInTheDocument();
  });

  it("lists every batch as its own row, never inside another batch", () => {
    setup();
    const rows = within(course(7)).getAllByTestId(/^batch-row-/);
    expect(rows.map((r) => r.dataset.testid)).toEqual(["batch-row-12", "batch-row-21", "batch-row-40"]);
    for (const r of screen.getAllByTestId(/^batch-row-/)) {
      expect(r.parentElement!.closest('[data-testid^="batch-row-"]')).toBeNull();
    }
    expect(screen.getAllByTestId(/^batch-row-/)).toHaveLength(4);
  });

  it("each row shows its ID, type, students, instructor, mentor, next class in IST and its own actions", async () => {
    setup();
    const r21 = row(21);
    expect(within(r21).getByRole("button", { name: "Batch #21" })).toBeInTheDocument();
    expect(r21).toHaveTextContent("Group");
    expect(r21).toHaveTextContent("24 / 30 max");
    expect(r21).toHaveTextContent("Teacher A");
    expect(r21).toHaveTextContent("Mentor M");
    await waitFor(() => expect(r21).toHaveTextContent("Wed, 2 Dec 2099 · 6:00 PM – 7:00 PM"));
    expect(within(r21).getByText("Scheduled").nextSibling).toHaveTextContent("2");
    for (const action of ["Manage Students #21", "Schedule Class #21", "Delete #21"]) {
      expect(within(r21).getByRole("button", { name: action })).toBeInTheDocument();
    }
    expect(within(r21).queryByRole("button", { name: /#12|#40/ })).not.toBeInTheDocument();

    const r12 = row(12);
    expect(r12).toHaveTextContent("Teacher C");
    expect(r12).toHaveTextContent("None assigned");
    expect(r12).toHaveTextContent("No upcoming class");
    expect(row(33)).toHaveTextContent("1-on-1");
    expect(row(33)).toHaveTextContent("Sat, 5 Dec 2099 · 10:00 AM – 11:00 AM");
  });

  it("warns about a batch with scheduled classes but no students, on the row and the heading", async () => {
    setup();
    expect(await within(row(40)).findByText(/No students in this batch, so no student can see or join its 1 scheduled class\./)).toBeInTheDocument();
    expect(within(course(7)).getByText("1 batch has scheduled classes but no students")).toBeInTheDocument();
    expect(within(row(21)).queryByText(/No students in this batch/)).not.toBeInTheDocument();
    expect(within(course(9)).queryByText(/no students/)).not.toBeInTheDocument();
  });

  it("clicking a batch shows that batch's own students and classes only", async () => {
    const { props } = setup();
    const toggle21 = within(row(21)).getByRole("button", { name: "Batch #21" });
    expect(toggle21).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle21);
    expect(toggle21).toHaveAttribute("aria-expanded", "true");

    const d21 = within(row(21)).getByTestId("batch-details-21");
    expect(await within(d21).findByText("Anu K")).toBeInTheDocument();
    expect(within(d21).getByText("Bala R")).toBeInTheDocument();
    expect(within(d21).getByText("Students (2)")).toBeInTheDocument();
    expect(within(d21).queryByText("Chitra S")).not.toBeInTheDocument(); // batch #12's student
    expect(await within(d21).findByText("Upcoming (2)")).toBeInTheDocument();
    expect(within(d21).getByTestId("class-row-101")).toHaveTextContent("Wed, 2 Dec 2099");
    expect(within(d21).getByTestId("class-row-101")).toHaveTextContent("6:00 PM – 7:00 PM");
    expect(within(d21).getByTestId("class-row-101")).toHaveTextContent("status:SCHEDULED");
    expect(within(d21).getByRole("button", { name: "Attendance #101" })).toBeInTheDocument();
    expect(within(d21).queryByTestId("class-row-103")).not.toBeInTheDocument(); // batch #40's class
    // Only batch #21 was asked for, and no other row opened.
    expect(calls(props).filter((p) => p.includes("?batch=") || p.includes("/students/")).sort()).toEqual([
      "/api/courses/live-batches/21/students/?page_size=100&page=1",
      "/api/courses/live-classes/?batch=21&page_size=100&page=1",
    ]);
    expect(screen.queryByTestId("batch-details-40")).not.toBeInTheDocument();

    // Another batch opens its own details, separately.
    fireEvent.click(within(row(40)).getByRole("button", { name: "Batch #40" }));
    const d40 = within(row(40)).getByTestId("batch-details-40");
    expect(await within(d40).findByText("No students in this batch yet.")).toBeInTheDocument();
    expect(await within(d40).findByTestId("class-row-103")).toBeInTheDocument();
    expect(within(d40).queryByTestId("class-row-101")).not.toBeInTheDocument();
    expect(within(d21).queryByTestId("class-row-103")).not.toBeInTheDocument();

    fireEvent.click(toggle21);
    expect(screen.queryByTestId("batch-details-21")).not.toBeInTheDocument();
    expect(screen.getByTestId("batch-details-40")).toBeInTheDocument();
  });

  it("past classes show 10 first, then all; and the batch window opens for that batch", async () => {
    const { props } = setup();
    fireEvent.click(within(row(21)).getByRole("button", { name: "Batch #21" }));
    const d21 = within(row(21)).getByTestId("batch-details-21");
    expect(await within(d21).findByText("Past & cancelled (12)")).toBeInTheDocument();
    expect(within(d21).getAllByTestId(/class-row-2\d\d/)).toHaveLength(10);
    fireEvent.click(within(d21).getByRole("button", { name: "Show all 12 past classes" }));
    expect(within(d21).getAllByTestId(/class-row-2\d\d/)).toHaveLength(12);
    expect(within(d21).getByTestId("class-row-200")).toHaveTextContent("status:CANCELLED");

    fireEvent.click(within(d21).getByRole("button", { name: /Open batch window/ }));
    expect(props.onOpenBatch).toHaveBeenCalledWith(BATCHES[2]);
  });

  it("says when search or filters hide some of a course's batches", () => {
    setup({ groups: groupBatchesByCourse([BATCHES[2], BATCHES[1]]) });
    expect(within(course(7)).getByText("3 Separate Batches")).toBeInTheDocument();
    expect(within(course(7)).getByText("1 shown · 2 hidden by filters")).toBeInTheDocument();
    expect(within(course(9)).queryByText(/hidden by filters/)).not.toBeInTheDocument();
    expect(within(course(7)).getAllByTestId(/^batch-row-/)).toHaveLength(1);
  });

  it("reloads counts and open batch details when the page reloads its batches", async () => {
    const { props, rerender } = setup();
    fireEvent.click(within(row(33)).getByRole("button", { name: "Batch #33" }));
    expect(await within(row(33)).findByText("Devi P")).toBeInTheDocument();
    const before = calls(props).length;

    const reloaded = BATCHES.map((b) => ({ ...b }));
    rerender(<BatchGroupList {...(props as Props)} refreshToken={reloaded} groups={groupBatchesByCourse(reloaded)} />);
    await waitFor(() => {
      const after = calls(props).slice(before);
      expect(after.some((p) => p.includes("/upcoming/"))).toBe(true);
      expect(after.some((p) => p.includes("?batch=33"))).toBe(true);
      expect(after.some((p) => p.includes("/live-batches/33/students/"))).toBe(true);
    });
  });

  it("offers retries when loading fails", async () => {
    fail = { upcoming: true, classes: true, students: true };
    setup();
    expect(await screen.findByText("Couldn't load scheduled class counts.")).toBeInTheDocument();
    fireEvent.click(within(row(33)).getByRole("button", { name: "Batch #33" }));
    expect(await within(row(33)).findByText(/Couldn't load the classes\./)).toBeInTheDocument();
    expect(await within(row(33)).findByText(/Couldn't load the students\./)).toBeInTheDocument();

    fail = { upcoming: false, classes: false, students: false };
    fireEvent.click(screen.getByRole("button", { name: "Retry loading scheduled class counts" }));
    await waitFor(() => expect(row(33)).toHaveTextContent("Sat, 5 Dec 2099"));
    fireEvent.click(within(row(33)).getByRole("button", { name: "Retry loading classes" }));
    expect(await within(row(33)).findByText("Upcoming (1)")).toBeInTheDocument();
    fireEvent.click(within(row(33)).getByRole("button", { name: "Retry loading students" }));
    expect(await within(row(33)).findByText("Devi P")).toBeInTheDocument();
  });
});
