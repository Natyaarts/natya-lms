import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import AppBannersPage from "./page";
import * as api from "@/lib/appBannersApi";

const ROW: api.AppBanner = {
  id: 4, title: "Happy Onam", message: "", image_url: "https://media.example.test/onam.jpg", image_ratio: 2, button_text: "",
  link_type: "NONE", course: null, course_title: null, link_url: "", starts_at: null, ends_at: null, is_active: true,
  show_on_iphone: false, status: "LIVE",
};
const load = (results: api.AppBanner[]) =>
  vi.spyOn(api, "fetchBanners").mockResolvedValue({ results, courses: [{ id: 7, title: "Basics of Mohiniyattam" }] });

describe("Admin App Banners page", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    URL.createObjectURL = vi.fn(() => "blob:picture");
    URL.revokeObjectURL = vi.fn();
  });

  it("adds an offer with a picture and a course button", async () => {
    load([]);
    const save = vi.spyOn(api, "saveBanner").mockResolvedValue({ ...ROW, id: 9, title: "New Year offer" });
    render(<AppBannersPage />);
    expect(await screen.findByText("No banners yet")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add banner" }));

    fireEvent.click(screen.getByRole("button", { name: "Save banner" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Add a picture or a title.");
    expect(save).not.toHaveBeenCalled();

    const file = new File(["x"], "offer.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Choose a picture"), { target: { files: [file] } });
    expect(screen.getByAltText("Banner")).toHaveAttribute("src", "blob:picture");
    fireEvent.click(screen.getByLabelText("Open a course"));
    fireEvent.change(screen.getByLabelText("Course"), { target: { value: "7" } });
    expect(screen.getByText("View course")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save banner" }));

    await waitFor(() => expect(save).toHaveBeenCalled());
    const [id, form, image] = save.mock.calls[0];
    expect(id).toBeNull();
    expect(form).toMatchObject({ link_type: "COURSE", course: "7", is_active: true, show_on_iphone: false });
    expect(image).toBe(file);
    expect(await screen.findByText("New Year offer")).toBeInTheDocument();
  });

  it("keeps the saved picture when only the text changes", async () => {
    load([ROW]);
    const save = vi.spyOn(api, "saveBanner").mockResolvedValue({ ...ROW, title: "Onam wishes" });
    render(<AppBannersPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: "Onam wishes" } });
    fireEvent.click(screen.getByRole("button", { name: "Save banner" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(4, expect.objectContaining({ title: "Onam wishes" }), undefined));
  });

  it("turns a banner off and shows its state", async () => {
    load([ROW]);
    const off = vi.spyOn(api, "setBannerOn").mockResolvedValue({ ...ROW, is_active: false, status: "OFF" });
    render(<AppBannersPage />);
    expect(await screen.findByText("Showing now")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Turn off" }));
    expect(await screen.findByText("Off")).toBeInTheDocument();
    expect(off).toHaveBeenCalledWith(4, false);
  });

  it("refuses other files and sends times as UTC", async () => {
    expect(api.imageProblem(new File(["x"], "a.pdf", { type: "application/pdf" }))).toMatch(/JPG, PNG or WebP/);
    const sent = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify(ROW), { status: 200 }));
    const local = "2026-12-25T09:00";
    await api.saveBanner(4, { title: "a", message: "", button_text: "", link_type: "NONE", course: "", link_url: "", starts_at: local, ends_at: "", is_active: true, show_on_iphone: false }, null);
    const body = sent.mock.calls[0][1]!.body as FormData;
    expect(body.get("starts_at")).toBe(new Date(local).toISOString());
    expect(body.get("ends_at")).toBe("");
    expect(body.get("remove_image")).toBe("true");
    expect(api.toLocalInput(new Date(local).toISOString())).toBe(local);
  });
});
