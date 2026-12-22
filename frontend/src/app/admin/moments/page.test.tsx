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
    vi.spyOn(api, "fetchAdminMoments")
      .mockResolvedValueOnce({ results: [], next_offset: null, count: 0 })
      .mockResolvedValue({ results: [{ ...ROW, id: 9, title: "Jathi practice" }], next_offset: null, count: 1 });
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
    expect(await screen.findByText("Jathi practice")).toBeInTheDocument();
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

  it("shows videos page by page", async () => {
    const rows = (from: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...ROW, id: from + i, title: `Video ${from + i}` }));
    const fetch = vi.spyOn(api, "fetchAdminMoments").mockImplementation(async (page = 1) =>
      page === 3
        ? { results: rows(21, 3), next_offset: null, count: 23 }
        : { results: rows((page - 1) * 10 + 1, 10), next_offset: page * 10, count: 23 },
    );
    render(<AdminMomentsPage />);

    expect(await screen.findByText("Video 1")).toBeInTheDocument();
    expect(screen.getByText("1–10 of 23 videos")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Video 11")).toBeInTheDocument();
    expect(screen.queryByText("Video 1")).toBeNull();
    expect(fetch).toHaveBeenLastCalledWith(2);

    fireEvent.click(screen.getByRole("button", { name: "3" }));
    expect(await screen.findByText("Video 23")).toBeInTheDocument();
    expect(screen.getByText("21–23 of 23 videos")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "3" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
  });

  it("goes back a page when the last video on the last page is deleted", async () => {
    let count = 11;
    vi.spyOn(api, "fetchAdminMoments").mockImplementation(async (page = 1) =>
      page === 2
        ? { results: count > 10 ? [{ ...ROW, id: 11, title: "Video 11" }] : [], next_offset: null, count }
        : { results: [{ ...ROW, id: 1, title: "Video 1" }], next_offset: count > 10 ? 10 : null, count },
    );
    vi.spyOn(api, "deleteMoment").mockImplementation(async () => {
      count = 10;
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<AdminMomentsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Next page" }));
    expect(await screen.findByText("Video 11")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    expect(await screen.findByText("Video 1")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Pages" })).toBeNull();
  });
});
