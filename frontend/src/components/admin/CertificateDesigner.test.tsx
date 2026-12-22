import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import CertificateDesigner from "./CertificateDesigner";
import * as api from "@/lib/certificateDesignApi";
import { DEFAULT_TEMPLATE } from "@/components/CertificateRenderer";

const COURSES = [
  { id: 7, title: "Basics of Mohiniyattam", has_design: false },
  { id: 8, title: "Diploma BN", has_design: true },
];

describe("Certificate designer", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, "fetchDesignCourses").mockResolvedValue({ has_default_design: false, courses: COURSES });
  });

  it("edits the wording live and saves the default design", async () => {
    vi.spyOn(api, "fetchDesign").mockResolvedValue({ ...DEFAULT_TEMPLATE, course: null });
    const save = vi.spyOn(api, "saveDesign").mockImplementation(async (_id, design) => ({ ...design, course: null }));
    render(<CertificateDesigner />);
    const saveButton = await screen.findByRole("button", { name: /Save design/ });
    await waitFor(() => expect(screen.getByLabelText("Certificate title")).toHaveValue("Certificate of Completion"));
    expect(saveButton).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Certificate title"), { target: { value: "Certificate of Achievement" } });
    expect(screen.getByTestId("cert-title")).toHaveTextContent("Certificate of Achievement");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();

    fireEvent.click(saveButton);
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls[0][0]).toBeNull();
    expect(save.mock.calls[0][1]).toMatchObject({ title: "Certificate of Achievement" });
    expect(await screen.findByRole("status")).toHaveTextContent("Saved. Every certificate now shows this design");
    expect(screen.queryByText("Unsaved changes")).not.toBeInTheDocument();
  });

  it("shows a real error when saving fails", async () => {
    vi.spyOn(api, "fetchDesign").mockResolvedValue({ ...DEFAULT_TEMPLATE, course: null });
    vi.spyOn(api, "saveDesign").mockRejectedValue(new Error("This picture is too large."));
    render(<CertificateDesigner />);
    await waitFor(() => expect(screen.getByLabelText("Certificate title")).toHaveValue("Certificate of Completion"));
    fireEvent.change(screen.getByLabelText("Certificate title"), { target: { value: "X" } });
    fireEvent.click(screen.getByRole("button", { name: /Save design/ }));
    expect(await screen.findByRole("status")).toHaveTextContent("This picture is too large.");
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("gives a course its own design, and can return it to the default", async () => {
    const fetchDesign = vi.spyOn(api, "fetchDesign").mockImplementation(async (id) =>
      id === 8 ? { ...DEFAULT_TEMPLATE, course: 8, title: "Diploma Certificate" } : { ...DEFAULT_TEMPLATE, course: null },
    );
    const remove = vi.spyOn(api, "removeCourseDesign").mockResolvedValue(undefined);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<CertificateDesigner />);
    await screen.findByRole("option", { name: "Diploma BN (own design)" });

    fireEvent.change(screen.getByLabelText("Design for"), { target: { value: "7" } });
    expect(await screen.findByText(/This course uses the default design/)).toBeInTheDocument();
    expect(fetchDesign).toHaveBeenLastCalledWith(7);
    expect(screen.getByLabelText("Sample course")).toHaveValue("Basics of Mohiniyattam");

    fireEvent.change(screen.getByLabelText("Design for"), { target: { value: "8" } });
    await waitFor(() => expect(screen.getByLabelText("Certificate title")).toHaveValue("Diploma Certificate"));
    fireEvent.click(screen.getByRole("button", { name: "Use the default design instead" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(8));
  });

  it("hides a signature until a name is entered and switches the seal off", async () => {
    vi.spyOn(api, "fetchDesign").mockResolvedValue({ ...DEFAULT_TEMPLATE, course: null });
    render(<CertificateDesigner />);
    await waitFor(() => expect(screen.getByLabelText("Certificate title")).toHaveValue("Certificate of Completion"));
    expect(screen.queryAllByTestId("cert-signatory")).toHaveLength(0);

    fireEvent.click(screen.getByRole("tab", { name: /Signatures/ }));
    fireEvent.change(screen.getAllByLabelText(/^Name/)[0], { target: { value: "A. Teacher" } });
    expect(screen.getAllByTestId("cert-signatory")).toHaveLength(1);

    fireEvent.click(screen.getByRole("tab", { name: /Seal & details/ }));
    fireEvent.click(screen.getByRole("radio", { name: "No seal" }));
    expect(screen.queryByTestId("cert-seal")).not.toBeInTheDocument();
  });

  it("asks before throwing away unsaved changes when switching course", async () => {
    vi.spyOn(api, "fetchDesign").mockResolvedValue({ ...DEFAULT_TEMPLATE, course: null });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<CertificateDesigner />);
    await screen.findByRole("option", { name: "Basics of Mohiniyattam" });
    await waitFor(() => expect(screen.getByLabelText("Certificate title")).toHaveValue("Certificate of Completion"));
    fireEvent.change(screen.getByLabelText("Certificate title"), { target: { value: "Changed" } });
    fireEvent.change(screen.getByLabelText("Design for"), { target: { value: "7" } });
    expect(confirm).toHaveBeenCalled();
    expect(screen.getByLabelText("Certificate title")).toHaveValue("Changed");
  });
});
