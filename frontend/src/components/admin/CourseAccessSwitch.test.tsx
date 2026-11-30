import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import CourseAccessSwitch, { STUDENT_PAUSED_MESSAGE } from "./CourseAccessSwitch";
import UserDetailPage from "@/app/admin/users/[id]/page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "42" }),
  useRouter: () => ({ push: vi.fn() }),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("CourseAccessSwitch", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}"));
      return json(
        body.paused
          ? { course_id: 7, access_paused: true, paused_at: "2026-11-30T07:00:00Z", paused_by_name: "natyalms", pause_reason: body.reason }
          : { course_id: 7, access_paused: false, paused_at: null, paused_by_name: "", pause_reason: "" },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const setup = (paused = false) => {
    const onChanged = vi.fn();
    render(<CourseAccessSwitch userId={42} courseId={7} courseTitle="G 185 CMS" state={{ access_paused: paused }} onChanged={onChanged} />);
    return onChanged;
  };

  it("shows the current state as a switch", () => {
    setup();
    expect(screen.getByRole("switch", { name: "Course access for G 185 CMS" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("Access on")).toBeInTheDocument();
  });

  it("pausing asks first, explains what the student sees, and sends the reason", async () => {
    const onChanged = setup();
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Pause access?");
    expect(screen.getByRole("dialog")).toHaveTextContent(STUDENT_PAUSED_MESSAGE);
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "  Fees pending " } });
    fireEvent.click(screen.getByRole("button", { name: "Pause access" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe("http://localhost:8000/api/users/admin-users/42/course-access/");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ course_id: 7, paused: true, reason: "Fees pending" });
    expect(onChanged).toHaveBeenCalledWith({
      access_paused: true, paused_at: "2026-11-30T07:00:00Z", paused_by_name: "natyalms", pause_reason: "Fees pending",
    });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("resuming sends paused=false", async () => {
    const onChanged = setup(true);
    expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByRole("switch"));
    expect(screen.getByRole("dialog")).toHaveTextContent("Resume access?");
    fireEvent.click(screen.getByRole("button", { name: "Resume access" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledWith(expect.objectContaining({ access_paused: false })));
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({ course_id: 7, paused: false, reason: "" });
  });

  it("Cancel and Escape change nothing; a server error is shown and the dialog stays", async () => {
    const onChanged = setup();
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(json({ error: "course_id and paused (true/false) are required." }, 400));
    fireEvent.click(screen.getByRole("switch"));
    fireEvent.click(screen.getByRole("button", { name: "Pause access" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("course_id and paused (true/false) are required.");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe("Admin user page: course access switch", () => {
  let courses: Record<string, unknown>[];
  let releaseCourses: () => void;

  beforeEach(() => {
    courses = [
      { course_id: 7, title: "G 185 CMS", role: "Enrolled", assigned_at: "2026-11-30T05:00:00Z", access_paused: false, paused_at: null, paused_by_name: "", pause_reason: "" },
    ];
    const coursesGate = new Promise<void>((r) => (releaseCourses = r));
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (path === "/api/users/admin-users/42/") {
        return json({ id: 42, username: "test_student", first_name: "Test", last_name: "Student", is_student: true, student_type: "REGULAR" });
      }
      if (path === "/api/users/admin-users/42/courses/") {
        await coursesGate;
        return json(courses);
      }
      if (path === "/api/users/admin-users/42/course-access/" && init?.method === "POST") {
        return json({ course_id: 7, access_paused: true, paused_at: "2026-11-30T07:00:00Z", paused_by_name: "natyalms", pause_reason: "Fees pending" });
      }
      if (path === "/api/courses/live-classes/") return json({ results: [] });
      return json([]);
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the profile before the courses arrive, then lets the admin pause a course", async () => {
    render(<UserDetailPage />);
    expect(await screen.findByText("Loading courses…")).toBeInTheDocument(); // profile already shown
    expect(screen.getByRole("heading", { name: /Test Student/ })).toBeInTheDocument();
    releaseCourses();

    const toggle = await screen.findByRole("switch", { name: "Course access for G 185 CMS" });
    fireEvent.click(toggle);
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Fees pending" } });
    fireEvent.click(screen.getByRole("button", { name: "Pause access" }));

    const card = await screen.findByTestId("course-card-7");
    await waitFor(() => expect(card).toHaveTextContent("Access paused"));
    expect(card).toHaveTextContent("by natyalms · Fees pending");
    expect(screen.getByRole("switch", { name: "Course access for G 185 CMS" })).toHaveAttribute("aria-checked", "false");
  });
});
