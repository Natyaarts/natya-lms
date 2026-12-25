// Natya TV (called Natya Moments before): short vertical videos (backend: cms/moments.py).
// Everyone can watch; liking and commenting need sign-in; admins upload
// (browser -> S3 through a signed link) and manage comments.
import { getCsrfToken } from "@/lib/adminChatApi";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export type Moment = {
  id: number;
  title: string;
  caption: string;
  video_url: string | null;
  like_count: number;
  comment_count: number;
  liked: boolean;
  comments_enabled: boolean;
  created_at: string | null;
};

export type AdminMoment = Moment & {
  is_published: boolean;
  video_size: number;
  reported_comment_count: number;
  created_by: string | null;
  view_count?: number;
};

export type MomentComment = {
  id: number;
  text: string;
  created_at: string;
  author_name: string;
  author_is_team: boolean;
  is_mine: boolean;
  can_delete: boolean;
  author_full_name?: string;
  report_count?: number;
};

export type Page<T> = { results: T[]; next_offset: number | null; comments_enabled?: boolean; count?: number };

export const MOMENT_VIDEO_ACCEPT = ".mp4,.mov,.m4v,.webm,video/mp4,video/quicktime,video/webm";
export const MOMENT_VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "webm"];
export const MOMENT_MAX_BYTES = 500 * 1024 * 1024;
export const COMMENT_MAX_LENGTH = 500;

/** Raised when the action needs a signed-in person. */
export class SignInRequired extends Error {
  constructor() {
    super("Please sign in to continue.");
    this.name = "SignInRequired";
  }
}

async function errorText(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  if (body && typeof body.detail === "string") return body.detail;
  if (res.status === 429) return "Too many tries in a short time. Please wait a minute.";
  return `${fallback} (HTTP ${res.status})`;
}

/**
 * GET for pages everyone can open. A stale sign-in cookie makes the server
 * answer 401 even here, so try once more without cookies (as a visitor).
 */
async function publicGet<T>(path: string): Promise<T> {
  let res = await fetch(`${API_BASE}${path}`, { credentials: "include" });
  if (res.status === 401) res = await fetch(`${API_BASE}${path}`, { credentials: "omit" });
  if (!res.ok) throw new Error(await errorText(res, "Could not load Natya TV"));
  return res.json();
}

async function send(path: string, method: string, body?: unknown): Promise<Response> {
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    credentials: "include",
    headers: { "Content-Type": "application/json", "X-CSRFToken": getCsrfToken() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) throw new SignInRequired();
  return res;
}

// ---- watching ------------------------------------------------------------------

/**
 * One page of the feed. `seed` is when this feed was opened (seconds since
 * 1970): send the same one for every page so the person's shuffle stays put.
 */
export function fetchMoments(offset = 0, limit = 10, seed?: number): Promise<Page<Moment>> {
  const s = seed ? `&seed=${seed}` : "";
  return publicGet(`/api/cms/moments/?offset=${offset}&limit=${limit}${s}`);
}

/** The person watched this video for a few seconds: next time it comes after unwatched ones. */
export async function markWatched(id: number): Promise<void> {
  try {
    await send(`/api/cms/moments/${id}/watched/`, "POST");
  } catch {
    // only affects the order next time; never bother the viewer
  }
}

export function fetchMoment(id: number): Promise<Moment> {
  return publicGet(`/api/cms/moments/${id}/`);
}

export async function setLiked(id: number, liked: boolean): Promise<{ liked: boolean; like_count: number }> {
  const res = await send(`/api/cms/moments/${id}/like/`, liked ? "POST" : "DELETE");
  if (!res.ok) throw new Error(await errorText(res, "Could not save your like"));
  return res.json();
}

export function fetchComments(id: number, offset = 0): Promise<Page<MomentComment>> {
  return publicGet(`/api/cms/moments/${id}/comments/?offset=${offset}`);
}

export async function postComment(id: number, text: string): Promise<MomentComment> {
  const res = await send(`/api/cms/moments/${id}/comments/`, "POST", { text });
  if (!res.ok) throw new Error(await errorText(res, "Could not post your comment"));
  return res.json();
}

export async function deleteComment(momentId: number, commentId: number): Promise<void> {
  const res = await send(`/api/cms/moments/${momentId}/comments/${commentId}/`, "DELETE");
  if (!res.ok && res.status !== 404) throw new Error(await errorText(res, "Could not delete the comment"));
}

export async function reportComment(momentId: number, commentId: number): Promise<void> {
  const res = await send(`/api/cms/moments/${momentId}/comments/${commentId}/report/`, "POST");
  if (!res.ok) throw new Error(await errorText(res, "Could not report the comment"));
}

// ---- admin -----------------------------------------------------------------------

async function adminGet<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { credentials: "include" });
  if (!res.ok) throw new Error(await errorText(res, "Could not load Natya TV"));
  return res.json();
}

export const ADMIN_MOMENTS_PAGE_SIZE = 10;

/** One page of the admin list (1-based). `count` is the total number of videos. */
export function fetchAdminMoments(page = 1): Promise<Page<AdminMoment>> {
  const offset = (Math.max(1, page) - 1) * ADMIN_MOMENTS_PAGE_SIZE;
  return adminGet(`/api/cms/moments-admin/?offset=${offset}&limit=${ADMIN_MOMENTS_PAGE_SIZE}`);
}

export function fetchAdminComments(momentId: number, reportedOnly = false): Promise<Page<MomentComment>> {
  return adminGet(`/api/cms/moments-admin/${momentId}/comments/${reportedOnly ? "?reported=true" : ""}`);
}

export async function updateMoment(
  id: number,
  changes: Partial<Pick<AdminMoment, "title" | "caption" | "is_published" | "comments_enabled">>,
): Promise<AdminMoment> {
  const res = await send(`/api/cms/moments-admin/${id}/`, "PATCH", changes);
  if (!res.ok) throw new Error(await errorText(res, "Could not save the change"));
  return res.json();
}

export async function deleteMoment(id: number): Promise<void> {
  const res = await send(`/api/cms/moments-admin/${id}/`, "DELETE");
  if (!res.ok && res.status !== 404) throw new Error(await errorText(res, "Could not delete the video"));
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  return `${Math.max(0.1, bytes / 1024 ** 2).toFixed(1)} MB`;
}

/** Why this file can't be uploaded, or null. The server checks again. */
export function momentVideoProblem(file: File): string | null {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (!file.name.includes(".") || !MOMENT_VIDEO_EXTENSIONS.includes(ext)) return "Choose an MP4, MOV, M4V or WebM video.";
  if (file.size === 0) return "This video file is empty.";
  if (file.size > MOMENT_MAX_BYTES) return `This video is ${formatSize(file.size)}. The limit is 500 MB.`;
  return null;
}

export type NewMoment = { title: string; caption: string; is_published: boolean; comments_enabled: boolean };

/** start -> PUT the file to S3 (progress 0..1) -> finish. `signal` cancels. */
export async function uploadMoment(
  file: File,
  details: NewMoment,
  onProgress: (share: number) => void,
  signal?: AbortSignal,
): Promise<AdminMoment> {
  const startRes = await send("/api/cms/moments-admin/upload/start/", "POST", {
    file_name: file.name,
    file_size: file.size,
  });
  if (!startRes.ok) throw new Error(await errorText(startRes, "Could not start the upload"));
  const start: { upload_url: string; upload_token: string; content_type: string } = await startRes.json();

  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", start.upload_url);
    xhr.setRequestHeader("Content-Type", start.content_type);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`Storage refused the video (HTTP ${xhr.status}). Please try again.`));
    xhr.onerror = () => reject(new Error("The upload stopped. Please check your internet and try again."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(file);
  });

  const finishRes = await send("/api/cms/moments-admin/upload/finish/", "POST", {
    upload_token: start.upload_token,
    ...details,
  });
  if (!finishRes.ok) throw new Error(await errorText(finishRes, "Could not save the video"));
  return finishRes.json();
}

/** "2 h", "3 d" style age for comments. */
export function shortAge(iso: string, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} d`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** 1200 -> "1.2K". */
export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace(/\.0$/, "")}K`;
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}
