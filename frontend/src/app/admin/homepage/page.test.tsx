import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import AdminHomepagePage from "./page";
import * as api from "@/lib/homepageApi";

const SETTINGS: api.HomepageSettings = {
  id: 1,
  preview_title: "Adavu Fundamentals",
  preview_subtitle: "By Teacher A",
  preview_button_text: "Enquire now",
  preview_button_link: "",
  preview_video_url: null,
  preview_video_name: null,
};

describe("Admin homepage page", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    URL.createObjectURL = vi.fn(() => "blob:local-preview");
    URL.revokeObjectURL = vi.fn();
  });

  it("uploads a clip with the texts and shows it is saved", async () => {
    vi.spyOn(api, "fetchHomepageSettings").mockResolvedValue(SETTINGS);
    vi.spyOn(api, "checkPreviewVideo").mockResolvedValue({ error: "", seconds: 15 });
    const save = vi.spyOn(api, "saveHomepageSettings").mockImplementation(async (_id, texts, opts) => {
      opts?.onProgress?.(100);
      return { ...SETTINGS, ...texts, preview_video_url: "https://media.example.test/clip.mp4", preview_video_name: "clip.mp4" };
    });
    render(<AdminHomepagePage />);

    expect(await screen.findByLabelText("Title")).toHaveValue("Adavu Fundamentals");
    expect(screen.getByText("No video yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    const clip = new File([new Uint8Array(1000)], "class.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByLabelText("Choose a video"), { target: { files: [clip] } });
    expect(await screen.findByText("Not saved yet")).toBeInTheDocument();
    expect(screen.getByText(/15 seconds/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Enquiry button link"), { target: { value: "https://wa.me/910000000000" } });

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    const [id, texts, opts] = save.mock.calls[0];
    expect(id).toBe(1);
    expect(texts.preview_button_link).toBe("https://wa.me/910000000000");
    expect(opts?.video).toBe(clip);
    expect(await screen.findByText("Saved. The homepage now shows the new video.")).toBeInTheDocument();
    expect(screen.queryByText("Not saved yet")).toBeNull();
  });

  it("refuses a clip that is too long and shows why", async () => {
    vi.spyOn(api, "fetchHomepageSettings").mockResolvedValue(SETTINGS);
    vi.spyOn(api, "checkPreviewVideo").mockResolvedValue({ error: "This video is 95 seconds long. Keep it under 60 seconds.", seconds: 95 });
    render(<AdminHomepagePage />);
    await screen.findByLabelText("Title");
    fireEvent.change(screen.getByLabelText("Choose a video"), { target: { files: [new File(["x"], "long.mp4", { type: "video/mp4" })] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("95 seconds");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("can remove the current clip", async () => {
    vi.spyOn(api, "fetchHomepageSettings").mockResolvedValue({ ...SETTINGS, preview_video_url: "https://media.example.test/clip.mp4" });
    const save = vi.spyOn(api, "saveHomepageSettings").mockResolvedValue(SETTINGS);
    render(<AdminHomepagePage />);
    fireEvent.click(await screen.findByRole("button", { name: /Remove the video from the homepage/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save.mock.calls[0][2]).toMatchObject({ removeVideo: true, video: null }));
    expect(await screen.findByText("Saved. The video is removed from the homepage.")).toBeInTheDocument();
  });

  it("shows a save error from the server", async () => {
    vi.spyOn(api, "fetchHomepageSettings").mockResolvedValue(SETTINGS);
    vi.spyOn(api, "saveHomepageSettings").mockRejectedValue(new Error("Use a full link starting with https://"));
    render(<AdminHomepagePage />);
    fireEvent.change(await screen.findByLabelText("Enquiry button link"), { target: { value: "wa.me/91" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Use a full link");
  });
});

describe("checkPreviewVideo", () => {
  it("rejects non-video and too-large files before upload", async () => {
    expect((await api.checkPreviewVideo(new File(["x"], "notes.pdf", { type: "application/pdf" }))).error).toMatch(/Pick a video file/);
    const big = new File(["x"], "big.mp4", { type: "video/mp4" });
    Object.defineProperty(big, "size", { value: 70 * 1024 * 1024 });
    expect((await api.checkPreviewVideo(big)).error).toMatch(/70 MB/);
  });
});
