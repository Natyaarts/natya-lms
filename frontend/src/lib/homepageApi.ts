// Admin settings for the public homepage (the class preview clip and its texts).
import { getCsrfToken } from "@/lib/adminChatApi";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export type HomepageSettings = {
  id: number;
  preview_title: string;
  preview_subtitle: string;
  preview_button_text: string;
  preview_button_link: string;
  preview_video_url: string | null;
  preview_video_name: string | null;
};

export type HomepageTexts = Pick<
  HomepageSettings,
  "preview_title" | "preview_subtitle" | "preview_button_text" | "preview_button_link"
>;

export const PREVIEW_VIDEO_MAX_MB = 60;
export const PREVIEW_VIDEO_MAX_SECONDS = 60;
export const PREVIEW_VIDEO_TYPES = ["video/mp4", "video/webm", "video/quicktime", "video/x-m4v"];

/** First error message from a DRF error body ({field: [msg]} or {detail}). */
function firstError(body: unknown, fallback: string): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    if (typeof b.detail === "string") return b.detail;
    for (const v of Object.values(b)) {
      if (Array.isArray(v) && typeof v[0] === "string") return v[0];
      if (typeof v === "string") return v;
    }
  }
  return fallback;
}

export async function fetchHomepageSettings(): Promise<HomepageSettings> {
  const res = await fetch(`${API_BASE}/api/cms/hero-admin/`, { credentials: "include" });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(firstError(body, `Could not load the homepage settings (HTTP ${res.status}).`));
  const rows = Array.isArray(body) ? body : body?.results || [];
  if (!rows.length) throw new Error("Homepage settings were not found.");
  return rows[0];
}

/**
 * Saves the texts and, optionally, a new clip or removal of the current one.
 * Uses XHR so the upload can report progress (0-100).
 */
export function saveHomepageSettings(
  id: number,
  texts: HomepageTexts,
  options: { video?: File | null; removeVideo?: boolean; onProgress?: (percent: number) => void } = {},
): Promise<HomepageSettings> {
  const data = new FormData();
  (Object.keys(texts) as (keyof HomepageTexts)[]).forEach((k) => data.append(k, texts[k] ?? ""));
  if (options.video) data.append("preview_video", options.video);
  else if (options.removeVideo) data.append("remove_preview_video", "true");

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PATCH", `${API_BASE}/api/cms/hero-admin/${id}/`);
    xhr.withCredentials = true;
    const csrf = getCsrfToken();
    if (csrf) xhr.setRequestHeader("X-CSRFToken", csrf);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) options.onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      let body: unknown = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body as HomepageSettings);
      else if (xhr.status === 413) reject(new Error(`The video is too large. Keep it under ${PREVIEW_VIDEO_MAX_MB} MB.`));
      else reject(new Error(firstError(body, `Could not save (HTTP ${xhr.status}).`)));
    };
    xhr.onerror = () => reject(new Error("Network error. Check the connection and try again."));
    xhr.send(data);
  });
}

/** Checks a picked clip in the browser: type, size and length. Resolves to an error message or "" if fine. */
export function checkPreviewVideo(file: File): Promise<{ error: string; seconds: number | null }> {
  if (!PREVIEW_VIDEO_TYPES.includes(file.type) && !/\.(mp4|webm|mov|m4v)$/i.test(file.name)) {
    return Promise.resolve({ error: "Pick a video file (MP4, WebM or MOV).", seconds: null });
  }
  if (file.size > PREVIEW_VIDEO_MAX_MB * 1024 * 1024) {
    return Promise.resolve({
      error: `This video is ${(file.size / 1024 / 1024).toFixed(0)} MB. Keep it under ${PREVIEW_VIDEO_MAX_MB} MB (a 15-second clip is usually 3-10 MB).`,
      seconds: null,
    });
  }
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement("video");
    el.preload = "metadata";
    const done = (result: { error: string; seconds: number | null }) => {
      URL.revokeObjectURL(url);
      resolve(result);
    };
    el.onloadedmetadata = () => {
      const s = Number.isFinite(el.duration) ? el.duration : null;
      if (s !== null && s > PREVIEW_VIDEO_MAX_SECONDS + 0.5) {
        done({ error: `This video is ${Math.round(s)} seconds long. Keep it under ${PREVIEW_VIDEO_MAX_SECONDS} seconds (about 15 seconds is best).`, seconds: s });
      } else done({ error: "", seconds: s });
    };
    // Some formats (e.g. some MOV files) can't be read by the browser; let the server decide.
    el.onerror = () => done({ error: "", seconds: null });
    el.src = url;
  });
}
