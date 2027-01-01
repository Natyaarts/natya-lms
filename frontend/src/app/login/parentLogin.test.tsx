import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import Login from "./page";

// A parent number linked to two students: after the OTP, the page lists both accounts
// and logs in to the one picked, sending the same OTP with its account_id.
describe("Login: choose account for a parent number", () => {
  const calls: { url: string; body: Record<string, unknown> | null }[] = [];

  beforeEach(() => {
    calls.length = 0;
    Object.defineProperty(window, "location", { value: { href: "", search: "" }, writable: true });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body });
      const json = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 401, json: async () => data });
      if (url.endsWith("/api/auth/user/")) return calls.some(c => c.body?.account_id) ? json({ is_onboarded: true }) : json({}, false);
      if (url.endsWith("/send-otp/")) return json({ message: "OTP sent successfully" });
      if (url.endsWith("/verify-otp/")) {
        if (!body?.account_id) return json({ choose_account: true, accounts: [
          { id: 7, name: "Anu K", kind: "student" }, { id: 8, name: "Binu K", kind: "student" }] });
        return json({ message: "Login successful", user_id: body?.account_id, is_onboarded: true });
      }
      return json({});
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the accounts and logs in to the chosen one", async () => {
    render(<Login />);
    fireEvent.change(screen.getByPlaceholderText(/mobile/i), { target: { name: "identifier", value: "9847000111" } });
    fireEvent.click(screen.getByRole("button", { name: /send otp/i }));
    const otpBox = await screen.findByPlaceholderText(/6-digit OTP/i);
    fireEvent.change(otpBox, { target: { name: "otp", value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: /verify and log in/i }));

    await screen.findByTestId("account-choice");
    const first = calls.find(c => c.url.endsWith("/verify-otp/"))!;
    expect(first.body?.can_choose_account).toBe(true);
    expect(first.body?.account_id).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: /Binu K/ }));
    await waitFor(() => expect(window.location.href).toBe("/dashboard"));
    const second = calls.filter(c => c.url.endsWith("/verify-otp/"))[1];
    expect(second.body).toMatchObject({ otp: "123456", account_id: 8 });
  });
});
