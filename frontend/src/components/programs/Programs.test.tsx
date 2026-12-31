import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import * as api from "@/lib/programsApi";
import HomePrograms from "./HomePrograms";
import ProgramView from "./ProgramView";

const CARD: api.ProgramCard = {
  id: 3,
  slug: "natya-annual-day-2026",
  title: "Natya Annual Day 2026",
  event_date: "2026-12-28",
  place: "Kochi",
  summary: "Our students on stage",
  cover_url: "https://media.example.test/cover.jpg",
  cover_key: "programs/3/a.jpg",
  cover_ratio: 1.5,
  photo_count: 2,
  video_count: 1,
};

const photo = (id: number, caption = ""): api.ProgramMedia => ({
  id, kind: "PHOTO", url: `https://media.example.test/${id}.jpg`, thumb_url: `https://media.example.test/${id}_t.jpg`,
  width: 2048, height: 1365, caption,
});

const PROGRAM: api.Program = {
  ...CARD,
  description: "A full evening of Bharatanatyam and Mohiniyattam.",
  photos: [photo(11, "Opening"), photo(12, "Finale")],
  videos: [{ id: 21, kind: "VIDEO", url: "https://media.example.test/v.mp4", thumb_url: null, width: null, height: null, caption: "Group dance" }],
};

describe("Programs on the website", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("Home shows nothing when there are no programs", async () => {
    const spy = vi.spyOn(api, "fetchPrograms").mockResolvedValue({ results: [] });
    const { container } = render(<HomePrograms />);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledWith(true));
    expect(container.innerHTML).toBe("");
  });

  it("Home shows a card with cover, text and a link to the program", async () => {
    vi.spyOn(api, "fetchPrograms").mockResolvedValue({ results: [CARD] });
    render(<HomePrograms />);
    expect(await screen.findByRole("heading", { name: "Our Programs" })).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /Natya Annual Day 2026/ });
    expect(link).toHaveAttribute("href", "/programs/natya-annual-day-2026");
    expect(within(link).getByText("Our students on stage")).toBeInTheDocument();
    expect(within(link).getByText("2 photos · 1 video")).toBeInTheDocument();
    expect(within(link).getByText("28 Dec 2026 · Kochi")).toBeInTheDocument();
  });

  it("program page: photo grid opens a viewer that moves between photos; videos play", async () => {
    vi.spyOn(api, "fetchProgram").mockResolvedValue(PROGRAM);
    render(<ProgramView slug="natya-annual-day-2026" />);
    expect(await screen.findByRole("heading", { name: "Natya Annual Day 2026" })).toBeInTheDocument();
    expect(screen.getByText("A full evening of Bharatanatyam and Mohiniyattam.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Opening" }));
    const viewer = screen.getByRole("dialog", { name: "Photo" });
    expect(within(viewer).getByText("1 / 2")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(within(viewer).getByText("2 / 2")).toBeInTheDocument();
    expect(within(viewer).getByText("Finale")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Photo" })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Videos 1" }));
    fireEvent.click(screen.getByRole("button", { name: "Play: Group dance" }));
    const player = screen.getByRole("dialog", { name: "Video" });
    expect(player.querySelector("video")).toHaveAttribute("src", "https://media.example.test/v.mp4");
  });

  it("program page says when a program is not available", async () => {
    vi.spyOn(api, "fetchProgram").mockRejectedValue(new api.ProgramNotFound());
    render(<ProgramView slug="gone" />);
    expect(await screen.findByText("This program is not available")).toBeInTheDocument();
  });

  it("program page: section buttons show one section's photos; a video without a picture shows its own frame", async () => {
    vi.spyOn(api, "fetchProgram").mockResolvedValue({
      ...PROGRAM,
      sections: [{ id: 1, name: "Chilanka Pooja" }, { id: 2, name: "On stage" }],
      photos: [
        { ...photo(11, "Bells"), section: 1 },
        { ...photo(12, "Blessing"), section: 1 },
        { ...photo(13, "Varnam"), section: 2 },
        { ...photo(14, "Guests"), section: null },
      ],
    });
    render(<ProgramView slug="natya-annual-day-2026" />);
    expect(await screen.findByRole("button", { name: "All 4" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Other 1" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Chilanka Pooja 2" }));
    expect(screen.getByRole("button", { name: "Bells" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Varnam" })).toBeNull();
    // The viewer moves only through the section's photos.
    fireEvent.click(screen.getByRole("button", { name: "Blessing" }));
    expect(within(screen.getByRole("dialog", { name: "Photo" })).getByText("2 / 2")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });

    fireEvent.click(screen.getByRole("tab", { name: "Videos 1" }));
    const tile = screen.getByRole("button", { name: "Play: Group dance" });
    expect(tile.querySelector("video")).toHaveAttribute("src", "https://media.example.test/v.mp4#t=0.5");
  });

  it("program page without sections shows no section buttons", async () => {
    vi.spyOn(api, "fetchProgram").mockResolvedValue(PROGRAM);
    render(<ProgramView slug="natya-annual-day-2026" />);
    await screen.findByRole("button", { name: "Opening" });
    expect(screen.queryByRole("button", { name: /^All/ })).toBeNull();
  });
});
