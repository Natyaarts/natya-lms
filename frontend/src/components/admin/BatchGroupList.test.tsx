import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within, waitFor } from "@testing-library/react";
import BatchGroupList from "./BatchGroupList";
import { groupBatchesByCourse, type BatchRow, type ClassRow } from "@/lib/batchGroups";

// Synthetic data only.
const BATCHES: BatchRow[] = [
  { id: 40, course: 7, course_title: "G 76 BNJ", instructor_name: "Teacher A", batch_type: "GROUP", student_count: 0, created_at: "2026-11-20T05:00:00Z" },
  { id: 21, course: 7, course_title: "G 76 BNJ", instructor_name: "Teacher A", mentor_name: "Mentor M", batch_type: "GROUP", student_count: 24, max_participants: 30, created_at: "2026-11-01T05:00:00Z" },
  { id: 33, course: 9, course_title: "CMJ Unit 2", instructor_name: "Teacher B", batch_type: "ONE_TO_ONE", student_count: 1, created_at: "2026-11-10T05:00:00Z" },
];

const cls = (id: number, batch: number, start: string, status = "SCHEDULED", instructor = "Teacher A"): ClassRow => ({
  id,
  batch,
  scheduled_start: start,
  duration_minutes: 60,
  status,
  title: `Adavu ${id}`,
  instructor_name: instructor,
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
const BY_BATCH: Record<string, ClassRow[]> = {
  "21": [UPCOMING[0], UPCOMING[1], ...PAST_21],
  "40": [UPCOMING[2]],
  "33": [UPCOMING[3]],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let failUpcoming: boolean;
let failClasses: boolean;
const makeFetcher = () =>
  vi.fn(async (path: string) => {
    const url = new URL(path, "http://api");
    if (url.pathname === "/api/courses/live-classes/upcoming/") {
      return failUpcoming ? json({}, 500) : json({ count: UPCOMING.length, next: null, results: UPCOMING });
    }
    if (url.pathname === "/api/courses/live-classes/") {
      if (failClasses) return json({}, 500);
      const rows = BY_BATCH[url.searchParams.get("batch") || ""] || [];
      return json({ count: rows.length, next: null, results: rows });
    }
    return json({}, 404);
  });

const setup = (overrides: Partial<React.ComponentProps<typeof BatchGroupList>> = {}) => {
  const props = {
    groups: groupBatchesByCourse(BATCHES),
    fetcher: makeFetcher(),
    refreshToken: BATCHES as unknown,
    onOpenBatch: vi.fn(),
    renderBatchActions: (b: BatchRow) => <div><button type="button">Manage Students #{b.id}</button></div>,
    renderClassStatus: (c: ClassRow) => <span>status:{c.status}</span>,
    renderClassActions: (c: ClassRow) => <div><button type="button">Attendance #{c.id}</button></div>,
    ...overrides,
  };
  const utils = render(<BatchGroupList {...(props as React.ComponentProps<typeof BatchGroupList>)} />);
  return { ...utils, props };
};

const group = (courseId: number) => screen.getByTestId(`batch-group-${courseId}`);

describe("BatchGroupList", () => {
  beforeEach(() => {
    failUpcoming = false;
    failClasses = false;
  });

  it("shows each course once with batches, instructor, students, scheduled count and next class in IST", async () => {
    setup();
    expect(screen.getAllByText("G 76 BNJ")).toHaveLength(1);
    const g76 = group(7);
    expect(within(g76).getByText("2 batches")).toBeInTheDocument();
    expect(within(g76).getByText("Teacher A")).toBeInTheDocument();
    expect(within(g76).getByText("Mentor M")).toBeInTheDocument();
    expect(within(g76).getByText("24")).toBeInTheDocument();

    await waitFor(() => expect(within(g76).getByText("3")).toBeInTheDocument()); // scheduled classes
    expect(within(g76).getByText("Wed, 2 Dec 2099")).toBeInTheDocument();
    expect(within(g76).getByText("6:00 PM – 7:00 PM IST")).toBeInTheDocument();

    const cmj = group(9);
    expect(within(cmj).getByText("1 batch")).toBeInTheDocument();
    expect(within(cmj).getByText("1-on-1")).toBeInTheDocument();
    expect(within(cmj).getByText("Sat, 5 Dec 2099")).toBeInTheDocument();
    expect(within(cmj).getByText("10:00 AM – 11:00 AM IST")).toBeInTheDocument();
  });

  it("flags a course whose batch has scheduled classes but no students", async () => {
    setup();
    expect(await within(group(7)).findByText("1 batch has scheduled classes but no students")).toBeInTheDocument();
    expect(within(group(9)).queryByText(/no students/)).not.toBeInTheDocument();
  });

  it("View classes lists the course's batches with their actions, and every class with IST times", async () => {
    const { props } = setup();
    fireEvent.click(within(group(7)).getByRole("button", { name: /View classes/ }));
    const g76 = group(7);

    // Batches: ids, student counts, existing actions, and the empty-batch warning.
    const b21 = within(g76).getByTestId("batch-row-21");
    expect(within(b21).getByRole("button", { name: "Batch #21" })).toBeInTheDocument();
    expect(b21).toHaveTextContent("24 / 30 max");
    expect(within(b21).getByRole("button", { name: "Manage Students #21" })).toBeInTheDocument();
    const b40 = within(g76).getByTestId("batch-row-40");
    expect(await within(b40).findByText(/No students in this batch, so no student can see or join its 1 scheduled class\./)).toBeInTheDocument();
    expect(b40).toHaveTextContent("Scheduled: 1");

    fireEvent.click(within(b21).getByRole("button", { name: "Batch #21" }));
    expect(props.onOpenBatch).toHaveBeenCalledWith(BATCHES[1]);

    // Classes: one request per batch, upcoming soonest first, then past.
    expect(await within(g76).findByText("Upcoming (3)")).toBeInTheDocument();
    const calls = (props.fetcher as ReturnType<typeof vi.fn>).mock.calls.map(([p]) => String(p)).filter((p) => p.includes("?batch="));
    expect(calls.sort()).toEqual([
      "/api/courses/live-classes/?batch=21&page_size=100&page=1",
      "/api/courses/live-classes/?batch=40&page_size=100&page=1",
    ]);
    const first = within(g76).getByTestId("class-row-101");
    expect(first).toHaveTextContent("Wed, 2 Dec 2099");
    expect(first).toHaveTextContent("6:00 PM – 7:00 PM");
    expect(first).toHaveTextContent("Teacher A");
    expect(first).toHaveTextContent("#21");
    expect(first).toHaveTextContent("status:SCHEDULED");
    expect(within(first).getByRole("button", { name: "Attendance #101" })).toBeInTheDocument();
    const upcomingIds = within(g76).getAllByTestId(/class-row-10\d/).map((el) => el.dataset.testid);
    expect(upcomingIds).toEqual(["class-row-101", "class-row-103", "class-row-102"]);

    expect(within(g76).getByText("Past & cancelled (12)")).toBeInTheDocument();
    expect(within(g76).getAllByTestId(/class-row-2\d\d/)).toHaveLength(10);
    fireEvent.click(within(g76).getByRole("button", { name: "Show all 12 past classes" }));
    expect(within(g76).getAllByTestId(/class-row-2\d\d/)).toHaveLength(12);
    expect(within(g76).getByTestId("class-row-200")).toHaveTextContent("status:CANCELLED");

    fireEvent.click(within(g76).getByRole("button", { name: /Hide classes/ }));
    expect(within(group(7)).queryByText("Upcoming (3)")).not.toBeInTheDocument();
  });

  it("reloads counts and open class lists when the page reloads its batches", async () => {
    const { props, rerender } = setup();
    fireEvent.click(within(group(9)).getByRole("button", { name: /View classes/ }));
    expect(await within(group(9)).findByText("Upcoming (1)")).toBeInTheDocument();
    const fetcher = props.fetcher as ReturnType<typeof vi.fn>;
    const before = fetcher.mock.calls.length;

    const reloaded = BATCHES.map((b) => ({ ...b }));
    rerender(<BatchGroupList {...(props as React.ComponentProps<typeof BatchGroupList>)} refreshToken={reloaded} groups={groupBatchesByCourse(reloaded)} />);
    await waitFor(() => {
      const paths = fetcher.mock.calls.slice(before).map(([p]) => String(p));
      expect(paths.some((p) => p.includes("/upcoming/"))).toBe(true);
      expect(paths.some((p) => p.includes("?batch=33"))).toBe(true);
    });
  });

  it("shows retry options when loading fails", async () => {
    failUpcoming = true;
    failClasses = true;
    setup();
    expect(await screen.findByText("Couldn't load scheduled class counts.")).toBeInTheDocument();
    fireEvent.click(within(group(9)).getByRole("button", { name: /View classes/ }));
    expect(await within(group(9)).findByText(/Couldn't load the classes\./)).toBeInTheDocument();

    failUpcoming = false;
    failClasses = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry loading scheduled class counts" }));
    expect(await within(group(9)).findByText("Sat, 5 Dec 2099")).toBeInTheDocument();
    fireEvent.click(within(group(9)).getByRole("button", { name: "Retry loading classes" }));
    expect(await within(group(9)).findByText("Upcoming (1)")).toBeInTheDocument();
  });

  it("labels the course total as batch enrolments, not unique students", () => {
    setup();
    expect(within(group(7)).getByText("Batch enrolments")).toBeInTheDocument();
    expect(
      within(group(7)).getByTitle("Sum of each batch's enrolments: a student in two batches is counted twice"),
    ).toHaveTextContent("24");
  });

  it("says when search or filters hide some of a course's batches", () => {
    setup({ groups: groupBatchesByCourse([BATCHES[1], BATCHES[2]]), totalBatchesByCourse: new Map([[7, 2], [9, 1]]) });
    expect(within(group(7)).getByText("1 of 2 batches shown (filtered)")).toBeInTheDocument();
    expect(within(group(9)).getByText("1 batch")).toBeInTheDocument();
    fireEvent.click(within(group(7)).getByRole("button", { name: /View classes/ }));
    expect(within(group(7)).getByText(/1 more batch of this course is hidden by the current search or filters/)).toBeInTheDocument();
  });

  it("tells apart separate groups of one course: different teachers, or one teacher at different times", async () => {
    const course: BatchRow[] = [
      { id: 50, course: 11, course_title: "BHARATANATYAM UNIT 1", instructor_name: "Teacher C", mentor_name: "Mentor M", batch_type: "GROUP", student_count: 12, created_at: "2026-10-01T05:00:00Z" },
      { id: 51, course: 11, course_title: "BHARATANATYAM UNIT 1", instructor_name: "Teacher D", batch_type: "GROUP", student_count: 9, created_at: "2026-10-15T05:00:00Z" },
      { id: 52, course: 11, course_title: "BHARATANATYAM UNIT 1", instructor_name: "Teacher C", batch_type: "ONE_TO_ONE", student_count: 1, max_participants: 1, created_at: "2026-11-02T05:00:00Z" },
    ];
    const upcoming = [
      cls(301, 50, "2099-12-07T12:30:00Z", "SCHEDULED", "Teacher C"), // Mon 6:00 PM IST
      cls(302, 51, "2099-12-09T13:30:00Z", "SCHEDULED", "Teacher D"), // Wed 7:00 PM IST
      cls(303, 52, "2099-12-08T03:30:00Z", "SCHEDULED", "Teacher C"), // Tue 9:00 AM IST
    ];
    const fetcher = vi.fn(async (path: string) => {
      const url = new URL(path, "http://api");
      const rows = url.pathname.endsWith("/upcoming/")
        ? upcoming
        : upcoming.filter((c) => String(c.batch) === url.searchParams.get("batch"));
      return json({ count: rows.length, next: null, results: rows });
    });
    setup({ groups: groupBatchesByCourse(course), fetcher });
    const g = group(11);
    // Main row: one course, both teachers named, 3 batches, enrolments summed.
    expect(within(g).getByText("Teacher C, Teacher D")).toBeInTheDocument();
    expect(within(g).getByText("3 batches")).toBeInTheDocument();
    expect(within(g).getByText("22")).toBeInTheDocument();

    fireEvent.click(within(g).getByRole("button", { name: /View classes/ }));
    const b50 = within(g).getByTestId("batch-row-50");
    const b51 = within(g).getByTestId("batch-row-51");
    const b52 = within(g).getByTestId("batch-row-52");
    // Each group: its own ID, teacher, enrolment, type and next class time.
    await waitFor(() => expect(b50).toHaveTextContent("Next class: Mon, 7 Dec 2099 · 6:00 PM – 7:00 PM IST"));
    expect(b50).toHaveTextContent("Batch #50");
    expect(b50).toHaveTextContent("Instructor: Teacher C");
    expect(b50).toHaveTextContent("12 students");
    expect(b51).toHaveTextContent("Instructor: Teacher D");
    expect(b51).toHaveTextContent("9 students");
    expect(b51).toHaveTextContent("Next class: Wed, 9 Dec 2099 · 7:00 PM – 8:00 PM IST");
    expect(b52).toHaveTextContent("Instructor: Teacher C");
    expect(b52).toHaveTextContent("1-on-1");
    expect(b52).toHaveTextContent("Next class: Tue, 8 Dec 2099 · 9:00 AM – 10:00 AM IST");
    // Class rows name their batch and teacher.
    expect(await within(g).findByTestId("class-row-302")).toHaveTextContent("#51");
    expect(within(g).getByTestId("class-row-302")).toHaveTextContent("Teacher D");
  });
});
