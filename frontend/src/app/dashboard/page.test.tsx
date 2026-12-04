import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import * as AuthContextModule from "@/context/AuthContext";
import Dashboard from "./page";

vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

const COURSES = [
  // A live course: no lessons, so the server calls it "complete, 100%".
  { id: 17, title: "Bharatanatyam Grade 1", description: "", course_type: "LIVE", modules: [], completion_percentage: 100, is_completed: true },
  // A recorded course the student really finished.
  {
    id: 8,
    title: "Theory of Rhythm",
    description: "",
    course_type: "RECORDED",
    modules: [{ id: 1, lessons: [{ id: 1 }], assessments: [] }],
    completion_percentage: 100,
    is_completed: true,
  },
  // A recorded course half done.
  {
    id: 9,
    title: "Mudras",
    description: "",
    course_type: "RECORDED",
    modules: [{ id: 2, lessons: [{ id: 2 }, { id: 3 }], assessments: [] }],
    completion_percentage: 50,
    is_completed: false,
  },
];

describe("My Learning course cards", () => {
  beforeEach(() => {
    vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
      user: { id: 50, username: "student", email: "s@example.com", is_student: true, is_onboarded: true },
      loading: false,
      isAuthenticated: true,
      isTeacher: false,
      isAdmin: false,
      refreshUser: vi.fn(),
      logout: vi.fn(),
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const path = new URL(String(input)).pathname;
        if (path === "/api/courses/my_courses/") return json(COURSES);
        return json([]);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const card = async (title: string) => (await screen.findByRole("heading", { name: title })).closest("a") as HTMLAnchorElement;

  it("opens the student's course page", async () => {
    render(<Dashboard />);
    expect(await card("Bharatanatyam Grade 1")).toHaveAttribute("href", "/my-courses/17");
    expect(await card("Theory of Rhythm")).toHaveAttribute("href", "/my-courses/8");
  });

  it("shows 'Live course' on a live course with no lessons, not 'Certificate Ready' or progress", async () => {
    render(<Dashboard />);
    const live = within(await card("Bharatanatyam Grade 1"));
    expect(live.getByText("Live course")).toBeInTheDocument();
    expect(live.queryByText(/Certificate Ready/)).not.toBeInTheDocument();
    expect(live.queryByText(/Completed/)).not.toBeInTheDocument();
  });

  it("still shows progress and 'Certificate Ready' on courses with lessons", async () => {
    render(<Dashboard />);
    expect(within(await card("Theory of Rhythm")).getByText(/Certificate Ready/)).toBeInTheDocument();
    expect(within(await card("Mudras")).getByText("50% Completed")).toBeInTheDocument();
  });
});
