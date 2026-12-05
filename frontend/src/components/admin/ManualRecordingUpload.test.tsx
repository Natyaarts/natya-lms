import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import ManualRecordingUpload from "./ManualRecordingUpload";
import { localDate } from "@/lib/manualRecordings";

/** XMLHttpRequest stand-in: the S3 PUT succeeds on the next tick. */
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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Synthetic data only.
const BATCHES = [
  { id: 894, course: 1, course_title: "G 182 CMS", instructor_name: "Asha Menon", batch_type: "GROUP", student_count: 5 },
  { id: 606, course: 2, course_title: "DIPLOMA BN 44", instructor_name: "Ravi Kumar", batch_type: "GROUP", student_count: 12 },
];

function api(dayClasses: unknown[]) {
  const calls: { path: string; body?: unknown }[] = [];
  const fetcher = vi.fn(async (path: string, init?: RequestInit) => {
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (path.startsWith("/api/courses/live-batches/")) return json({ count: 2, next: null, results: BATCHES });
    if (path.startsWith("/api/courses/live-classes/recording-upload/classes/")) return json(dayClasses);
    if (path.endsWith("/recording-upload/start/")) return json({ upload_url: "https://s3.example/put", upload_token: "tok", content_type: "video/mp4" });
    if (path.endsWith("/recording-upload/finish/")) return json({ id: 900, title: "Saved" }, 201);
    return json({}, 404);
  });
  return { fetcher, calls };
}

const video = () => new File(["video-bytes"], "class.mp4", { type: "video/mp4" });

afterEach(() => {
  vi.unstubAllGlobals();
  FakeXhr.all = [];
});

describe("Upload class recording", () => {
  it("batch, date, that day's class, video: attaches the video to the class", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const { fetcher, calls } = api([
      { id: 41, title: "DIPLOMA BN 44", scheduled_start: new Date().toISOString(), duration_minutes: 90, status: "COMPLETED", has_recording: false, is_recording_only: false },
    ]);
    const onUploaded = vi.fn();
    render(<ManualRecordingUpload fetcher={fetcher} onClose={vi.fn()} onUploaded={onUploaded} />);

    fireEvent.change(await screen.findByLabelText("Search batches"), { target: { value: "diploma" } });
    expect(screen.queryByRole("button", { name: /G 182 CMS/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Choose DIPLOMA BN 44 Group Batch #606" }));
    expect(screen.getByLabelText("2. Date of the class")).toHaveValue(localDate());

    const group = await screen.findByRole("radiogroup", { name: "Class for this video" });
    const radios = within(group).getAllByRole("radio");
    expect(radios[0]).toBeChecked(); // the class without a recording
    expect(within(group).getByText(/None of these/)).toBeInTheDocument();
    expect(calls.find((c) => c.path.includes("/classes/"))!.path).toContain("batch=606");

    const upload = screen.getByRole("button", { name: "Upload" });
    expect(upload).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Video file"), { target: { files: [video()] } });
    expect(upload).toBeEnabled();
    await act(async () => {
      fireEvent.click(upload);
    });

    expect(await screen.findByText("Recording uploaded")).toBeInTheDocument();
    expect(calls.find((c) => c.path.endsWith("/start/"))!.body).toEqual({ batch: 606, file_name: "class.mp4", file_size: 11 });
    expect(calls.find((c) => c.path.endsWith("/finish/"))!.body).toMatchObject({ upload_token: "tok", live_class: 41 });
    expect(FakeXhr.all[0].url).toBe("https://s3.example/put");
    expect(onUploaded).toHaveBeenCalledWith(expect.stringContaining("DIPLOMA BN 44 · Group Batch #606"));
  });

  it("with no class that day it adds a recording for the batch and date", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const { fetcher, calls } = api([]);
    render(<ManualRecordingUpload fetcher={fetcher} onClose={vi.fn()} onUploaded={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose G 182 CMS Group Batch #894" }));
    fireEvent.change(screen.getByLabelText("2. Date of the class"), { target: { value: "2026-11-20" } });

    const group = await screen.findByRole("radiogroup", { name: "Class for this video" });
    expect(within(group).getByRole("radio", { name: /No class on this day/ })).toBeChecked();
    fireEvent.change(screen.getByLabelText("Title (optional)"), { target: { value: "Missed Zoom class" } });
    fireEvent.change(screen.getByLabelText("Hour"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("radio", { name: "PM" }));
    fireEvent.change(screen.getByLabelText("Duration (min)"), { target: { value: "75" } });
    fireEvent.change(screen.getByLabelText("Video file"), { target: { files: [video()] } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    });

    await screen.findByText("Recording uploaded");
    const finish = calls.find((c) => c.path.endsWith("/finish/"))!.body as Record<string, unknown>;
    expect(finish).toMatchObject({ title: "Missed Zoom class", duration_minutes: 75, live_class: null });
    const when = new Date(String(finish.scheduled_start));
    expect([when.getFullYear(), when.getMonth(), when.getDate(), when.getHours()]).toEqual([2026, 10, 20, 21]);
  });

  it("from a class row it only asks for the video", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    const { fetcher, calls } = api([]);
    render(
      <ManualRecordingUpload
        fetcher={fetcher}
        target={{ id: 55, title: "week 1", scheduled_start: "2026-12-01T15:30:00Z", batch: 894, batch_name: "Group Batch #894", course_title: "G 182 CMS" }}
        onClose={vi.fn()}
        onUploaded={vi.fn()}
      />,
    );
    expect(screen.getByText("week 1")).toBeInTheDocument();
    expect(screen.queryByLabelText("Search batches")).not.toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Video file"), { target: { files: [video()] } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    });
    await screen.findByText("Recording uploaded");
    expect(calls.find((c) => c.path.endsWith("/start/"))!.body).toEqual({ live_class: 55, file_name: "class.mp4", file_size: 11 });
  });

  it("refuses a non-video file and shows server errors", async () => {
    const fetcher = vi.fn(async (path: string) =>
      path.endsWith("/start/") ? json({ detail: "Only admins and this class's teachers can upload its recording." }, 403) : json({}),
    );
    render(
      <ManualRecordingUpload
        fetcher={fetcher}
        target={{ id: 55, title: "week 1", scheduled_start: "2026-12-01T15:30:00Z" }}
        onClose={vi.fn()}
        onUploaded={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Video file"), { target: { files: [new File(["x"], "notes.pdf")] } });
    expect(screen.getByText(/Choose an MP4, MOV/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Video file"), { target: { files: [video()] } });
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Only admins and this class's teachers"));
    expect(screen.getByRole("button", { name: "Upload" })).toBeEnabled();
  });
});
