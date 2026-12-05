import { describe, it, expect, vi, afterEach } from "vitest";
import { classesOnDay, localDate, localDayRange, localStartIso, uploadRecording, videoProblem } from "./manualRecordings";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fileOf = (name: string, size: number) => {
  const f = new File(["x"], name);
  Object.defineProperty(f, "size", { value: size });
  return f;
};

class FakeXhr {
  static all: FakeXhr[] = [];
  static answer = 200;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: unknown = null;
  status = 0;
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() {
    FakeXhr.all.push(this);
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send(body: unknown) {
    this.body = body;
    queueMicrotask(() => {
      this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
      this.status = FakeXhr.answer;
      this.onload?.();
    });
  }
  abort() {
    this.onabort?.();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeXhr.all = [];
  FakeXhr.answer = 200;
});

describe("manual recording helpers", () => {
  it("checks the video before uploading", () => {
    expect(videoProblem(fileOf("class.mp4", 100))).toBeNull();
    expect(videoProblem(fileOf("Class.MOV", 100))).toBeNull();
    expect(videoProblem(fileOf("notes.pdf", 100))).toMatch(/MP4, MOV/);
    expect(videoProblem(fileOf("empty.mp4", 0))).toMatch(/empty/);
    expect(videoProblem(fileOf("huge.mp4", 6 * 1024 ** 3))).toMatch(/limit is 5 GB/);
  });

  it("builds local times and day ranges", () => {
    const start = new Date(localStartIso("2026-12-03", "21:30"));
    expect([start.getFullYear(), start.getMonth(), start.getDate(), start.getHours(), start.getMinutes()]).toEqual([2026, 11, 3, 21, 30]);
    expect(new Date(localStartIso("2026-12-03", "")).getHours()).toBe(12);
    const { start: s, end: e } = localDayRange("2026-12-03");
    expect(new Date(e).getTime() - new Date(s).getTime()).toBe(24 * 3600 * 1000);
    expect(localDate(new Date(2026, 0, 7, 10).toISOString())).toBe("2026-01-07");
  });

  it("asks for the batch's classes on that day", async () => {
    const fetcher = vi.fn(async () => json([{ id: 4, title: "Week 3" }]));
    const r = await classesOnDay(fetcher, 9, "2026-12-03");
    expect(r).toEqual({ ok: true, value: [{ id: 4, title: "Week 3" }] });
    const url = new URL(String((fetcher.mock.calls[0] as unknown[])[0]), "http://x");
    expect(url.pathname).toBe("/api/courses/live-classes/recording-upload/classes/");
    expect(url.searchParams.get("batch")).toBe("9");
    expect(url.searchParams.get("start")).toBe(localDayRange("2026-12-03").start);
  });

  it("starts, sends the file straight to storage, then finishes", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const fetcher = vi.fn(async (path: string) => {
      if (path.endsWith("/start/")) return json({ upload_url: "https://s3.example/put?sig=1", upload_token: "tok", content_type: "video/mp4" });
      return json({ id: 77, title: "Week 3" }, 201);
    });
    const progress: number[] = [];
    const file = new File(["video"], "class.mp4", { type: "video/mp4" });
    const r = await uploadRecording(fetcher, file, { batch: 9 }, { liveClass: 4 }, (p) => progress.push(p));
    expect(r).toEqual({ ok: true, value: { id: 77, title: "Week 3" } });

    const [startPath, startInit] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(startPath).toBe("/api/courses/live-classes/recording-upload/start/");
    expect(JSON.parse(String(startInit.body))).toEqual({ batch: 9, file_name: "class.mp4", file_size: file.size });
    const xhr = FakeXhr.all[0];
    expect(xhr.method).toBe("PUT");
    expect(xhr.url).toBe("https://s3.example/put?sig=1");
    expect(xhr.headers["Content-Type"]).toBe("video/mp4");
    expect(xhr.body).toBe(file);
    expect(progress).toEqual([0.5]);
    const [finishPath, finishInit] = fetcher.mock.calls[1] as unknown as [string, RequestInit];
    expect(finishPath).toBe("/api/courses/live-classes/recording-upload/finish/");
    expect(JSON.parse(String(finishInit.body))).toMatchObject({ upload_token: "tok", live_class: 4 });
  });

  it("sends a class upload by class, and stops on errors", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const denied = vi.fn(async () => json({ detail: "Only admins and this batch's teachers can upload its recordings." }, 403));
    expect(await uploadRecording(denied, fileOf("a.mp4", 10), { batch: 9 }, {}, () => {})).toEqual({
      ok: false,
      error: "Only admins and this batch's teachers can upload its recordings.",
    });
    expect(FakeXhr.all).toHaveLength(0);

    FakeXhr.answer = 403;
    const fetcher = vi.fn(async () => json({ upload_url: "https://s3.example/put", upload_token: "t", content_type: "video/mp4" }));
    const r = await uploadRecording(fetcher, fileOf("a.mp4", 10), { liveClass: 5 }, {}, () => {});
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/Storage refused/) });
    expect(JSON.parse(String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toMatchObject({ live_class: 5 });
    expect(fetcher).toHaveBeenCalledTimes(1); // no finish after a failed transfer
  });
});
