import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import CourseDetailPage from "./page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "474" }),
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));

// Synthetic data only.
const COURSE = { id: 474, title: "Grade 2 Live", course_type: "LIVE", modules: [], is_published: true, price: 0 };
const STUDENTS = [
  {
    id: 37, name: "Dhyana D", username: "dhyana", email: "d@example.com", phone_number: "+910000000037",
    assignment_sources: ["COURSE_ENROLLMENT", "LIVE_BATCH"], batch_ids: [9],
    access_paused: false, paused_at: null, paused_by_name: "", pause_reason: "",
  },
  {
    id: 38, name: "Kavya K", username: "kavya", email: "", phone_number: "",
    assignment_sources: ["LIVE_BATCH"], batch_ids: [9],
    access_paused: true, paused_at: "2026-12-01T05:00:00Z", paused_by_name: "Admin One", pause_reason: "Fees pending",
  },
];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Course page: pause a student's access from Assigned Students", () => {
  let user: Record<string, unknown>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    user = { id: 1, username: "admin", is_superuser: true, is_staff: true };
    fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(String(input));
      const p = url.pathname;
      if (p === "/api/auth/user/") return json(user);
      if (p === "/api/courses/474/") return json(COURSE);
      if (p === "/api/courses/474/students/") {
        const students = user.is_superuser
          ? STUDENTS
          : STUDENTS.map(({ access_paused, paused_at, paused_by_name, pause_reason, ...rest }) => {
              void access_paused; void paused_at; void paused_by_name; void pause_reason;
              return rest;
            });
        return json({ course_id: 474, count: students.length, students, batches: [{ id: 9, batch_type: "GROUP" }] });
      }
      if (p === "/api/users/admin-users/37/course-access/" && init?.method === "POST") {
        return json({ course_id: 474, access_paused: true, paused_at: "2026-12-04T10:00:00Z", paused_by_name: "admin", pause_reason: "Leave" });
      }
      return json([]);
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows each student's access and pauses one with a reason", async () => {
    render(<CourseDetailPage />);
    const dhyana = await screen.findByTestId("assigned-student-37");
    const kavya = screen.getByTestId("assigned-student-38");

    expect(within(dhyana).getByText("Can use this course")).toBeInTheDocument();
    expect(within(dhyana).getByRole("switch")).toHaveAttribute("aria-checked", "true");
    expect(within(kavya).getByText(/Paused by Admin One on 1 Dec 2026 · Fees pending/)).toBeInTheDocument();
    expect(within(kavya).getByRole("switch")).toHaveAttribute("aria-checked", "false");

    fireEvent.click(within(dhyana).getByRole("switch"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Dhyana D · Grade 2 Live")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: "Leave" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Pause access" }));

    await waitFor(() => expect(within(dhyana).getByText(/Paused by admin on 4 Dec 2026 · Leave/)).toBeInTheDocument());
    expect(within(dhyana).getByRole("switch")).toHaveAttribute("aria-checked", "false");
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST")!;
    expect(String(post[0])).toContain("/api/users/admin-users/37/course-access/");
    expect(JSON.parse(String(post[1]!.body))).toEqual({ course_id: 474, paused: true, reason: "Leave" });
  });

  it("teachers see the students but no access switch", async () => {
    user = { id: 2, username: "teacher", is_teacher: true };
    render(<CourseDetailPage />);
    const dhyana = await screen.findByTestId("assigned-student-37");
    expect(within(dhyana).queryByRole("switch")).not.toBeInTheDocument();
    expect(within(dhyana).queryByText("Can use this course")).not.toBeInTheDocument();
  });
});
