import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import * as AuthContextModule from "@/context/AuthContext";
import RequireSignIn from "./RequireSignIn";

const auth = (over: Partial<ReturnType<typeof AuthContextModule.useAuth>>) =>
  vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
    user: null,
    loading: false,
    isAuthenticated: false,
    isTeacher: false,
    isAdmin: false,
    refreshUser: vi.fn(),
    logout: vi.fn(),
    ...over,
  } as ReturnType<typeof AuthContextModule.useAuth>);

describe("RequireSignIn", () => {
  const replace = vi.fn();
  beforeEach(() => {
    vi.restoreAllMocks();
    replace.mockReset();
    vi.stubGlobal("location", { ...window.location, pathname: "/live-classes", search: "?tab=history", replace });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends a visitor to sign in and back to this page; the page itself is not shown", () => {
    auth({});
    render(<RequireSignIn><p>Secret page</p></RequireSignIn>);
    expect(screen.queryByText("Secret page")).toBeNull();
    expect(replace).toHaveBeenCalledWith("/login?next=%2Flive-classes%3Ftab%3Dhistory");
  });

  it("waits while the sign-in check runs", () => {
    auth({ loading: true });
    render(<RequireSignIn><p>Secret page</p></RequireSignIn>);
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(screen.queryByText("Secret page")).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it("shows the page to a signed-in person", () => {
    auth({ isAuthenticated: true, user: { id: 1, username: "s" } as never });
    render(<RequireSignIn><p>Secret page</p></RequireSignIn>);
    expect(screen.getByText("Secret page")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });
});
