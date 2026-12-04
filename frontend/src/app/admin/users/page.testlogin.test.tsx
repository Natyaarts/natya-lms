import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import AdminUsers from "./page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// A superuser with the app-login-code switch on: the "Get app login code"
// control shows. (Impersonation stays off, so that button does not.)
vi.mock("@/context/AuthContext", () => ({
  useAuth: () => ({ user: { id: 1, is_superuser: true, impersonation_enabled: false, test_login_codes_enabled: true } }),
}));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const STUDENT = { id: 77, username: "+918113900860", first_name: "Asha", last_name: "Menon", is_active: true, is_onboarded: true, student_type: "REGULAR", date_joined: "2026-01-01T00:00:00Z", courses_count: 2 };

describe("Admin users: Get app login code (internal testing)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (init?.method === "POST" && path === "/api/users/testing-login-code/") {
        return json({ message: "ok", user_id: 77, name: "Asha Menon", login_id: "+918113900860", code: "481902", expires_in_seconds: 300 });
      }
      return json({ count: 1, next: null, results: [STUDENT] });
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const codeCalls = () =>
    fetchMock.mock.calls.filter(([input, init]) => init?.method === "POST" && String(input).includes("/api/users/testing-login-code/"));

  it("requests a code for the student and shows the number and OTP to enter", async () => {
    render(<AdminUsers />);
    const btn = await screen.findByTitle("Get a one-time app login code for this student (internal testing)");

    fireEvent.click(btn);
    await waitFor(() => expect(codeCalls()).toHaveLength(1));
    expect(JSON.parse(String(codeCalls()[0][1]!.body))).toEqual({ user_id: 77 });

    // The dialog shows the login number and the one-time code.
    expect(await screen.findByText("481902")).toBeInTheDocument();
    expect(screen.getByText("+918113900860")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "App login code" })).toBeInTheDocument();
  });

  it("does not show the impersonation 'Log in as' button when only codes are enabled", async () => {
    render(<AdminUsers />);
    await screen.findByTitle("Get a one-time app login code for this student (internal testing)");
    expect(screen.queryByTitle("Log in as this student (internal testing)")).not.toBeInTheDocument();
  });
});
