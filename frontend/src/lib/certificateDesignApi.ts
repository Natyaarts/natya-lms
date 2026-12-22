import { getCsrfToken } from "@/lib/adminChatApi";
import { CertificateTemplateData, DEFAULT_TEMPLATE } from "@/components/CertificateRenderer";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export interface DesignCourse {
  id: number;
  title: string;
  has_design: boolean;
}

/** The fields an admin edits (everything but ids and timestamps). */
export const DESIGN_FIELDS = Object.keys(DEFAULT_TEMPLATE) as (keyof CertificateTemplateData)[];

export function designOnly(t: CertificateTemplateData): CertificateTemplateData {
  const out: Record<string, unknown> = {};
  for (const key of DESIGN_FIELDS) out[key] = t[key] ?? DEFAULT_TEMPLATE[key];
  return out as CertificateTemplateData;
}

async function request<T>(path: string, init: RequestInit, fallback: string): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    credentials: "include",
    headers: { ...init.headers, ...(init.method ? { "X-CSRFToken": getCsrfToken() } : {}) },
  }).catch(() => null);
  if (!res) throw new Error("No connection. Please check your internet and try again.");
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    let message = typeof body?.detail === "string" ? body.detail : "";
    if (!message && body && typeof body === "object") {
      const first = Object.values(body)[0];
      message = Array.isArray(first) ? String(first[0]) : typeof first === "string" ? first : "";
    }
    throw new Error(message || `${fallback} (HTTP ${res.status})`);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const fetchDesignCourses = () =>
  request<{ has_default_design: boolean; courses: DesignCourse[] }>(
    "/api/courses/admin/certificate-designs/", {}, "Could not load the courses",
  );

/** The design for a course (or the default design when `courseId` is null). `course` is null when it is the default. */
export const fetchDesign = (courseId: number | null) =>
  request<CertificateTemplateData>(
    `/api/courses/certificate-template/${courseId ? `?course_id=${courseId}` : ""}`, {}, "Could not load the design",
  );

export const saveDesign = (courseId: number | null, design: CertificateTemplateData) =>
  request<CertificateTemplateData>(
    "/api/courses/admin/certificate-template/",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...designOnly(design), course: courseId }),
    },
    "Could not save the design",
  );

export const removeCourseDesign = (courseId: number) =>
  request<void>(`/api/courses/admin/certificate-designs/${courseId}/`, { method: "DELETE" }, "Could not remove the design");

/**
 * A picture file as a small data URL: shrunk to fit `maxW` x `maxH` (transparency kept
 * as PNG, photos as JPEG). SVG files are kept as they are. Rejects anything else.
 */
export async function pictureToDataUrl(file: File, maxW: number, maxH: number): Promise<string> {
  const readAsDataUrl = () =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("Could not read this file."));
      reader.readAsDataURL(file);
    });
  if (file.type === "image/svg+xml") {
    if (file.size > 400 * 1024) throw new Error("This SVG is too large. Please use one under 400 KB.");
    return readAsDataUrl();
  }
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("Use a PNG, JPG, WebP or SVG picture.");
  }
  if (file.size > 10 * 1024 * 1024) throw new Error("This picture is too large. Please use one under 10 MB.");
  const source = await readAsDataUrl();
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("This picture could not be opened."));
    el.src = source;
  });
  const ratio = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
  canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
  const ctx = canvas.getContext("2d");
  if (!ctx) return source;
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return file.type === "image/jpeg" ? canvas.toDataURL("image/jpeg", 0.88) : canvas.toDataURL("image/png");
}

/** Whether certificates are issued to students who finish a course. Off by default. */
export const fetchIssuing = () =>
  request<{ issuing_enabled: boolean }>("/api/courses/admin/certificate-settings/", {}, "Could not load the issuing setting");

export const saveIssuing = (issuing_enabled: boolean) =>
  request<{ issuing_enabled: boolean }>(
    "/api/courses/admin/certificate-settings/",
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ issuing_enabled }) },
    "Could not change the issuing setting",
  );
