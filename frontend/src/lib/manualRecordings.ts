// Manual class recordings (backend: courses/services/manual_recordings.py).
// The video goes from the browser straight to S3 through a signed link (our
// server only accepts 100 MB per request), then the server attaches it to a
// class of the batch, or adds a "recording only" class for the batch and date.

export type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "webm"];
export const VIDEO_ACCEPT = ".mp4,.mov,.m4v,.webm,video/mp4,video/quicktime,video/webm";
export const MAX_VIDEO_BYTES = 5 * 1024 ** 3;

export interface DayClass {
  id: number;
  title: string;
  scheduled_start: string;
  duration_minutes: number;
  status: string;
  has_recording: boolean;
  is_recording_only: boolean;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
  return `${Math.max(0.1, bytes / 1024 ** 2).toFixed(1)} MB`;
}

/** Why this file can't be uploaded, or null. Checked again by the server. */
export function videoProblem(file: File): string | null {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (!file.name.includes(".") || !VIDEO_EXTENSIONS.includes(ext)) return "Choose an MP4, MOV, M4V or WebM video.";
  if (file.size === 0) return "This video file is empty.";
  if (file.size > MAX_VIDEO_BYTES) return `This video is ${formatBytes(file.size)}. The limit is 5 GB.`;
  return null;
}

/** "2026-12-05" + "21:30" (24-hour, local time) -> ISO instant; time defaults to 12:00 PM. */
export function localStartIso(date: string, time: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = (time || "12:00").split(":").map(Number);
  return new Date(y, m - 1, d, hh, mm, 0, 0).toISOString();
}

/** The local day of "2026-12-05" as an ISO [start, end) range. */
export function localDayRange(date: string): { start: string; end: string } {
  const [y, m, d] = date.split("-").map(Number);
  return { start: new Date(y, m - 1, d).toISOString(), end: new Date(y, m - 1, d + 1).toISOString() };
}

/** Local "YYYY-MM-DD" of an ISO instant (or of now). */
export function localDate(iso?: string): string {
  const t = iso ? new Date(iso) : new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`;
}

async function detail(res: Response): Promise<string> {
  const data = await res.json().catch(() => null);
  if (data && typeof data.detail === "string") return data.detail;
  if (res.status === 401) return "Please sign in again.";
  if (res.status === 403) return "You can't upload recordings for this batch.";
  return `Something went wrong (HTTP ${res.status}). Please try again.`;
}

export async function classesOnDay(fetcher: Fetcher, batchId: number, date: string): Promise<Result<DayClass[]>> {
  const { start, end } = localDayRange(date);
  const q = new URLSearchParams({ batch: String(batchId), start, end });
  try {
    const res = await fetcher(`/api/courses/live-classes/recording-upload/classes/?${q}`);
    if (!res.ok) return { ok: false, error: await detail(res) };
    return { ok: true, value: (await res.json()) as DayClass[] };
  } catch {
    return { ok: false, error: "No connection. Please check your internet and try again." };
  }
}

export interface UploadTarget {
  batch?: number;
  liveClass?: number;
}

export interface FinishDetails {
  liveClass?: number | null;
  scheduledStart?: string;
  durationMinutes?: number;
  title?: string;
}

/**
 * Upload start -> PUT to S3 (progress 0..1) -> finish. Resolves to the class the
 * recording belongs to. `signal` cancels the transfer.
 */
export async function uploadRecording(
  fetcher: Fetcher,
  file: File,
  target: UploadTarget,
  finish: FinishDetails,
  onProgress: (share: number) => void,
  signal?: AbortSignal,
): Promise<Result<{ id: number; title: string }>> {
  let start: { upload_url: string; upload_token: string; content_type: string };
  try {
    const res = await fetcher("/api/courses/live-classes/recording-upload/start/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(target.liveClass ? { live_class: target.liveClass } : { batch: target.batch }),
        file_name: file.name,
        file_size: file.size,
      }),
    });
    if (!res.ok) return { ok: false, error: await detail(res) };
    start = await res.json();
  } catch {
    return { ok: false, error: "No connection. Please check your internet and try again." };
  }

  const sent = await new Promise<Result<null>>((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", start.upload_url);
    xhr.setRequestHeader("Content-Type", start.content_type);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      resolve(
        xhr.status >= 200 && xhr.status < 300
          ? { ok: true, value: null }
          : { ok: false, error: `Storage refused the video (HTTP ${xhr.status}). Please try again.` },
      );
    xhr.onerror = () => resolve({ ok: false, error: "The upload stopped. Please check your internet and try again." });
    xhr.onabort = () => resolve({ ok: false, error: "Upload cancelled." });
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });
  if (!sent.ok) return sent;

  try {
    const res = await fetcher("/api/courses/live-classes/recording-upload/finish/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        upload_token: start.upload_token,
        live_class: finish.liveClass ?? null,
        scheduled_start: finish.scheduledStart,
        duration_minutes: finish.durationMinutes,
        title: finish.title,
      }),
    });
    if (!res.ok) return { ok: false, error: await detail(res) };
    return { ok: true, value: await res.json() };
  } catch {
    return { ok: false, error: "The video was uploaded but could not be saved. Please check your internet and try again." };
  }
}
