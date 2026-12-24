import { render, screen } from "@testing-library/react";
import PrivacyPolicyPage, { metadata } from "./page";

// The mobile app's Profile > Privacy Policy opens /privacy, and App Review checks
// that it shows a real policy with a way to contact us and to delete the account.
describe("Privacy policy page", () => {
  it("shows the policy title, date and all sections", () => {
    render(<PrivacyPolicyPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Privacy Policy" })).toBeInTheDocument();
    expect(screen.getByText(/Last updated: 24 December 2026/)).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(11);
  });

  it("gives a working contact email", () => {
    render(<PrivacyPolicyPage />);
    const links = screen.getAllByRole("link", { name: "support@natyaarts.com" });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link).toHaveAttribute("href", "mailto:support@natyaarts.com");
  });

  it("explains account deletion in the app and does not mention payments", () => {
    render(<PrivacyPolicyPage />);
    expect(screen.getByText(/go to Profile → Delete\s+Account/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/razorpay|payment|invoice|price|amount/i);
  });

  it("sets the browser tab title", () => {
    expect(metadata.title).toBe("Privacy Policy | Natya Arts Academy");
  });
});
