import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AdminLayout from "./layout";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/courses" }));
vi.mock("@/components/theme/ThemeToggle", () => ({ default: () => null }));

const realLocation = window.location;
let fetchMock: ReturnType<typeof vi.fn>;

function signedInAs(user: object) {
  fetchMock = vi.fn(async (url: string) => ({
    ok: true,
    json: async () => (String(url).includes("unread-count") ? { total_unread_count: 3 } : user),
  }));
  vi.stubGlobal("fetch", fetchMock);
}

const calls = (part: string) => fetchMock.mock.calls.filter(([url]) => String(url).includes(part));

describe("staff portal menu", () => {
  beforeEach(() => {
    sessionStorage.clear();
    Object.defineProperty(window, "location", { configurable: true, value: { href: "", pathname: "/admin/courses" } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  });

  it("gives a teacher Chat with the unread number", async () => {
    signedInAs({ id: 1, first_name: "Athira", is_teacher: true });
    render(<AdminLayout>page</AdminLayout>);
    const chat = await screen.findByRole("link", { name: /Chat/ });
    expect(chat.getAttribute("href")).toBe("/admin/messages");
    expect(screen.getByRole("link", { name: "Exams" }).getAttribute("href")).toBe("/admin/exams");
    expect(await screen.findByLabelText("3 unread messages")).toBeTruthy();
  });

  it("logs a teacher out to the login page with Exit to App", async () => {
    signedInAs({ id: 1, first_name: "Athira", is_teacher: true });
    render(<AdminLayout>page</AdminLayout>);
    fireEvent.click(await screen.findByRole("button", { name: "Exit to App" }));
    await waitFor(() => expect(window.location.href).toBe("/admin/login"));
    expect(calls("/api/auth/logout/")[0][1]).toMatchObject({ method: "POST", credentials: "include" });
    expect(sessionStorage.getItem("natya_admin_user")).toBeNull();
  });

  it("gives a mentor Chat and leaves their Exit to App as it was", async () => {
    signedInAs({ id: 2, first_name: "Meera", is_mentor: true });
    render(<AdminLayout>page</AdminLayout>);
    expect((await screen.findByRole("link", { name: /Chat/ })).getAttribute("href")).toBe("/admin/messages");
    // Exams are for teachers and admins.
    expect(screen.queryByRole("link", { name: "Exams" })).toBeNull();
    expect(screen.getByRole("link", { name: "Exit to App" }).getAttribute("href")).toBe("/dashboard");
  });

  it("leaves the admin menu and Exit to App as they were", async () => {
    signedInAs({ id: 3, first_name: "Admin", is_staff: true, is_teacher: true });
    render(<AdminLayout>page</AdminLayout>);
    expect((await screen.findByRole("link", { name: "Chat Management" })).getAttribute("href")).toBe("/admin/chat");
    expect(screen.getByRole("link", { name: "Exams" }).getAttribute("href")).toBe("/admin/exams");
    expect(screen.queryByRole("link", { name: "Chat" })).toBeNull();
    expect(screen.getByRole("link", { name: "Exit to App" }).getAttribute("href")).toBe("/dashboard");
    expect(calls("unread-count")).toHaveLength(0);
  });
});
