// App banners: offers, wishes and notices on the mobile app's Home screen
// (backend: cms/app_banners.py). The app shows only the ones that are on now.
import { getCsrfToken } from "@/lib/adminChatApi";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const URL_ADMIN = `${API_BASE}/api/cms/app-banners-admin/`;

export type LinkType = "NONE" | "COURSE" | "LINK";

export type AppBanner = {
  id: number;
  title: string;
  message: string;
  image_url: string | null;
  image_ratio: number | null;
  button_text: string;
  link_type: LinkType;
  course: number | null;
  course_title: string | null;
  link_url: string;
  starts_at: string | null;
  ends_at: string | null;
  is_active: boolean;
  show_on_iphone: boolean;
  status: "LIVE" | "SCHEDULED" | "ENDED" | "OFF";
};

export type CourseChoice = { id: number; title: string };

/** What the form sends. Times are the browser's local "2026-12-25T09:00". */
export type BannerForm = {
  title: string;
  message: string;
  button_text: string;
  link_type: LinkType;
  course: string;
  link_url: string;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
  show_on_iphone: boolean;
};

export const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/** Why this file can't be used, or null. The server checks again. */
export function imageProblem(file: File): string | null {
  if (!IMAGE_ACCEPT.split(",").includes(file.type)) return "Choose a JPG, PNG or WebP picture.";
  if (file.size > IMAGE_MAX_BYTES) return "This picture is larger than 10 MB. Please use a smaller one.";
  return null;
}

/** "2026-12-25T03:30:00Z" -> "2026-12-25T09:00" in the browser's time zone. */
export function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

const toIso = (local: string) => (local ? new Date(local).toISOString() : "");

async function request<T>(url: string, init: RequestInit, fallback: string): Promise<T> {
  const res = await fetch(url, {
    ...init,
    credentials: "include",
    headers: { ...init.headers, ...(init.method ? { "X-CSRFToken": getCsrfToken() } : {}) },
  }).catch(() => null);
  if (!res) throw new Error("No connection. Please check your internet and try again.");
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : `${fallback} (HTTP ${res.status})`);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const fetchBanners = () =>
  request<{ results: AppBanner[]; courses: CourseChoice[] }>(URL_ADMIN, {}, "Could not load the banners");

/** `image`: a new picture, null to remove the current one, undefined to keep it. */
export function saveBanner(id: number | null, form: BannerForm, image: File | null | undefined): Promise<AppBanner> {
  const body = new FormData();
  Object.entries({ ...form, starts_at: toIso(form.starts_at), ends_at: toIso(form.ends_at) }).forEach(([k, v]) =>
    body.append(k, String(v)),
  );
  if (image) body.append("image", image);
  else if (image === null) body.append("remove_image", "true");
  return request(id ? `${URL_ADMIN}${id}/` : URL_ADMIN, { method: id ? "PATCH" : "POST", body }, "Could not save the banner");
}

export const setBannerOn = (id: number, on: boolean) =>
  request<AppBanner>(`${URL_ADMIN}${id}/`, json("PATCH", { is_active: on }), "Could not change the banner");

export const deleteBanner = (id: number) =>
  request<void>(`${URL_ADMIN}${id}/`, { method: "DELETE" }, "Could not delete the banner");

export const reorderBanners = (ids: number[]) =>
  request<{ ok: boolean }>(`${URL_ADMIN}reorder/`, json("POST", { ids }), "Could not change the order");
