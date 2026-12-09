import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import BatchManageModal, { clearBatchManageCache, type ManagedBatch } from "./BatchManageModal";

// Synthetic data only.
const BATCH: ManagedBatch = {
  id: 543,
  course: 7,
  course_title: "Adrija Arun Nair",
  batch_type: "ONE_TO_ONE",
  instructor: 5,
  instructor_name: "Teacher A",
  mentor: 8,
  mentor_name: "Mentor M",
  substitute_teachers: [],
};
const COURSES = [
  { id: 7, title: "Adrija Arun Nair", course_type: "LIVE" },
  { id: 9, title: "CMJ Unit 2", course_type: "LIVE" },
  { id: 12, title: "G 273 BNS", course_type: "LIVE" },
  { id: 13, title: "G 273 BNS EXTRA", course_type: "LIVE" },
  { id: 14, title: "G 272 BNS", course_type: "LIVE" },
];
const TEACHERS = [
  { id: 5, username: "ta", first_name: "Teacher", last_name: "A", is_teacher: true },
  { id: 6, username: "tb", first_name: "Teacher", last_name: "B", is_teacher: true },
];
const MENTORS = [
  { id: 8, username: "mm", first_name: "Mentor", last_name: "M", is_mentor: true },
  { id: 10, username: "mn", first_name: "Mentor", last_name: "N", is_mentor: true },
];
const IN_BATCH = [{ id: 1, student: 901, student_name: "Anu K", student_username: "anu", student_phone: "+910000000901" }];
const FOUND = [
  { id: 902, username: "bala", first_name: "Bala", last_name: "R", phone_number: "+910000000902", is_student: true },
  { id: 903, username: "chitra", first_name: "Chitra", last_name: "S", email: "chitra@example.com", is_student: true },
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

let addFails = false;
const makeFetcher = () =>
  vi.fn(async (path: string, init?: RequestInit) => {
    const url = new URL(path, "http://api");
    const method = init?.method || "GET";
    const p = url.pathname;
    if (p === "/api/courses/") return json(COURSES);
    if (p === "/api/users/admin-users/") {
      const role = url.searchParams.get("role");
      if (role === "teachers") return json({ count: 2, next: null, results: TEACHERS });
      if (role === "mentors") return json({ count: 2, next: null, results: MENTORS });
      return json({ count: FOUND.length, next: null, results: FOUND });
    }
    if (p === "/api/courses/live-batches/543/students/" && method === "GET") return json(IN_BATCH);
    if (/^\/api\/courses\/live-batches\/\d+\/students\/$/.test(p) && method === "POST") {
      return addFails ? json({ detail: "This 1-on-1 batch already has a student." }, 400) : json({ id: 99 }, 201);
    }
    if (/^\/api\/courses\/live-batches\/\d+\/students\/\d+\/$/.test(p) && method === "DELETE") return new Response(null, { status: 204 });
    if (p === "/api/courses/live-batches/543/" && method === "PATCH") return json({ id: 543 });
    if (p === "/api/courses/live-batches/" && method === "POST") return json({ id: 777 }, 201);
    return json({ detail: "Not found." }, 404);
  });

const ADMIN = { id: 1, username: "admin", is_superuser: true };

function setup(batch: ManagedBatch | null = BATCH, extra: Record<string, unknown> = {}) {
  const fetcher = makeFetcher();
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const onChanged = vi.fn();
  render(
    <BatchManageModal
      batch={batch}
      fetcher={fetcher}
      isFullAdmin
      currentUser={ADMIN}
      onClose={onClose}
      onSaved={onSaved}
      onChanged={onChanged}
      {...extra}
    />,
  );
  const writes = () =>
    fetcher.mock.calls
      .filter(([, init]) => init?.method && init.method !== "GET")
      .map(([path, init]) => `${init!.method} ${path}${init!.body ? ` ${init!.body}` : ""}`);
  return { fetcher, onSaved, onClose, onChanged, writes };
}

const inBatch = () => screen.getByRole("region", { name: "Students in this batch" });
const save = () => screen.getByRole("button", { name: /Save changes|Create batch/ });

describe("BatchManageModal", () => {
  beforeEach(() => {
    clearBatchManageCache();
    addFails = false;
  });

  it("opens on the Students tab with the batch's students and a short summary", async () => {
    setup();
    expect(screen.getByRole("heading", { name: "Batch #543" })).toBeInTheDocument();
    expect(screen.getByText("Adrija Arun Nair · 1-on-1 · Teacher A")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Students/ })).toHaveAttribute("aria-selected", "true");
    expect(await within(inBatch()).findByText("Anu K")).toBeInTheDocument();
    expect(within(inBatch()).getByText(/\+910000000901/)).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Students (1)" })).toBeInTheDocument();
    expect(screen.getByText("No changes yet")).toBeInTheDocument();
    expect(save()).toBeDisabled();
  });

  it("finds students on the server only after 2 characters, and adds them", async () => {
    const { fetcher } = setup();
    await within(inBatch()).findByText("Anu K");
    const search = screen.getByRole("searchbox", { name: "Search students" });

    fireEvent.change(search, { target: { value: "b" } });
    expect(screen.getByText(/Type at least 2 letters/)).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "ba" } });
    const results = await screen.findByRole("list", { name: "Search results" });
    expect(fetcher.mock.calls.some(([p]) => String(p).includes("role=students&search=ba"))).toBe(true);

    fireEvent.click(within(results).getByRole("button", { name: "Add Bala R" }));
    expect(within(inBatch()).getByText("Bala R")).toBeInTheDocument();
    expect(within(inBatch()).getByText("New")).toBeInTheDocument();
    expect(within(results).getByText("In batch")).toBeInTheDocument();
    expect(screen.getByText("1 to add")).toBeInTheDocument();
    expect(screen.getByText(/1-on-1 batch: it normally has one student/)).toBeInTheDocument();
  });

  it("marks a removed student until saved, with Undo; saving sends only the student changes", async () => {
    const { onSaved, writes } = setup();
    fireEvent.click(await within(inBatch()).findByRole("button", { name: "Remove Anu K" }));
    expect(within(inBatch()).getByText("Will be removed")).toBeInTheDocument();
    expect(screen.getByText("1 to remove")).toBeInTheDocument();

    fireEvent.click(within(inBatch()).getByRole("button", { name: "Keep Anu K" }));
    expect(screen.getByText("No changes yet")).toBeInTheDocument();

    fireEvent.click(within(inBatch()).getByRole("button", { name: "Remove Anu K" }));
    fireEvent.click(save());
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("Batch saved."));
    expect(writes()).toEqual(["DELETE /api/courses/live-batches/543/students/901/"]);
  });

  it("changes the mentor on the Teachers & mentor tab", async () => {
    const { onSaved, writes } = setup();
    fireEvent.click(screen.getByRole("tab", { name: "Teachers & mentor" }));
    const mentor = screen.getByLabelText("Mentor");
    await waitFor(() => expect(within(mentor).getByRole("option", { name: "Mentor N" })).toBeInTheDocument());
    fireEvent.change(mentor, { target: { value: "10" } });
    expect(screen.getByText("settings changed")).toBeInTheDocument();
    fireEvent.click(save());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatch(/^PATCH \/api\/courses\/live-batches\/543\/ /);
    expect(JSON.parse(writes()[0].split(" ").slice(2).join(" "))).toMatchObject({ mentor: "10", instructor: "5", course: "7" });
  });

  it("creating: asks for a course first, then creates the batch and adds its students", async () => {
    const { onSaved, writes } = setup(null);
    expect(screen.getByRole("heading", { name: "Create batch" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Batch settings" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose the batch's course.");
    expect(writes()).toEqual([]);

    const course = screen.getByLabelText(/Course/);
    await waitFor(() => expect(within(course).getByRole("option", { name: "CMJ Unit 2 (Live)" })).toBeInTheDocument());
    fireEvent.change(course, { target: { value: "9" } });

    fireEvent.click(screen.getByRole("tab", { name: /Students/ }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search students" }), { target: { value: "chi" } });
    fireEvent.click(await screen.findByRole("button", { name: "Add Chitra S" }));

    fireEvent.click(save());
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith("Batch created."));
    expect(writes()[0]).toMatch(/^POST \/api\/courses\/live-batches\/ /);
    expect(writes()[1]).toBe('POST /api/courses/live-batches/777/students/ {"student_id":903}');
  });

  it("creating: the course search finds numbers however they are typed and narrows the list", async () => {
    setup(null);
    const course = screen.getByLabelText(/Course/) as HTMLSelectElement;
    await waitFor(() => expect(within(course).getByRole("option", { name: "G 273 BNS (Live)" })).toBeInTheDocument());
    const search = screen.getByRole("searchbox", { name: "Search courses" });

    fireEvent.change(search, { target: { value: "273" } });
    expect(screen.getByText("2 courses match. Pick one below.")).toBeInTheDocument();
    const names = within(course).getAllByRole("option").map((o) => o.textContent);
    expect(names).toEqual(["Choose from the matching courses", "G 273 BNS (Live)", "G 273 BNS EXTRA (Live)"]);
    expect(course.value).toBe("");

    // No space, mixed case: still found, and a single match is picked automatically.
    fireEvent.change(search, { target: { value: "g273 bns extra" } });
    expect(screen.getByText("1 course matches. Pick one below.")).toBeInTheDocument();
    expect(course.value).toBe("13");

    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.getByText("No course matches this search.")).toBeInTheDocument();
    // The chosen course stays visible even when the search hides it.
    expect(course.value).toBe("13");
  });

  it("keeps the box open and says which student changes failed", async () => {
    addFails = true;
    const { onSaved, onChanged } = setup();
    await within(inBatch()).findByText("Anu K");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search students" }), { target: { value: "ba" } });
    fireEvent.click(await screen.findByRole("button", { name: "Add Bala R" }));
    fireEvent.click(save());
    expect(await screen.findByRole("alert")).toHaveTextContent("Bala R: This 1-on-1 batch already has a student.");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
  });

  it("closes on Escape or the backdrop only when nothing is unsaved", async () => {
    const { onClose } = setup();
    await within(inBatch()).findByText("Anu K");
    fireEvent.click(within(inBatch()).getByRole("button", { name: "Remove Anu K" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(within(inBatch()).getByRole("button", { name: "Keep Anu K" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});
