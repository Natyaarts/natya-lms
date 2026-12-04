import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import AdminUsers from "./page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// A superuser with the internal-testing switch on: the "Log in as" control shows.
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, is_superuser: true, impersonation_enabled: true } }),
}));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const STUDENT = { id: 77, username: "+918113900860", first_name: "Asha", last_name: "Menon", is_active: true, is_onboarded: true, student_type: "REGULAR", date_joined: "2026-01-01T00:00:00Z", courses_count: 2 };

describe("Admin users: Log in as student (impersonation)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (init?.method === "POST" && path === "/api/users/impersonate/") return json({ message: "ok", user_id: 77, name: "Asha Menon" });
      return json({ count: 1, next: null, results: [STUDENT] });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    // window.location.href assignment is a no-op we don't assert on here.
    Object.defineProperty(window, "location", { value: { href: "" }, writable: true });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const impersonateCalls = () =>
    fetchMock.mock.calls.filter(([input, init]) => init?.method === "POST" && String(input).includes("/api/users/impersonate/"));

  it("shows a 'Log in as' button for a student and starts impersonation", async () => {
    render(<AdminUsers />);
    const btn = await screen.findByTitle("Log in as this student (internal testing)");

    fireEvent.click(btn);
    await waitFor(() => expect(impersonateCalls()).toHaveLength(1));
    expect(JSON.parse(String(impersonateCalls()[0][1]!.body))).toEqual({ user_id: 77 });
  });

  it("does nothing if the confirm is cancelled", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<AdminUsers />);
    fireEvent.click(await screen.findByTitle("Log in as this student (internal testing)"));
    expect(impersonateCalls()).toHaveLength(0);
  });
});
