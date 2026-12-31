// Programs: events (annual day, performances) with a cover, text, photos and
// videos (backend: cms/programs.py). Everyone can see shown programs; admins
// add them. Photos go through our server (it makes a large copy and a small
// preview); videos go from the browser straight to S3.
import { getCsrfToken } from "@/lib/adminChatApi";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export type ProgramCard = {
  id: number;
  slug: string;
  title: string;
  event_date: string | null;
  place: string;
  summary: string;
  cover_url: string | null;
  cover_key: string;
  cover_ratio: number | null;
  photo_count: number;
  video_count: number;
};

export type ProgramMedia = {
  id: number;
  kind: "PHOTO" | "VIDEO";
  url: string | null;
  thumb_url: string | null;
  width: number | null;
  height: number | null;
  caption: string;
  /** Photos: the section it is in (null for none). */
  section?: number | null;
  size?: number;
  /** Admin only: the stored file, to tell which photo is the cover. */
  file_key?: string;
};

export type ProgramSection = { id: number; name: string };

/** Photos come grouped by section from the server. Visitors get only sections that have photos. */
export type Program = ProgramCard & {
  description: string;
  photos: ProgramMedia[];
  videos: ProgramMedia[];
  sections?: ProgramSection[];
};

export type AdminProgram = Program & { is_published: boolean; show_on_home: boolean };
export type AdminProgramCard = ProgramCard & { is_published: boolean; show_on_home: boolean; description: string };

export type ProgramForm = {
  title: string;
  event_date: string;
  place: string;
  summary: string;
  description: string;
  is_published: boolean;
  show_on_home: boolean;
};

export const PHOTO_ACCEPT = "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp";
export const VIDEO_ACCEPT = ".mp4,.mov,.m4v,.webm,video/mp4,video/quicktime,video/webm";
export const PHOTO_MAX_BYTES = 40 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 1024 * 1024 * 1024;
const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "webm"];
const PHOTO_EXTENSIONS = ["jpg", "jpeg", "png", "webp"];

async function errorText(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => null);
  if (body && typeof body.detail === "string") return body.detail;
  return `${fallback} (HTTP ${res.status})`;
}

/** GET for public pages. A stale sign-in cookie makes the server answer 401, so retry as a visitor. */
async function publicGet<T>(path: string): Promise<T> {
  let res = await fetch(`${API_BASE}${path}`, { credentials: "include" });
  if (res.status === 401) res = await fetch(`${API_BASE}${path}`, { credentials: "omit" });
  if (res.status === 404) throw new ProgramNotFound();
  if (!res.ok) throw new Error(await errorText(res, "Could not load the program"));
  return res.json();
}

export class ProgramNotFound extends Error {
  constructor() {
    super("This program is not available.");
    this.name = "ProgramNotFound";
  }
}

async function request<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: { ...init.headers, ...(init.method ? { "X-CSRFToken": getCsrfToken() } : {}) },
  }).catch(() => null);
  if (!res) throw new Error("No connection. Please check your internet and try again.");
  if (!res.ok) throw new Error(await errorText(res, fallback));
  return res.status === 204 ? (undefined as T) : res.json();
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

// ---- everyone ---------------------------------------------------------------------

export function fetchPrograms(homeOnly = false): Promise<{ results: ProgramCard[] }> {
  return publicGet(`/api/cms/programs/${homeOnly ? "?home=1" : ""}`);
}

export function fetchProgram(slug: string): Promise<Program> {
  return publicGet(`/api/cms/programs/${encodeURIComponent(slug)}/`);
}

/** "28 Dec 2026 · Kochi" (either part may be missing). */
export function programWhenWhere(p: Pick<ProgramCard, "event_date" | "place">): string {
  const date = p.event_date
    ? new Date(`${p.event_date}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })
    : "";
  return [date, p.place].filter(Boolean).join(" · ");
}

/** "86 photos · 14 videos". */
export function programCounts(p: Pick<ProgramCard, "photo_count" | "video_count">): string {
  const part = (n: number, one: string) => (n ? `${n} ${one}${n === 1 ? "" : "s"}` : "");
  return [part(p.photo_count, "photo"), part(p.video_count, "video")].filter(Boolean).join(" · ");
}

// ---- admin ------------------------------------------------------------------------

const ADMIN = "/api/cms/programs-admin/";

export const fetchAdminPrograms = () =>
  request<{ results: AdminProgramCard[] }>(ADMIN, {}, "Could not load the programs");

export const fetchAdminProgram = (id: number) => request<AdminProgram>(`${ADMIN}${id}/`, {}, "Could not load the program");

/** New program (id null) or changes. `cover`: a new cover picture, or undefined to keep it. */
export function saveProgram(id: number | null, form: Partial<ProgramForm>, cover?: File): Promise<AdminProgram> {
  const body = new FormData();
  Object.entries(form).forEach(([k, v]) => body.append(k, String(v)));
  if (cover) body.append("cover", cover);
  return request(id ? `${ADMIN}${id}/` : ADMIN, { method: id ? "PATCH" : "POST", body }, "Could not save the program");
}

export const setProgramFlags = (id: number, flags: Partial<Pick<ProgramForm, "is_published" | "show_on_home">>) =>
  request<AdminProgram>(`${ADMIN}${id}/`, json("PATCH", flags), "Could not save the change");

export const chooseCover = (id: number, mediaId: number) =>
  request<AdminProgram>(`${ADMIN}${id}/`, json("PATCH", { cover_media: mediaId }), "Could not change the cover");

export const deleteProgram = (id: number) => request<void>(`${ADMIN}${id}/`, { method: "DELETE" }, "Could not delete the program");

export const deleteMedia = (id: number, mediaId: number) =>
  request<void>(`${ADMIN}${id}/media/${mediaId}/`, { method: "DELETE" }, "Could not remove it");

export const setCaption = (id: number, mediaId: number, caption: string) =>
  request<ProgramMedia>(`${ADMIN}${id}/media/${mediaId}/`, json("PATCH", { caption }), "Could not save the caption");

export const reorderMedia = (id: number, ids: number[]) =>
  request<{ ok: boolean }>(`${ADMIN}${id}/reorder/`, json("POST", { ids }), "Could not change the order");

/** The list with the item at `from` taken out and put in at `to` (it takes that place). */
export function moveTo<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

// ---- photo sections and video pictures (admin) -------------------------------------

export const addSection = (id: number, name: string) =>
  request<AdminProgram>(`${ADMIN}${id}/sections/`, json("POST", { name }), "Could not add the section");

export const renameSection = (id: number, sectionId: number, name: string) =>
  request<AdminProgram>(`${ADMIN}${id}/sections/${sectionId}/`, json("PATCH", { name }), "Could not rename the section");

export const removeSection = (id: number, sectionId: number) =>
  request<AdminProgram>(`${ADMIN}${id}/sections/${sectionId}/`, { method: "DELETE" }, "Could not remove the section");

export const orderSections = (id: number, ids: number[]) =>
  request<AdminProgram>(`${ADMIN}${id}/sections/order/`, json("POST", { ids }), "Could not change the order");

export const moveToSection = (id: number, photoIds: number[], section: number | null) =>
  request<AdminProgram>(`${ADMIN}${id}/photos/section/`, json("POST", { ids: photoIds, section }), "Could not move the photos");

/** Use one of the program's photos as a video's picture. */
export const posterFromPhoto = (id: number, mediaId: number, photoId: number) =>
  request<ProgramMedia>(`${ADMIN}${id}/media/${mediaId}/poster/`, json("POST", { photo: photoId }), "Could not set the picture");

export function uploadPoster(id: number, mediaId: number, file: File): Promise<ProgramMedia> {
  const body = new FormData();
  body.append("poster", file);
  return request<ProgramMedia>(`${ADMIN}${id}/media/${mediaId}/poster/`, { method: "POST", body }, "Could not set the picture");
}

export type PhotoGroup = { key: string; section: ProgramSection | null; items: ProgramMedia[] };

/** Photos per section, in the sections' order; photos without one last. Empty sections are kept
 *  (the admin needs them), and the "no section" group appears only when it has photos. */
export function groupPhotos(photos: ProgramMedia[], sections: ProgramSection[] = []): PhotoGroup[] {
  const known = new Set(sections.map((s) => s.id));
  const groups: PhotoGroup[] = sections.map((s) => ({ key: `s${s.id}`, section: s, items: photos.filter((p) => p.section === s.id) }));
  const rest = photos.filter((p) => !p.section || !known.has(p.section));
  if (rest.length) groups.push({ key: "none", section: null, items: rest });
  return groups;
}

export function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  return `${Math.max(0.1, bytes / 1024 ** 2).toFixed(1)} MB`;
}

const ext = (name: string) => (name.includes(".") ? (name.split(".").pop() || "").toLowerCase() : "");

/** "photo", "video" or a reason it can't be uploaded. The server checks again. */
export function fileKind(file: File): { kind: "PHOTO" | "VIDEO" } | { problem: string } {
  const e = ext(file.name);
  if (e === "heic" || e === "heif") return { problem: "iPhone HEIC photos are not supported yet. Save them as JPG first." };
  if (PHOTO_EXTENSIONS.includes(e)) {
    if (file.size > PHOTO_MAX_BYTES) return { problem: `This photo is ${formatSize(file.size)}. The limit is 40 MB.` };
    return { kind: "PHOTO" };
  }
  if (VIDEO_EXTENSIONS.includes(e)) {
    if (file.size === 0) return { problem: "This video file is empty." };
    if (file.size > VIDEO_MAX_BYTES) return { problem: `This video is ${formatSize(file.size)}. The limit is 1 GB.` };
    return { kind: "VIDEO" };
  }
  return { problem: "Choose JPG, PNG or WebP photos, or MP4, MOV, M4V or WebM videos." };
}

/** Send with progress (0..1). Used for photos (to our server) and videos (to S3). */
function sendWithProgress(
  method: string,
  url: string,
  body: XMLHttpRequestBodyInit,
  headers: Record<string, string>,
  onProgress: (share: number) => void,
  withCredentials: boolean,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.withCredentials = withCredentials;
    Object.entries(headers).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.responseText);
      let detail = "";
      try {
        detail = JSON.parse(xhr.responseText)?.detail || "";
      } catch {
        // not JSON
      }
      reject(new Error(detail || `Upload refused (HTTP ${xhr.status}). Please try again.`));
    };
    xhr.onerror = () => reject(new Error("The upload stopped. Please check your internet and try again."));
    xhr.send(body);
  });
}

export async function uploadPhoto(
  programId: number,
  file: File,
  onProgress: (share: number) => void,
  section: number | null = null,
): Promise<ProgramMedia> {
  const body = new FormData();
  body.append("photo", file);
  if (section) body.append("section", String(section));
  const text = await sendWithProgress(
    "POST", `${API_BASE}${ADMIN}${programId}/photos/`, body, { "X-CSRFToken": getCsrfToken() }, onProgress, true,
  );
  return JSON.parse(text);
}

/** A still picture from the video (about 1 s in), made in the browser. Null if the browser can't. */
export function videoPoster(file: File): Promise<Blob | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let done = false;
    const finish = (blob: Blob | null) => {
      if (done) return;
      done = true;
      URL.revokeObjectURL(url);
      resolve(blob);
    };
    const timer = window.setTimeout(() => finish(null), 30000);
    video.muted = true;
    video.preload = "auto";
    video.playsInline = true;
    // Seek once the first frame can be drawn (seeking on "loadedmetadata" can give no picture).
    let sought = false;
    video.onloadeddata = () => {
      if (sought) return;
      sought = true;
      const d = Number.isFinite(video.duration) ? video.duration : 2;
      video.currentTime = Math.min(1, d / 2);
    };
    video.onseeked = () => {
      try {
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
        if (!canvas.width || !canvas.height) throw new Error("no picture");
        canvas.toBlob((b) => {
          window.clearTimeout(timer);
          finish(b);
        }, "image/jpeg", 0.85);
      } catch {
        window.clearTimeout(timer);
        finish(null);
      }
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      finish(null);
    };
    video.src = url;
  });
}

/** start -> PUT to S3 with progress -> finish -> poster (if the browser made one). */
export async function uploadVideo(programId: number, file: File, onProgress: (share: number) => void): Promise<ProgramMedia> {
  const start = await request<{ upload_url: string; upload_token: string; content_type: string }>(
    `${ADMIN}${programId}/videos/start/`,
    json("POST", { file_name: file.name, file_size: file.size }),
    "Could not start the upload",
  );
  await sendWithProgress("PUT", start.upload_url, file, { "Content-Type": start.content_type }, onProgress, false);
  let media = await request<ProgramMedia>(
    `${ADMIN}${programId}/videos/finish/`, json("POST", { upload_token: start.upload_token }), "Could not save the video",
  );
  const poster = await videoPoster(file);
  if (poster) {
    const body = new FormData();
    body.append("poster", poster, "poster.jpg");
    media = await request<ProgramMedia>(
      `${ADMIN}${programId}/media/${media.id}/poster/`, { method: "POST", body }, "Could not save the video picture",
    ).catch(() => media);
  }
  return media;
}
