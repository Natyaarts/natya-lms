import { describe, it, expect, vi, afterEach } from "vitest";
import {
  SignInRequired,
  compactCount,
  fetchMoments,
  momentVideoProblem,
  setLiked,
  shortAge,
} from "./momentsApi";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("momentsApi", () => {
  afterEach(() => vi.restoreAllMocks());

  it("loads the feed as a visitor when an old sign-in cookie is refused", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(json({ detail: "Token is invalid or expired" }, 401))
      .mockResolvedValueOnce(json({ results: [], next_offset: null }));
    const page = await fetchMoments();
    expect(page.results).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: "include" });
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ credentials: "omit" });
  });

  it("asks visitors to sign in when they like", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ detail: "Authentication credentials were not provided." }, 401));
    await expect(setLiked(3, true)).rejects.toBeInstanceOf(SignInRequired);
  });

  it("likes with POST and unlikes with DELETE", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(json({ liked: false, like_count: 0 }));
    await setLiked(3, false);
    expect(fetchMock.mock.calls[0][0]).toContain("/api/cms/moments/3/like/");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "DELETE" });
  });

  it("checks the video before uploading", () => {
    const file = (name: string, size: number) => new File([new Uint8Array(Math.min(size, 10))], name, { type: "video/mp4" });
    expect(momentVideoProblem(file("dance.mp4", 10))).toBeNull();
    expect(momentVideoProblem(file("dance.gif", 10))).toMatch(/MP4/);
    const big = file("dance.mp4", 10);
    Object.defineProperty(big, "size", { value: 501 * 1024 * 1024 });
    expect(momentVideoProblem(big)).toMatch(/500 MB/);
  });

  it("formats counts and ages", () => {
    expect(compactCount(999)).toBe("999");
    expect(compactCount(1200)).toBe("1.2K");
    expect(compactCount(15000)).toBe("15K");
    const now = Date.parse("2026-12-15T10:00:00Z");
    expect(shortAge("2026-12-15T09:59:30Z", now)).toBe("now");
    expect(shortAge("2026-12-15T09:15:00Z", now)).toBe("45 min");
    expect(shortAge("2026-12-15T07:00:00Z", now)).toBe("3 h");
    expect(shortAge("2026-12-13T10:00:00Z", now)).toBe("2 d");
  });
});
