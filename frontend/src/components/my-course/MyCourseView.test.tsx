import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react";
import * as AuthContextModule from "@/context/AuthContext";
import MyCourseView from "./MyCourseView";

vi.mock("@/components/player/WebVideoPlayer", () => ({
  default: ({ videoUrl }: { videoUrl: string }) => <video data-testid="secure-player" src={videoUrl} />,
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Route = unknown | ((url: URL) => Response);

/** A fake API: each path answers with its body (or a function of the URL); anything else is 404. */
function mockApi(routes: Record<string, Route>) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(String(input));
      calls.push(url.pathname + url.search);
      const route = routes[url.pathname];
      if (route === undefined) return json({ detail: "Not found." }, 404);
      return typeof route === "function" ? (route as (u: URL) => Response)(url) : json(route);
    }),
  );
  return calls;
}

const page = (results: unknown[], extra: Record<string, unknown> = {}) => ({ count: results.length, next: null, results, ...extra });
const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const LIVE_COURSE = {
  id: 17,
  title: "Bharatanatyam Grade 1",
  description: "Learn the first adavus.",
  course_type: "LIVE",
  thumbnail: null,
  modules: [],
  completion_percentage: 100,
  is_completed: true,
};

function liveCourseApi(over: Record<string, Route> = {}) {
  return mockApi({
    "/api/courses/17/": LIVE_COURSE,
    "/api/courses/my_courses/": [{ id: 17 }],
    "/api/courses/paused/": [],
    "/api/courses/live-batches/": [
      {
        id: 4,
        course: 17,
        batch_type: "GROUP",
        instructor_name: "Asha Menon",
        mentor_name: "Ravi Kumar",
        substitute_teacher_details: [{ id: 9, name: "Meera" }],
      },
      { id: 5, course: 3, instructor_name: "Someone Else", mentor_name: "Not Mine" },
    ],
    "/api/courses/live-classes/today/": page([
      { id: 31, title: "Adavu basics", scheduled_start: soon(-10), status: "LIVE", duration_minutes: 60, instructor_name: "Asha Menon" },
    ]),
    "/api/courses/live-classes/upcoming/": page([
      { id: 32, title: "Jathi practice", scheduled_start: soon(24 * 60), status: "SCHEDULED", duration_minutes: 45 },
    ]),
    "/api/courses/live-classes/history/": page([
      {
        id: 21,
        title: "Class with video",
        scheduled_start: "2026-12-01T12:30:00Z",
        status: "COMPLETED",
        duration_minutes: 60,
        instructor_name: "Asha Menon",
        recording_url: "https://cdn.example/rec21.mp4",
      },
      { id: 22, title: "Class without video", scheduled_start: "2026-12-02T12:30:00Z", status: "COMPLETED", recording_url: null },
    ]),
    "/api/courses/historical-recordings/": page(
      [
        {
          id: 7,
          title: "Old varnam class",
          teacher_name: "Ravi",
          actual_start: "2025-03-01T10:00:00Z",
          duration: "58 min",
          files: [{ id: 70, file_type: "MP4" }],
        },
      ],
      { access: { scope: "mapped", mapping_pending: false } },
    ),
    "/api/courses/historical-recordings/files/70/playback/": { url: "https://s3.example/old.mp4?sig=1", expires_in: 900, has_subtitles: false },
    ...over,
  });
}

const region = (name: string) => screen.findByRole("region", { name });

describe("the student's course page", () => {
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows a live course's teacher, mentor, classes and recordings, and no 'Course Completed'", async () => {
    const calls = liveCourseApi();
    render(<MyCourseView courseId={17} />);

    expect(await screen.findByRole("heading", { name: "Bharatanatyam Grade 1" })).toBeInTheDocument();
    expect(screen.getByText("Live course")).toBeInTheDocument();

    const team = within(await region("Your teacher and mentor"));
    expect(await team.findByText("Asha Menon")).toBeInTheDocument();
    expect(team.getByText("Ravi Kumar")).toBeInTheDocument();
    expect(team.getByText("Meera")).toBeInTheDocument();
    expect(team.queryByText("Someone Else")).not.toBeInTheDocument();
    expect(team.getByRole("link", { name: /Message your teacher or mentor/ })).toHaveAttribute("href", "/chat");

    const classes = within(await region("Upcoming classes"));
    expect(await classes.findByText("Adavu basics")).toBeInTheDocument();
    expect(classes.getByText("LIVE NOW")).toBeInTheDocument();
    expect(classes.getByText("Jathi practice")).toBeInTheDocument();
    expect(classes.getByRole("link", { name: /join it in Live Classes/ })).toHaveAttribute("href", "/live-classes");

    const recordings = within(await region("Recordings"));
    const buttons = await recordings.findAllByRole("button", { name: /class/i });
    expect(buttons.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Class with video"),
      expect.stringContaining("Old varnam class"),
    ]);
    expect(recordings.queryByText("Class without video")).not.toBeInTheDocument();
    expect(recordings.getByText("Earlier platform")).toBeInTheDocument();

    expect(screen.queryByText(/Course Completed/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Certificate/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Lessons" })).not.toBeInTheDocument();

    // Every list is asked for this course only.
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^\/api\/courses\/live-classes\/today\/\?course=17&/),
        expect.stringMatching(/^\/api\/courses\/live-classes\/upcoming\/\?course=17&/),
        expect.stringMatching(/^\/api\/courses\/live-classes\/history\/\?course=17&/),
        expect.stringMatching(/^\/api\/courses\/historical-recordings\/\?course=17&has_video=1&/),
      ]),
    );
  });

  it("plays a class recording from its link, and closes with Escape", async () => {
    liveCourseApi();
    render(<MyCourseView courseId={17} />);
    fireEvent.click(await screen.findByRole("button", { name: /Class with video/ }));

    const dialog = await screen.findByRole("dialog", { name: "Class with video" });
    expect(dialog.querySelector("video")).toHaveAttribute("src", "https://cdn.example/rec21.mp4");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("plays an earlier-platform recording through the playback check", async () => {
    const calls = liveCourseApi();
    render(<MyCourseView courseId={17} />);
    fireEvent.click(await screen.findByRole("button", { name: /Old varnam class/ }));

    const dialog = await screen.findByRole("dialog", { name: "Old varnam class" });
    expect(await within(dialog).findByTestId("secure-player")).toHaveAttribute("src", "https://s3.example/old.mp4?sig=1");
    expect(calls).toContain("/api/courses/historical-recordings/files/70/playback/");
  });

  it("says so when an earlier recording is not available to the student", async () => {
    liveCourseApi({ "/api/courses/historical-recordings/files/70/playback/": () => json({ detail: "Not found." }, 404) });
    render(<MyCourseView courseId={17} />);
    fireEvent.click(await screen.findByRole("button", { name: /Old varnam class/ }));
    expect(await screen.findByText("This recording is not available to your account.")).toBeInTheDocument();
  });

  it("tells a student who is not in a batch yet", async () => {
    liveCourseApi({ "/api/courses/live-batches/": [] });
    render(<MyCourseView courseId={17} />);
    const team = within(await region("Your teacher and mentor"));
    expect(await team.findByText(/You have not been added to a class batch yet/)).toBeInTheDocument();
  });

  it("shows a recorded course's lessons with an Open lessons link, and hides empty live sections", async () => {
    mockApi({
      "/api/courses/17/": {
        ...LIVE_COURSE,
        course_type: "RECORDED",
        modules: [{ id: 1, title: "Basics", lessons: [{ id: 1 }, { id: 2 }], assessments: [] }],
        completion_percentage: 50,
        is_completed: false,
      },
      "/api/courses/my_courses/": [{ id: 17 }],
      "/api/courses/live-batches/": [],
      "/api/courses/live-classes/today/": page([]),
      "/api/courses/live-classes/upcoming/": page([]),
      "/api/courses/live-classes/history/": page([]),
      "/api/courses/historical-recordings/": page([], { access: { mapping_pending: false } }),
    });
    render(<MyCourseView courseId={17} />);

    const lessons = within(await region("Lessons"));
    expect(lessons.getByText("Basics")).toBeInTheDocument();
    expect(lessons.getByText("2 lessons")).toBeInTheDocument();
    expect(lessons.getByRole("link", { name: /Open lessons/ })).toHaveAttribute("href", "/courses/17/learn");
    expect(screen.getByText("Recorded course")).toBeInTheDocument();

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/historical-recordings/"), expect.anything()));
    expect(screen.queryByRole("region", { name: "Your teacher and mentor" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Upcoming classes" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Recordings" })).not.toBeInTheDocument();
  });

  it("shows no classes or recordings for a course that is not in My Learning", async () => {
    const calls = mockApi({
      "/api/courses/17/": LIVE_COURSE,
      "/api/courses/my_courses/": [{ id: 3 }],
      "/api/courses/paused/": [],
    });
    render(<MyCourseView courseId={17} />);
    expect(await screen.findByText(/This course is not in your learning list right now/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /See the course details/ })).toHaveAttribute("href", "/courses/17");
    expect(calls.some((c) => c.includes("live-classes") || c.includes("live-batches") || c.includes("historical"))).toBe(false);
  });

  it("says when the course does not exist", async () => {
    mockApi({ "/api/courses/my_courses/": [] });
    render(<MyCourseView courseId={17} />);
    expect(await screen.findByRole("heading", { name: "Course not found" })).toBeInTheDocument();
  });

  it("says when the recordings cannot be loaded, and shows what could be when only one list fails", async () => {
    liveCourseApi({
      "/api/courses/live-classes/history/": () => json({}, 500),
      "/api/courses/historical-recordings/": () => json({}, 500),
    });
    const { unmount } = render(<MyCourseView courseId={17} />);
    const recordings = within(await region("Recordings"));
    expect(await recordings.findByText("Could not load the recordings. Please refresh the page.")).toBeInTheDocument();
    unmount();

    liveCourseApi({ "/api/courses/live-classes/history/": () => json({}, 500) });
    render(<MyCourseView courseId={17} />);
    const partial = within(await region("Recordings"));
    expect(await partial.findByText(/Some recordings could not be loaded/)).toBeInTheDocument();
    expect(partial.getByRole("button", { name: /Old varnam class/ })).toBeInTheDocument();
  });

  it("with no recordings, says so, and that earlier ones still to be linked will show too", async () => {
    liveCourseApi({
      "/api/courses/live-classes/history/": page([]),
      "/api/courses/historical-recordings/": page([], { access: { mapping_pending: true } }),
    });
    const { unmount } = render(<MyCourseView courseId={17} />);
    const recordings = within(await region("Recordings"));
    const note = await recordings.findByText(/No recordings yet/);
    expect(note).toHaveTextContent("once they are linked to your batch");
    unmount();

    liveCourseApi({
      "/api/courses/live-classes/history/": page([]),
      "/api/courses/historical-recordings/": page([], { access: { mapping_pending: false } }),
    });
    render(<MyCourseView courseId={17} />);
    const plain = await within(await region("Recordings")).findByText(/No recordings yet/);
    expect(plain).not.toHaveTextContent("linked");
  });

  it("does not talk about linking when there are recordings", async () => {
    liveCourseApi({ "/api/courses/historical-recordings/": page([], { access: { mapping_pending: true } }) });
    render(<MyCourseView courseId={17} />);
    const recordings = within(await region("Recordings"));
    await recordings.findByRole("button", { name: /Class with video/ });
    expect(recordings.queryByText(/linked/)).not.toBeInTheDocument();
  });

  it("reads every page of recordings, shows 8, and the rest on request", async () => {
    const rec = (id: number) => ({
      id,
      title: `Recorded class ${id}`,
      scheduled_start: new Date(Date.UTC(2026, 10, id)).toISOString(),
      status: "COMPLETED",
      recording_url: `https://cdn.example/${id}.mp4`,
    });
    const calls = liveCourseApi({
      "/api/courses/live-classes/history/": (url: URL) =>
        url.searchParams.get("page") === "2"
          ? json(page([rec(9), rec(10)]))
          : json({ count: 10, next: "https://api.example/next", results: [1, 2, 3, 4, 5, 6, 7, 8].map(rec) }),
      "/api/courses/historical-recordings/": page([], { access: { mapping_pending: false } }),
    });
    render(<MyCourseView courseId={17} />);
    const recordings = within(await region("Recordings"));
    await recordings.findByText("Recorded class 10");
    expect(recordings.getAllByRole("button", { name: /Recorded class/ })).toHaveLength(8);
    expect(calls).toContain("/api/courses/live-classes/history/?course=17&page_size=100&page=2");

    fireEvent.click(recordings.getByRole("button", { name: "Show all 10 recordings" }));
    expect(recordings.getAllByRole("button", { name: /Recorded class/ })).toHaveLength(10);
  });
});

describe("study materials on the student's course page", () => {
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("lists the files teachers added, by module, with Open and Download", async () => {
    liveCourseApi({
      "/api/courses/17/": {
        ...LIVE_COURSE,
        modules: [
          {
            id: 9,
            title: "Adavus",
            lessons: [],
            materials: [{ id: 1, module: 9, title: "Adavu notes", file_name: "Adavu notes.pdf", file_size: 2048, kind: "pdf", created_at: null }],
          },
          {
            id: 10,
            title: "Jathis",
            lessons: [],
            materials: [{ id: 2, module: 10, title: "Jathi audio", file_name: "jathi.mp3", file_size: 3 * 1024 * 1024, kind: "audio", created_at: null }],
          },
          { id: 11, title: "Empty", lessons: [], materials: [] },
        ],
      },
    });
    render(<MyCourseView courseId={17} />);
    const card = await region("Study materials");
    expect(within(card).getByText("Adavus")).toBeInTheDocument();
    expect(within(card).getByText("Jathis")).toBeInTheDocument();
    expect(within(card).queryByText("Empty")).not.toBeInTheDocument();
    expect(within(card).getByText("Audio · 3.0 MB")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Open Adavu notes" })).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Download Jathi audio" })).toBeInTheDocument();
  });

  it("has no materials card when there are none", async () => {
    liveCourseApi();
    render(<MyCourseView courseId={17} />);
    await screen.findByText("Adavu basics");
    expect(screen.queryByRole("region", { name: "Study materials" })).not.toBeInTheDocument();
  });
});
