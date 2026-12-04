// Study materials inside course modules (backend: ModuleMaterialViewSet).
// The course page lists them (module.materials: name, size, kind -- never a link);
// opening one asks the server for a link that expires after 15 minutes.
import { getCsrfToken } from "@/lib/chatApi";
import { closePendingTab, navigatePendingTab, openPendingTab } from "@/lib/staffHostJoin";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export type MaterialKind = "pdf" | "image" | "document" | "slides" | "spreadsheet" | "audio" | "file";

export interface Material {
  id: number;
  module: number;
  title: string;
  file_name: string;
  file_size: number;
  kind: MaterialKind;
  created_at: string | null;
}

/** Must match backend/courses/validators.py MATERIAL_FILE_EXTENSIONS. */
export const MATERIAL_EXTENSIONS = [
  "pdf", "jpg", "jpeg", "png", "webp", "gif",
  "doc", "docx", "ppt", "pptx", "xls", "xlsx", "txt",
  "mp3", "m4a", "wav",
];
export const MATERIAL_ACCEPT = MATERIAL_EXTENSIONS.map((e) => `.${e}`).join(",");
export const MAX_MATERIAL_BYTES = 50 * 1024 * 1024;

export const KIND_LABEL: Record<MaterialKind, string> = {
  pdf: "PDF",
  image: "Picture",
  document: "Document",
  slides: "Slides",
  spreadsheet: "Sheet",
  audio: "Audio",
  file: "File",
};

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** Why this file can't be uploaded, or null if it can. Checked again by the server. */
export function materialFileProblem(file: File): string | null {
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (!file.name.includes(".") || !MATERIAL_EXTENSIONS.includes(ext)) {
    return `"${file.name}" can't be added. Use PDF, pictures, Word, PowerPoint, Excel, text or audio files.`;
  }
  if (file.size > MAX_MATERIAL_BYTES) {
    return `"${file.name}" is ${formatFileSize(file.size)}. The limit is 50 MB.`;
  }
  if (file.size === 0) return `"${file.name}" is empty.`;
  return null;
}

export function materialsOf(module: unknown): Material[] {
  const list = (module as { materials?: unknown } | null)?.materials;
  return Array.isArray(list) ? (list as Material[]) : [];
}

function errorText(data: unknown, status: number): string {
  if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    if (typeof d.detail === "string") return d.detail;
    for (const key of ["file", "title", "module", "non_field_errors"]) {
      const v = d[key];
      if (Array.isArray(v) && typeof v[0] === "string") return v[0];
      if (typeof v === "string") return v;
    }
  }
  if (status === 401) return "Please sign in again.";
  if (status === 413) return "The file is too big. The limit is 50 MB.";
  return "Something went wrong. Please try again.";
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { "X-CSRFToken": getCsrfToken() };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const go = () =>
    fetch(`${API}/api/courses/materials/${path}`, {
      method,
      credentials: "include",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  let res = await go();
  if (res.status === 401) {
    // Sign-ins last a day; renew once and try again.
    await fetch(`${API}/api/auth/token/refresh/`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }).catch(() => undefined);
    res = await go();
  }
  return res;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export async function materialLink(id: number, download: boolean): Promise<Result<string>> {
  try {
    const res = await send("GET", `${id}/open/${download ? "?download=1" : ""}`);
    const data = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: errorText(data, res.status) };
    const url = typeof data?.url === "string" ? data.url : "";
    if (!url) return { ok: false, error: "This file is not available right now." };
    return { ok: true, value: url };
  } catch {
    return { ok: false, error: "No connection. Please check your internet and try again." };
  }
}

/** Opens the file in a new tab (the tab is opened on click so pop-up blockers allow it). */
export async function openMaterial(id: number): Promise<string | null> {
  const tab = openPendingTab();
  const link = await materialLink(id, false);
  if (!link.ok) {
    closePendingTab(tab);
    return link.error;
  }
  navigatePendingTab(tab, link.value);
  return null;
}

/** Saves the file (the server marks the link as a download, so this page stays open). */
export async function downloadMaterial(id: number): Promise<string | null> {
  const link = await materialLink(id, true);
  if (!link.ok) return link.error;
  const a = document.createElement("a");
  a.href = link.value;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  return null;
}

/** Uploads one file to a module; onProgress gets 0..1. */
export function uploadMaterial(
  moduleId: number,
  file: File,
  onProgress?: (share: number) => void,
): Promise<Result<Material>> {
  return new Promise((resolve) => {
    const form = new FormData();
    form.append("module", String(moduleId));
    form.append("file", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API}/api/courses/materials/`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("X-CSRFToken", getCsrfToken());
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status === 201 && data && typeof data === "object") resolve({ ok: true, value: data as Material });
      else resolve({ ok: false, error: errorText(data, xhr.status) });
    };
    xhr.onerror = () => resolve({ ok: false, error: "Upload failed. Please check your internet and try again." });
    xhr.send(form);
  });
}

export async function renameMaterial(id: number, title: string): Promise<Result<Material>> {
  try {
    const res = await send("PATCH", `${id}/`, { title });
    const data = await res.json().catch(() => null);
    return res.ok ? { ok: true, value: data as Material } : { ok: false, error: errorText(data, res.status) };
  } catch {
    return { ok: false, error: "No connection. Please check your internet and try again." };
  }
}

export async function deleteMaterial(id: number): Promise<string | null> {
  try {
    const res = await send("DELETE", `${id}/`);
    if (res.ok) return null;
    return errorText(await res.json().catch(() => null), res.status);
  } catch {
    return "No connection. Please check your internet and try again.";
  }
}
