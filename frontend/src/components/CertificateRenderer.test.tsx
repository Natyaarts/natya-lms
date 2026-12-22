import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { CertificateCanvas, fillPlaceholders, fitSize, resolveTheme, shade, THEMES } from "./CertificateRenderer";

const draw = (template = {}, name = "Ananya Ramanathan", course = "Mohiniyattam Basics") =>
  render(
    <CertificateCanvas template={template} learnerName={name} courseTitle={course} issuedAt="2026-12-22T10:00:00Z" verificationId="CERT-ABC123" />,
  );

describe("CertificateCanvas", () => {
  it("draws the default design with the student's details and no invented signatures", () => {
    draw();
    expect(screen.getByTestId("cert-title")).toHaveTextContent("Certificate of Completion");
    expect(screen.getByTestId("cert-name")).toHaveTextContent("Ananya Ramanathan");
    expect(screen.getByTestId("cert-course")).toHaveTextContent("Mohiniyattam Basics");
    expect(screen.getByTestId("cert-date")).toHaveTextContent("Issued on 22 December 2026");
    expect(screen.getByTestId("cert-id")).toHaveTextContent("CERT-ABC123");
    expect(screen.getByTestId("cert-qr")).toBeInTheDocument();
    expect(screen.getByTestId("cert-seal")).toBeInTheDocument();
    expect(screen.queryAllByTestId("cert-signatory")).toHaveLength(0);
    expect(screen.getByTestId("cert-logo")).toHaveAttribute("src", "/img/certificate-emblem.png");
  });

  it("fills placeholders and does not repeat a course the wording already names", () => {
    draw({ description_text: "for completing {course_name} on {issue_date}" });
    expect(screen.getByTestId("cert-description")).toHaveTextContent("for completing Mohiniyattam Basics on 22 December 2026");
    expect(screen.queryByTestId("cert-course")).not.toBeInTheDocument();
  });

  it("shows only the signatures that are filled in", () => {
    draw({ signatory2_name: "A. Teacher", signatory2_title: "Principal" });
    const signatures = screen.getAllByTestId("cert-signatory");
    expect(signatures).toHaveLength(1);
    expect(within(signatures[0]).getByText("Principal")).toBeInTheDocument();
  });

  it("hides what the admin switched off", () => {
    draw({ seal_type: "none", show_qr: false, show_verification_id: false, show_issue_date: false });
    for (const id of ["cert-seal", "cert-qr", "cert-id", "cert-date"]) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
  });

  it("uses an uploaded seal and logo", () => {
    draw({ seal_type: "custom_seal", seal_url: "data:image/png;base64,AAA", logo_url: "data:image/png;base64,BBB" });
    expect(screen.getByTestId("cert-seal")).toHaveAttribute("src", "data:image/png;base64,AAA");
    expect(screen.getByTestId("cert-logo")).toHaveAttribute("src", "data:image/png;base64,BBB");
  });
});

describe("certificate helpers", () => {
  it("replaces every placeholder", () => {
    expect(
      fillPlaceholders("{student_name} / {course_name} / {issue_date} / {certificate_id}", { student: "S", course: "C", date: "D", id: "I" }),
    ).toBe("S / C / D / I");
  });

  it("shrinks long text and never below the minimum", () => {
    expect(fitSize("Short", 70, 20, 40)).toBe(70);
    expect(fitSize("x".repeat(40), 70, 20, 40)).toBe(40);
    expect(fitSize("x".repeat(25), 70, 20, 40)).toBe(56);
  });

  it("applies a custom accent colour only when it is valid", () => {
    expect(resolveTheme({ theme: "royal_maroon", custom_gold_color: "#123456" }).accent).toBe("#123456");
    expect(resolveTheme({ theme: "royal_maroon", custom_gold_color: "gold" }).accent).toBe(THEMES.royal_maroon.accent);
    expect(resolveTheme({ theme: "unknown" })).toEqual(THEMES.temple_gold);
    expect(shade("#808080", -0.5)).toBe("#404040");
  });
});
