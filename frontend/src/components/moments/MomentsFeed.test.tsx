import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import * as AuthContextModule from "@/context/AuthContext";
import * as api from "@/lib/momentsApi";
import MomentsFeed from "./MomentsFeed";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("") }));

const MOMENT: api.Moment = {
  id: 7,
  title: "Adavu practice",
  caption: "Day 3 of the beginners batch",
  video_url: "https://media.example.test/m7.mp4",
  like_count: 4,
  comment_count: 2,
  liked: false,
  comments_enabled: true,
  created_at: "2026-12-15T09:00:00Z",
};

const auth = (signedIn: boolean) =>
  vi.spyOn(AuthContextModule, "useAuth").mockReturnValue({
    user: signedIn ? ({ id: 1, username: "s" } as never) : null,
    loading: false,
    isAuthenticated: signedIn,
    isTeacher: false,
    isAdmin: false,
    refreshUser: vi.fn(),
    logout: vi.fn(),
  } as never);

describe("Natya TV feed", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    class IO {
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", IO);
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    HTMLMediaElement.prototype.pause = vi.fn();
  });

  it("shows the videos to visitors and asks them to sign in to like", async () => {
    auth(false);
    vi.spyOn(api, "fetchMoments").mockResolvedValue({ results: [MOMENT], next_offset: null });
    const like = vi.spyOn(api, "setLiked");
    render(<MomentsFeed />);

    expect(await screen.findByText("Adavu practice")).toBeInTheDocument();
    expect(screen.getByText("Day 3 of the beginners batch")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Like" }));
    const dialog = await screen.findByRole("dialog", { name: "Sign in to like and comment" });
    expect(within(dialog).getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/login?next=%2Fmoments%3Fm%3D7");
    expect(like).not.toHaveBeenCalled();
  });

  it("signed-in people like a video", async () => {
    auth(true);
    vi.spyOn(api, "fetchMoments").mockResolvedValue({ results: [MOMENT], next_offset: null });
    const like = vi.spyOn(api, "setLiked").mockResolvedValue({ liked: true, like_count: 5 });
    render(<MomentsFeed />);

    fireEvent.click(await screen.findByRole("button", { name: "Like" }));
    await waitFor(() => expect(like).toHaveBeenCalledWith(7, true));
    expect(await screen.findByRole("button", { name: "Unlike" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("5")).toBeInTheDocument();
  });

  it("opens the comments and posts one", async () => {
    auth(true);
    vi.spyOn(api, "fetchMoments").mockResolvedValue({ results: [MOMENT], next_offset: null });
    vi.spyOn(api, "fetchComments").mockResolvedValue({
      results: [
        {
          id: 1, text: "Lovely", created_at: "2026-12-15T09:30:00Z", author_name: "Meera K.",
          author_is_team: false, is_mine: false, can_delete: false,
        },
      ],
      next_offset: null,
      comments_enabled: true,
    });
    const post = vi.spyOn(api, "postComment").mockResolvedValue({
      id: 2, text: "Beautiful", created_at: new Date().toISOString(), author_name: "Asha N.",
      author_is_team: false, is_mine: true, can_delete: false,
    });
    render(<MomentsFeed />);

    fireEvent.click(await screen.findByRole("button", { name: "Comments" }));
    const panel = await screen.findByRole("dialog", { name: "Comments" });
    expect(await within(panel).findByText("Lovely")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Delete comment" })).toBeNull();
    fireEvent.change(within(panel).getByLabelText("Add a comment"), { target: { value: "Beautiful" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Post comment" }));
    await waitFor(() => expect(post).toHaveBeenCalledWith(7, "Beautiful"));
    expect(await within(panel).findByText("Beautiful")).toBeInTheDocument();
    expect(within(panel).getByText("Comments (3)")).toBeInTheDocument();
  });

  it("says when comments are turned off", async () => {
    auth(true);
    vi.spyOn(api, "fetchMoments").mockResolvedValue({ results: [{ ...MOMENT, comments_enabled: false }], next_offset: null });
    vi.spyOn(api, "fetchComments").mockResolvedValue({ results: [], next_offset: null, comments_enabled: false });
    render(<MomentsFeed />);

    fireEvent.click(await screen.findByRole("button", { name: "Comments are off" }));
    expect(await screen.findByText("Comments are turned off for this video.")).toBeInTheDocument();
    expect(screen.queryByLabelText("Add a comment")).toBeNull();
  });

  it("asks for one shuffle per visit and marks a video watched after a few seconds", async () => {
    auth(true);
    const feed = vi.spyOn(api, "fetchMoments").mockResolvedValue({ results: [MOMENT], next_offset: null });
    const watched = vi.spyOn(api, "markWatched").mockResolvedValue();
    render(<MomentsFeed />);

    expect(await screen.findByText("Adavu practice")).toBeInTheDocument();
    const seed = feed.mock.calls[0][2];
    expect(typeof seed).toBe("number");
    expect(Math.abs((seed as number) - Date.now() / 1000)).toBeLessThan(60);
    expect(watched).not.toHaveBeenCalled();
    await waitFor(() => expect(watched).toHaveBeenCalledWith(7), { timeout: 4500 });
    expect(watched).toHaveBeenCalledTimes(1);
  });

  it("does not save watching for visitors", async () => {
    auth(false);
    vi.spyOn(api, "fetchMoments").mockResolvedValue({ results: [MOMENT], next_offset: null });
    const watched = vi.spyOn(api, "markWatched").mockResolvedValue();
    render(<MomentsFeed />);
    expect(await screen.findByText("Adavu practice")).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 3500));
    expect(watched).not.toHaveBeenCalled();
  });

  it("shows a friendly message before the first video", async () => {
    auth(false);
    vi.spyOn(api, "fetchMoments").mockResolvedValue({ results: [], next_offset: null });
    render(<MomentsFeed />);
    expect(await screen.findByText("New videos are coming soon")).toBeInTheDocument();
  });
});
