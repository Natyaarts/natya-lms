import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import StudentLiveClassesPage from "./page";

// The page is for signed-in people (RequireSignIn); these tests are a signed-in student.
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, username: "s", is_student: true }, loading: false, isAuthenticated: true }),
}));

// The page uses motion only inside modals that these tests never open, so each
// motion.* just renders its children (no props, no DOM wrapper needed here).
vi.mock("framer-motion", () => ({
  motion: new Proxy(
    {},
    { get: () => ({ children }: { children?: React.ReactNode }) => <>{children}</> },
  ),
  AnimatePresence: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/live-classes/MonthCalendar", () => ({ default: () => <div data-testid="calendar" /> }));
vi.mock("@/components/admin/HistoricalRecordingsPanel", () => ({ default: () => <div data-testid="earlier-recordings" /> }));

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const page = (results: unknown[]) => ({ count: results.length, next: null, results });

function mockApi(routes: Record<string, unknown>) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(String(input));
      calls.push(url.pathname);
      const key = Object.keys(routes).find((k) => url.pathname === k);
      return json(key ? routes[key] : []);
    }),
  );
  return calls;
}

const USER = { id: 1, username: "s", is_student: true };
const cls = (over: Record<string, unknown>) => ({ duration_minutes: 60, meeting_provider: "OTHER", ...over });
const TODAY = cls({ id: 1, title: "Morning adavu", scheduled_start: new Date().toISOString(), status: "LIVE" });
const UP = cls({ id: 2, title: "Tomorrow jathi", scheduled_start: new Date(Date.now() + 86400000).toISOString(), status: "SCHEDULED" });

describe("student Live Classes tabs", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("has one 'Today & Upcoming' tab (no separate Today) and merges both lists", async () => {
    const calls = mockApi({
      "/api/auth/user/": USER,
      "/api/courses/live-classes/today/": page([TODAY]),
      "/api/courses/live-classes/upcoming/": page([UP]),
    });
    render(<StudentLiveClassesPage />);

    expect(await screen.findByText("Morning adavu")).toBeInTheDocument();
    expect(screen.getByText("Tomorrow jathi")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: "Today & Upcoming" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^today$/i })).not.toBeInTheDocument();

    await waitFor(() => {
      expect(calls).toContain("/api/courses/live-classes/today/");
      expect(calls).toContain("/api/courses/live-classes/upcoming/");
    });
  });

  it("shows a friendly empty message when nothing is today or coming up", async () => {
    mockApi({
      "/api/auth/user/": USER,
      "/api/courses/live-classes/today/": page([]),
      "/api/courses/live-classes/upcoming/": page([]),
    });
    render(<StudentLiveClassesPage />);
    expect(await screen.findByText("No classes today or coming up.")).toBeInTheDocument();
  });

  it("shows Join Now for an open class and Upcoming (no join) before a class opens", async () => {
    mockApi({
      "/api/auth/user/": USER,
      "/api/courses/live-classes/today/": page([{ ...TODAY, meeting_url: "https://example.com/m/1" }]),
      // Not open yet: the server sends no meeting link to students.
      "/api/courses/live-classes/upcoming/": page([{ ...UP, meeting_url: null }]),
    });
    render(<StudentLiveClassesPage />);
    await screen.findByText("Morning adavu");

    const join = screen.getByRole("button", { name: /Join Now/ });
    expect(join).toBeEnabled();
    expect(screen.getByText("LIVE NOW")).toBeInTheDocument();

    expect(screen.getByText("UPCOMING")).toBeInTheDocument();
    expect(screen.getByText("Upcoming")).toBeInTheDocument();
    // Only the open class has a join button.
    expect(screen.getAllByRole("button", { name: /Join/ })).toHaveLength(1);
  });

  it("still loads past classes under History / Past", async () => {
    const calls = mockApi({
      "/api/auth/user/": USER,
      "/api/courses/live-classes/today/": page([]),
      "/api/courses/live-classes/upcoming/": page([]),
      "/api/courses/live-classes/history/": page([cls({ id: 9, title: "Past class", scheduled_start: new Date(Date.now() - 86400000).toISOString(), status: "COMPLETED" })]),
    });
    render(<StudentLiveClassesPage />);
    await screen.findByText("No classes today or coming up.");

    fireEvent.click(screen.getByRole("button", { name: "History / Past" }));
    expect(await screen.findByText("Past class")).toBeInTheDocument();
    await waitFor(() => expect(calls).toContain("/api/courses/live-classes/history/"));
  });
});
