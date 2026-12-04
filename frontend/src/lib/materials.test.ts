import { describe, it, expect, vi, afterEach } from "vitest";
import {
  deleteMaterial,
  downloadMaterial,
  formatFileSize,
  materialFileProblem,
  materialLink,
  materialsOf,
  openMaterial,
  renameMaterial,
  uploadMaterial,
} from "./materials";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fileOf = (name: string, size: number) => {
  const f = new File(["x"], name);
  Object.defineProperty(f, "size", { value: size });
  return f;
};

/** Minimal XMLHttpRequest stand-in: records the request, answers when told to. */
class FakeXhr {
  static last: FakeXhr | null = null;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  withCredentials = false;
  body: FormData | null = null;
  status = 0;
  responseText = "";
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send(body: FormData) {
    this.body = body;
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("study material helpers", () => {
  it("formats sizes", () => {
    expect(formatFileSize(0)).toBe("");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2 KB");
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe("2.5 MB");
    expect(formatFileSize(15 * 1024 * 1024)).toBe("15 MB");
  });

  it("checks type and size before uploading", () => {
    expect(materialFileProblem(fileOf("notes.pdf", 100))).toBeNull();
    expect(materialFileProblem(fileOf("POSE.JPG", 100))).toBeNull();
    expect(materialFileProblem(fileOf("setup.exe", 100))).toMatch(/can't be added/);
    expect(materialFileProblem(fileOf("README", 100))).toMatch(/can't be added/);
    expect(materialFileProblem(fileOf("big.pdf", 51 * 1024 * 1024))).toMatch(/limit is 50 MB/);
    expect(materialFileProblem(fileOf("empty.pdf", 0))).toMatch(/empty/);
  });

  it("reads a module's materials safely", () => {
    expect(materialsOf(null)).toEqual([]);
    expect(materialsOf({})).toEqual([]);
    expect(materialsOf({ materials: [{ id: 1 }] })).toEqual([{ id: 1 }]);
  });

  it("asks the server for a link, as a download when asked", async () => {
    const fetchMock = vi.fn(async () => json({ url: "https://s3.example/a.pdf?sig=1", expires_in: 900 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await materialLink(5, true)).toEqual({ ok: true, value: "https://s3.example/a.pdf?sig=1" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/courses\/materials\/5\/open\/\?download=1$/);
    expect(init.credentials).toBe("include");
  });

  it("passes on the server's reason when a link is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ detail: "Your access to this course is paused, please contact the academy.", code: "course_access_paused" }, 403)));
    expect(await materialLink(5, false)).toEqual({ ok: false, error: "Your access to this course is paused, please contact the academy." });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("offline"))));
    expect(await materialLink(5, false)).toEqual({ ok: false, error: expect.stringMatching(/No connection/) });
  });

  it("renews the sign-in once on 401", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ detail: "expired" }, 401))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({ url: "https://s3.example/a.pdf" }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await materialLink(5, false)).toEqual({ ok: true, value: "https://s3.example/a.pdf" });
    expect(String(fetchMock.mock.calls[1][0])).toMatch(/\/api\/auth\/token\/refresh\/$/);
  });

  it("opens in a tab opened on click, and closes it on failure", async () => {
    const tab = { closed: false, opener: {} as unknown, location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    vi.stubGlobal("fetch", vi.fn(async () => json({ url: "https://s3.example/a.pdf?sig=1" })));
    expect(await openMaterial(5)).toBeNull();
    expect(tab.location.href).toBe("https://s3.example/a.pdf?sig=1");
    expect(tab.opener).toBeNull();

    const tab2 = { closed: false, opener: null, location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab2 as unknown as Window);
    vi.stubGlobal("fetch", vi.fn(async () => json({ detail: "You do not have access to this course's study materials." }, 403)));
    expect(await openMaterial(5)).toMatch(/do not have access/);
    expect(tab2.close).toHaveBeenCalled();
  });

  it("downloads through a temporary link", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ url: "https://s3.example/a.pdf?dl=1" })));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.href).toBe("https://s3.example/a.pdf?dl=1");
    });
    expect(await downloadMaterial(5)).toBeNull();
    expect(click).toHaveBeenCalledTimes(1);
    expect(document.querySelector("a[href='https://s3.example/a.pdf?dl=1']")).toBeNull();
  });

  it("uploads with progress and returns the new material", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const progress: number[] = [];
    const file = new File(["%PDF"], "notes.pdf", { type: "application/pdf" });
    const done = uploadMaterial(12, file, (s) => progress.push(s));
    const xhr = FakeXhr.last!;
    expect(xhr.method).toBe("POST");
    expect(xhr.url).toMatch(/\/api\/courses\/materials\/$/);
    expect(xhr.withCredentials).toBe(true);
    expect(xhr.headers).toHaveProperty("X-CSRFToken");
    expect(xhr.body!.get("module")).toBe("12");
    expect((xhr.body!.get("file") as File).name).toBe("notes.pdf");
    xhr.upload.onprogress!({ lengthComputable: true, loaded: 50, total: 100 });
    xhr.answer(201, { id: 3, module: 12, title: "notes", file_name: "notes.pdf", file_size: 4, kind: "pdf", created_at: null });
    expect(await done).toEqual({ ok: true, value: expect.objectContaining({ id: 3, title: "notes" }) });
    expect(progress).toEqual([0.5]);
  });

  it("shows the server's upload error", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const done = uploadMaterial(12, new File(["x"], "a.pdf"));
    FakeXhr.last!.answer(400, { file: ["File too large (60 MB). Maximum size is 50 MB."] });
    expect(await done).toEqual({ ok: false, error: "File too large (60 MB). Maximum size is 50 MB." });
    const denied = uploadMaterial(12, new File(["x"], "a.pdf"));
    FakeXhr.last!.answer(403, { detail: "Only admins and this course's teachers can change its study materials." });
    expect(await denied).toEqual({ ok: false, error: expect.stringMatching(/Only admins/) });
  });

  it("renames and deletes", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 3, title: "Week 1" }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await renameMaterial(3, "Week 1")).toEqual({ ok: true, value: { id: 3, title: "Week 1" } });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/api\/courses\/materials\/3\/$/);
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({ title: "Week 1" });
    expect(await deleteMaterial(3)).toBeNull();
    expect((fetchMock.mock.calls[1][1] as RequestInit).method).toBe("DELETE");
  });
});
