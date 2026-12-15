import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import AdminMomentsPage from "./page";
import * as api from "@/lib/momentsApi";

const ROW: api.AdminMoment = {
  id: 3,
  title: "Mudras",
  caption: "",
  video_url: "https://media.example.test/m3.mp4",
  like_count: 12,
  comment_count: 4,
  liked: false,
  comments_enabled: true,
  created_at: "2026-12-14T09:00:00Z",
  is_published: true,
  video_size: 20 * 1024 * 1024,
  reported_comment_count: 1,
  created_by: "Asha Nair",
};

describe("Admin Natya Moments page", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    URL.createObjectURL = vi.fn(() => "blob:local-preview");
    URL.revokeObjectURL = vi.fn();
  });

  it("lists videos with counts and hides one", async () => {
    vi.spyOn(api, "fetchAdminMoments").mockResolvedValue({ results: [ROW], next_offset: null });
    const update = vi.spyOn(api, "updateMoment").mockResolvedValue({ ...ROW, is_published: false });
    render(<AdminMomentsPage />);

    expect(await screen.findByText("Mudras")).toBeInTheDocument();
    expect(screen.getByText("12 likes")).toBeInTheDocument();
    expect(screen.getByText("1 reported")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Shown" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith(3, { is_published: false }));
    expect(await screen.findByText("Hidden")).toBeInTheDocument();
  });

  it("uploads a video with its details", async () => {
    vi.spyOn(api, "fetchAdminMoments").mockResolvedValue({ results: [], next_offset: null });
    const upload = vi.spyOn(api, "uploadMoment").mockImplementation(async (_f, details, onProgress) => {
      onProgress(1);
      return { ...ROW, id: 9, title: details.title, reported_comment_count: 0 };
    });
    render(<AdminMomentsPage />);

    expect(await screen.findByText("No videos yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Upload/ })).toBeDisabled();
    const clip = new File([new Uint8Array(1000)], "reel.mp4", { type: "video/mp4" });
    fireEvent.change(screen.getByLabelText("Choose a video"), { target: { files: [clip] } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Jathi practice" } });
    fireEvent.click(screen.getByRole("switch", { name: "Allow comments" }));
    fireEvent.click(screen.getByRole("button", { name: /Upload/ }));

    await waitFor(() => expect(upload).toHaveBeenCalled());
    const [file, details] = upload.mock.calls[0];
    expect(file).toBe(clip);
    expect(details).toEqual({ title: "Jathi practice", caption: "", is_published: true, comments_enabled: false });
    expect(await screen.findByText("Uploaded. It is now on Natya Moments.")).toBeInTheDocument();
    expect(screen.getByText("Jathi practice")).toBeInTheDocument();
  });

  it("refuses files that are not videos", async () => {
    vi.spyOn(api, "fetchAdminMoments").mockResolvedValue({ results: [], next_offset: null });
    render(<AdminMomentsPage />);
    await screen.findByText("No videos yet");
    fireEvent.change(screen.getByLabelText("Choose a video"), {
      target: { files: [new File(["x"], "photo.png", { type: "image/png" })] },
    });
    expect(await screen.findByText("Choose an MP4, MOV, M4V or WebM video.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Upload/ })).toBeDisabled();
  });

  it("deletes a reported comment", async () => {
    vi.spyOn(api, "fetchAdminMoments").mockResolvedValue({ results: [ROW], next_offset: null });
    const list = vi.spyOn(api, "fetchAdminComments").mockResolvedValue({
      results: [
        {
          id: 5, text: "Rude words", created_at: "2026-12-15T08:00:00Z", author_name: "Ravi S.",
          author_full_name: "Ravi Shankar", author_is_team: false, is_mine: false, can_delete: true, report_count: 2,
        },
      ],
      next_offset: null,
    });
    const del = vi.spyOn(api, "deleteComment").mockResolvedValue();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AdminMomentsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Comments" }));
    const dialog = await screen.findByRole("dialog");
    expect(list).toHaveBeenCalledWith(3, true);
    expect(await within(dialog).findByText("Rude words")).toBeInTheDocument();
    expect(within(dialog).getByText("Ravi Shankar")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete comment" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith(3, 5));
    expect(await within(dialog).findByText("No reported comments.")).toBeInTheDocument();
    expect(screen.getByText("3 comments")).toBeInTheDocument();
    expect(screen.queryByText("1 reported")).toBeNull();
  });
});
