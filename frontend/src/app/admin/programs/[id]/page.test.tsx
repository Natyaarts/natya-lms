import { describe, it, expect, vi, beforeEach } from "vitest";
import { Suspense } from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import * as api from "@/lib/programsApi";
import AdminProgramPage from "./page";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const PROGRAM: api.AdminProgram = {
  id: 3, slug: "natya-annual-day-2026", title: "Natya Annual Day 2026", event_date: "2026-12-28", place: "Kochi",
  summary: "", description: "", cover_url: null, cover_key: "", cover_ratio: null, photo_count: 0, video_count: 0,
  photos: [], videos: [], is_published: false, show_on_home: true,
};

describe("Admin program page", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("uploads photos one by one, refuses HEIC, and saves the details", async () => {
    const added: api.ProgramMedia = {
      id: 9, kind: "PHOTO", url: "https://m.test/9.jpg", thumb_url: "https://m.test/9_t.jpg", width: 2048, height: 1365,
      caption: "", file_key: "programs/3/9.jpg",
    };
    // After the uploads the page reloads: the server then has the photo, and it is the cover.
    vi.spyOn(api, "fetchAdminProgram")
      .mockResolvedValueOnce(PROGRAM)
      .mockResolvedValue({ ...PROGRAM, photos: [added], photo_count: 1, cover_url: added.url, cover_key: "programs/3/9.jpg" });
    const upload = vi.spyOn(api, "uploadPhoto").mockResolvedValue(added);
    const save = vi.spyOn(api, "saveProgram").mockResolvedValue({ ...PROGRAM, summary: "On stage" });

    await act(async () => {
      render(
        <Suspense fallback={null}>
          <AdminProgramPage params={Promise.resolve({ id: "3" })} />
        </Suspense>,
      );
    });
    expect(await screen.findByDisplayValue("Natya Annual Day 2026")).toBeInTheDocument();

    const input = document.querySelector('input[type="file"][multiple]') as HTMLInputElement;
    const jpg = new File(["x"], "stage.jpg", { type: "image/jpeg" });
    const heic = new File(["x"], "IMG_2.HEIC", { type: "image/heic" });
    fireEvent.change(input, { target: { files: [jpg, heic] } });

    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls[0][1]).toBe(jpg);
    expect(await screen.findByText("Added")).toBeInTheDocument();
    expect(await screen.findByText(/HEIC photos are not supported/)).toBeInTheDocument();
    expect(await screen.findByText("Photos (1)")).toBeInTheDocument();
    expect(await screen.findByText("Cover")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use as cover" })).toBeNull();

    fireEvent.change(screen.getByLabelText(/Card text/), { target: { value: "On stage" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(3, expect.objectContaining({ summary: "On stage" }), undefined));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("drags a photo onto another one and saves the new order", async () => {
    const photo = (id: number): api.ProgramMedia => ({
      id, kind: "PHOTO", url: `https://m.test/${id}.jpg`, thumb_url: `https://m.test/${id}_t.jpg`, width: 2048, height: 1365,
      caption: "", file_key: `programs/3/${id}.jpg`,
    });
    const video: api.ProgramMedia = { ...photo(40), kind: "VIDEO" };
    vi.spyOn(api, "fetchAdminProgram").mockResolvedValue({
      ...PROGRAM, photos: [photo(1), photo(2), photo(3), photo(4)], videos: [video], photo_count: 4, video_count: 1,
    });
    const reorder = vi.spyOn(api, "reorderMedia").mockResolvedValue({ ok: true });

    await act(async () => {
      render(
        <Suspense fallback={null}>
          <AdminProgramPage params={Promise.resolve({ id: "3" })} />
        </Suspense>,
      );
    });
    await screen.findByText("Photos (4)");
    const transfer = { setData: vi.fn(), effectAllowed: "", dropEffect: "", files: [] };

    // Photo 4 dropped on photo 1: it becomes first, the others move along.
    fireEvent.dragStart(screen.getByTestId("media-4"), { dataTransfer: transfer });
    fireEvent.dragOver(screen.getByTestId("media-1"), { dataTransfer: transfer });
    fireEvent.drop(screen.getByTestId("media-1"), { dataTransfer: transfer });
    await waitFor(() => expect(reorder).toHaveBeenCalledWith(3, [4, 1, 2, 3, 40]));
    const order = () => Array.from(document.querySelectorAll('[data-testid^="media-"]')).map((el) => el.getAttribute("data-testid"));
    expect(order()).toEqual(["media-4", "media-1", "media-2", "media-3", "media-40"]);

    // A photo can't be dropped among the videos.
    fireEvent.dragStart(screen.getByTestId("media-2"), { dataTransfer: transfer });
    fireEvent.drop(screen.getByTestId("media-40"), { dataTransfer: transfer });
    fireEvent.dragEnd(screen.getByTestId("media-2"), { dataTransfer: transfer });
    expect(reorder).toHaveBeenCalledTimes(1);
  });
});
