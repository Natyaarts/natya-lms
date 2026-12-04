import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import * as AuthContextModule from "@/context/AuthContext";
import ImpersonationBanner from "./ImpersonationBanner";

const authValue = (user: Record<string, unknown>) =>
  ({ user, loading: false, isAuthenticated: true, isTeacher: false, isAdmin: false, refreshUser: vi.fn(), logout: vi.fn() }) as unknown as ReturnType<
    typeof AuthContextModule.useAuth
  >;

describe("ImpersonationBanner", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    Object.defineProperty(window, "location", { value: { href: "" }, writable: true });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows nothing for a normal (non-impersonated) session", () => {
    vi.spyOn(AuthContextModule, "useAuth").mockReturnValue(authValue({ id: 5, username: "asha", impersonated: false }));
    const { container } = render(<ImpersonationBanner />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows who you are viewing as, and exits on click", async () => {
    vi.spyOn(AuthContextModule, "useAuth").mockReturnValue(
      authValue({ id: 77, username: "student", first_name: "Asha", last_name: "Menon", impersonated: true, impersonator: { id: 1, name: "Admin" } }),
    );
    render(<ImpersonationBanner />);
    expect(screen.getByRole("status")).toHaveTextContent("Viewing as Asha Menon");

    fireEvent.click(screen.getByRole("button", { name: /Exit to my account/ }));
    await waitFor(() => expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/api/users/impersonate/stop/"), expect.objectContaining({ method: "POST" })));
  });
});
