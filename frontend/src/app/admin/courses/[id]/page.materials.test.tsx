import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import CourseDetailPage from "./page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "474" }),
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));

// Synthetic data only.
const COURSE = {
  id: 474,
  title: "Grade 2 Live",
  course_type: "LIVE",
  is_published: true,
  price: 0,
  modules: [
    {
      id: 9,
      title: "Adavus",
      order: 1,
      lessons: [],
      materials: [
        { id: 1, module: 9, title: "Adavu notes", file_name: "Adavu notes.pdf", file_size: 2.5 * 1024 * 1024, kind: "pdf", created_at: null },
        { id: 2, module: 9, title: "Pose chart", file_name: "pose.png", file_size: 300 * 1024, kind: "image", created_at: null },
      ],
    },
    { id: 10, title: "Jathis", order: 2, lessons: [], materials: [] },
  ],
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("Course Manager: study materials in each module", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const p = new URL(String(input)).pathname;
        if (p === "/api/auth/user/") return json({ id: 1, username: "admin", is_superuser: true, is_staff: true });
        if (p === "/api/courses/474/") return json(COURSE);
        if (p === "/api/courses/474/students/") return json({ course_id: 474, count: 0, students: [], batches: [] });
        return json([]);
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows each module's files and an Add File button wired to its own picker", async () => {
    render(<CourseDetailPage />);
    const list = await screen.findByTestId("module-materials-9");
    expect(within(list).getByText("Adavu notes")).toBeInTheDocument();
    expect(within(list).getByText("PDF · 2.5 MB")).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "Delete Pose chart" })).toBeInTheDocument();
    expect(screen.getByText(/2 files/)).toBeInTheDocument();

    const addButtons = screen.getAllByRole("button", { name: "Add File" });
    expect(addButtons).toHaveLength(2);
    expect(addButtons[0]).toHaveAttribute("for", "module-material-input-9");
    expect(addButtons[1]).toHaveAttribute("for", "module-material-input-10");
    expect(document.getElementById("module-material-input-10")).toHaveAttribute("type", "file");
    // An empty module shows no materials section, only its picker.
    expect(within(screen.getByTestId("module-materials-10")).queryByText("Study materials")).not.toBeInTheDocument();
    expect(screen.getByText("No videos in this module yet.")).toBeInTheDocument();
  });
});
