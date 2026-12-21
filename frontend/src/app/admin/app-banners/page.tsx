"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronUp, ImagePlus, Loader2, Megaphone, Pencil, Plus, Trash2, X } from "lucide-react";
import {
  deleteBanner,
  fetchBanners,
  imageProblem,
  IMAGE_ACCEPT,
  reorderBanners,
  saveBanner,
  setBannerOn,
  toLocalInput,
  type AppBanner,
  type BannerForm,
  type CourseChoice,
  type LinkType,
} from "@/lib/appBannersApi";

const input =
  "w-full px-3 h-10 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#facc15]/60";
const label = "block text-[13px] font-medium text-zinc-300 mb-1.5";
const smallButton =
  "inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5 disabled:opacity-40";

const STATUS: Record<AppBanner["status"], { text: string; className: string }> = {
  LIVE: { text: "Showing now", className: "bg-emerald-500/10 text-emerald-300 border-emerald-500/25" },
  SCHEDULED: { text: "Scheduled", className: "bg-sky-500/10 text-sky-300 border-sky-500/25" },
  ENDED: { text: "Ended", className: "bg-zinc-800 text-zinc-400 border-white/10" },
  OFF: { text: "Off", className: "bg-zinc-800 text-zinc-400 border-white/10" },
};

function when(b: AppBanner): string {
  const show = (iso: string) =>
    new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
  if (b.starts_at && b.ends_at) return `${show(b.starts_at)} – ${show(b.ends_at)}`;
  if (b.starts_at) return `From ${show(b.starts_at)}`;
  if (b.ends_at) return `Until ${show(b.ends_at)}`;
  return "Until you switch it off";
}

/** The banner as the app draws it (mobile/src/components/BannerCarousel.tsx). */
function PhonePreview({ image, ratio, form }: { image: string | null; ratio: number; form: BannerForm }) {
  const button = form.link_type !== "NONE" && (form.button_text.trim() || (form.link_type === "COURSE" ? "View course" : "Open"));
  const empty = !image && !form.title.trim() && !form.message.trim();
  return (
    <div className="w-full max-w-[300px] rounded-[28px] border border-white/10 bg-[#050505] p-3 pb-6">
      <p className="px-1 pt-2 text-[10px] tracking-wide text-zinc-500">WELCOME BACK</p>
      <p className="px-1 pb-3 text-lg font-semibold text-white">Home</p>
      {empty ? (
        <p className="rounded-2xl border border-dashed border-white/15 px-4 py-10 text-center text-xs text-zinc-500">
          Your banner appears here
        </p>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-white/[0.08] bg-[#141414]">
          {image && (
            <div className="relative overflow-hidden" style={{ aspectRatio: Math.min(3, Math.max(1, ratio)) }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image} alt="" className="absolute inset-0 h-full w-full scale-110 object-cover opacity-50 blur-lg" />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={image} alt="Banner" className="absolute inset-0 h-full w-full object-contain" />
            </div>
          )}
          {(form.title.trim() || form.message.trim() || button) && (
            <div className="space-y-1.5 p-3.5">
              {form.title.trim() && <p className="text-sm font-semibold text-white break-words">{form.title}</p>}
              {form.message.trim() && <p className="text-xs leading-5 text-zinc-400 whitespace-pre-line break-words">{form.message}</p>}
              {button && (
                <span className="!mt-3 inline-block rounded-xl bg-[#F5C518] px-4 py-2 text-xs font-bold text-black">{button}</span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BannerEditor({
  banner,
  courses,
  onClose,
  onSaved,
}: {
  banner: AppBanner | null;
  courses: CourseChoice[];
  onClose: () => void;
  onSaved: (b: AppBanner) => void;
}) {
  const uid = useId();
  const [form, setForm] = useState<BannerForm>({
    title: banner?.title ?? "",
    message: banner?.message ?? "",
    button_text: banner?.button_text ?? "",
    link_type: banner?.link_type ?? "NONE",
    course: banner?.course ? String(banner.course) : "",
    link_url: banner?.link_url ?? "",
    starts_at: toLocalInput(banner?.starts_at ?? null),
    ends_at: toLocalInput(banner?.ends_at ?? null),
    is_active: banner?.is_active ?? true,
    show_on_iphone: banner?.show_on_iphone ?? false,
  });
  const [file, setFile] = useState<File | null | undefined>(undefined); // undefined: keep the saved picture
  const [picture, setPicture] = useState<string | null>(banner?.image_url ?? null);
  const [ratio, setRatio] = useState(banner?.image_ratio ?? 2);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const localUrl = useRef("");

  useEffect(() => () => URL.revokeObjectURL(localUrl.current), []);

  const set = <K extends keyof BannerForm>(key: K, value: BannerForm[K]) => setForm((f) => ({ ...f, [key]: value }));

  const pick = (f: File | undefined) => {
    if (picker.current) picker.current.value = "";
    if (!f) return;
    const why = imageProblem(f);
    setError(why || "");
    if (why) return;
    URL.revokeObjectURL(localUrl.current);
    localUrl.current = URL.createObjectURL(f);
    const probe = new Image();
    probe.onload = () => setRatio(probe.naturalWidth / probe.naturalHeight);
    probe.src = localUrl.current;
    setFile(f);
    setPicture(localUrl.current);
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!picture && !form.title.trim()) return setError("Add a picture or a title.");
    setSaving(true);
    setError("");
    try {
      onSaved(await saveBanner(banner?.id ?? null, form, file));
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  const links: [LinkType, string][] = [
    ["NONE", "No button"],
    ["COURSE", "Open a course"],
    ["LINK", "Open a link"],
  ];

  return (
    <section aria-label={banner ? "Edit banner" : "New banner"} className="rounded-2xl border border-white/[0.08] bg-zinc-900">
      <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
        <h2 className="text-base font-semibold text-white">{banner ? "Edit banner" : "New banner"}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5">
          <X className="w-4 h-4" />
        </button>
      </div>
      <form onSubmit={save} className="p-5 grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="space-y-4 min-w-0">
          <div>
            <p className={label}>Picture</p>
            <input ref={picker} type="file" accept={IMAGE_ACCEPT} aria-label="Choose a picture" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => picker.current?.click()} className={`${smallButton} h-10`}>
                <ImagePlus className="w-4 h-4" /> {picture ? "Change picture" : "Choose picture"}
              </button>
              {picture && (
                <button type="button" onClick={() => { setFile(null); setPicture(null); }} className={`${smallButton} h-10`}>
                  Remove picture
                </button>
              )}
            </div>
            <p className="mt-1.5 text-xs text-zinc-500">JPG, PNG or WebP, up to 10 MB. Wide pictures such as 1600 × 800 look best.</p>
          </div>
          <div>
            <label htmlFor={`${uid}-title`} className={label}>Title <span className="text-zinc-500 font-normal">(optional with a picture)</span></label>
            <input id={`${uid}-title`} value={form.title} maxLength={120} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Happy Onam" className={input} />
          </div>
          <div>
            <label htmlFor={`${uid}-message`} className={label}>Message <span className="text-zinc-500 font-normal">(optional)</span></label>
            <textarea id={`${uid}-message`} value={form.message} maxLength={500} rows={3} onChange={(e) => set("message", e.target.value)} className={`${input} h-auto py-2.5 resize-y`} />
          </div>

          <fieldset>
            <legend className={label}>When tapped</legend>
            <div className="flex flex-wrap gap-2">
              {links.map(([value, text]) => (
                <label key={value} className={`inline-flex items-center h-9 px-3 rounded-xl border text-xs cursor-pointer focus-within:ring-1 focus-within:ring-[#facc15] ${form.link_type === value ? "border-[#facc15] text-[#facc15]" : "border-white/10 text-zinc-300"}`}>
                  <input type="radio" name={`${uid}-link`} checked={form.link_type === value} onChange={() => set("link_type", value)} className="sr-only" />
                  {text}
                </label>
              ))}
            </div>
          </fieldset>
          {form.link_type !== "NONE" && (
            <div className="grid gap-4 sm:grid-cols-2">
              {form.link_type === "COURSE" ? (
                <div>
                  <label htmlFor={`${uid}-course`} className={label}>Course</label>
                  <select id={`${uid}-course`} value={form.course} onChange={(e) => set("course", e.target.value)} className={input}>
                    <option value="">Choose a course</option>
                    {courses.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                  </select>
                  <p className="mt-1.5 text-xs text-zinc-500">Published recorded courses only. For a live course, use a link.</p>
                </div>
              ) : (
                <div>
                  <label htmlFor={`${uid}-url`} className={label}>Link</label>
                  <input id={`${uid}-url`} value={form.link_url} maxLength={500} onChange={(e) => set("link_url", e.target.value)} placeholder="https://wa.me/91XXXXXXXXXX" className={input} />
                </div>
              )}
              <div>
                <label htmlFor={`${uid}-button`} className={label}>Button text</label>
                <input id={`${uid}-button`} value={form.button_text} maxLength={30} onChange={(e) => set("button_text", e.target.value)} placeholder={form.link_type === "COURSE" ? "View course" : "Open"} className={input} />
              </div>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor={`${uid}-start`} className={label}>Start <span className="text-zinc-500 font-normal">(empty = now)</span></label>
              <input id={`${uid}-start`} type="datetime-local" value={form.starts_at} onChange={(e) => set("starts_at", e.target.value)} className={`${input} [color-scheme:dark]`} />
            </div>
            <div>
              <label htmlFor={`${uid}-end`} className={label}>End <span className="text-zinc-500 font-normal">(empty = no end)</span></label>
              <input id={`${uid}-end`} type="datetime-local" value={form.ends_at} onChange={(e) => set("ends_at", e.target.value)} className={`${input} [color-scheme:dark]`} />
            </div>
          </div>

          <label className="flex items-start gap-2.5 text-sm text-zinc-300 cursor-pointer">
            <input type="checkbox" checked={form.show_on_iphone} onChange={(e) => set("show_on_iphone", e.target.checked)} className="mt-0.5 w-4 h-4 accent-[#facc15]" />
            <span>
              Also show on iPhone
              <span className="block text-xs text-zinc-500">Fine for wishes and notices. Keep it off for price offers: Apple can refuse the app for those.</span>
            </span>
          </label>

          {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" disabled={saving} className="inline-flex items-center gap-2 h-10 px-5 rounded-xl bg-[#facc15] text-black text-sm font-semibold disabled:opacity-50">
              {saving && <Loader2 className="w-4 h-4 animate-spin" />} Save banner
            </button>
            <button type="button" onClick={onClose} disabled={saving} className="h-10 px-4 rounded-xl border border-white/10 text-sm text-zinc-300 hover:bg-white/5">
              Cancel
            </button>
          </div>
        </div>
        <div>
          <p className={label}>On the phone</p>
          <PhonePreview image={picture} ratio={ratio} form={form} />
        </div>
      </form>
    </section>
  );
}

export default function AppBannersPage() {
  const [banners, setBanners] = useState<AppBanner[] | null>(null);
  const [courses, setCourses] = useState<CourseChoice[]>([]);
  const [editing, setEditing] = useState<AppBanner | "new" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchBanners().then(
      (data) => {
        setBanners(data.results);
        setCourses(data.courses);
      },
      (err: Error) => setError(err.message),
    );
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const put = (saved: AppBanner) =>
    setBanners((list) => ((list || []).some((b) => b.id === saved.id) ? list!.map((b) => (b.id === saved.id ? saved : b)) : [saved, ...(list || [])]));

  const move = (from: number, to: number) =>
    run(async () => {
      const next = [...banners!];
      next.splice(to, 0, next.splice(from, 1)[0]);
      await reorderBanners(next.map((b) => b.id));
      setBanners(next);
    });

  const remove = (b: AppBanner) => {
    if (!window.confirm(`Delete ${b.title ? `"${b.title}"` : "this banner"}? It disappears from the app.`)) return;
    run(async () => {
      await deleteBanner(b.id);
      setBanners((list) => (list || []).filter((x) => x.id !== b.id));
    });
  };

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-white">App Banners</h1>
          <p className="text-sm text-zinc-400 mt-1">
            Offers, wishes and notices at the top of the mobile app&apos;s Home screen. With none showing, the app shows nothing there.
          </p>
        </div>
        {!editing && (
          <button type="button" onClick={() => setEditing("new")} className="inline-flex items-center gap-2 h-10 px-4 rounded-xl bg-[#facc15] text-black text-sm font-semibold">
            <Plus className="w-4 h-4" /> Add banner
          </button>
        )}
      </div>

      {editing && (
        <BannerEditor
          key={editing === "new" ? "new" : editing.id}
          banner={editing === "new" ? null : editing}
          courses={courses}
          onClose={() => setEditing(null)}
          onSaved={(b) => {
            put(b);
            setEditing(null);
          }}
        />
      )}

      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}

      {!banners && !error && <Loader2 aria-label="Loading" className="w-5 h-5 animate-spin text-zinc-500" />}
      {banners?.length === 0 && !editing && (
        <div className="rounded-2xl border border-white/[0.08] bg-zinc-900 px-6 py-14 text-center">
          <Megaphone className="w-7 h-7 mx-auto text-zinc-600" />
          <p className="mt-3 text-sm font-medium text-zinc-200">No banners yet</p>
          <p className="mt-1 text-xs text-zinc-500">The app shows nothing until you add one.</p>
        </div>
      )}
      {!!banners?.length && (
        <ul className="rounded-2xl border border-white/[0.08] bg-zinc-900 divide-y divide-white/[0.06]">
          {banners.map((b, i) => (
            <li key={b.id} className="flex flex-wrap items-center gap-4 p-4">
              <div className="w-32 h-16 shrink-0 overflow-hidden rounded-lg bg-zinc-950 flex items-center justify-center">
                {b.image_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={b.image_url} alt="" className="h-full w-full object-contain" />
                ) : (
                  <Megaphone className="w-5 h-5 text-zinc-600" />
                )}
              </div>
              <div className="min-w-0 flex-1 basis-52">
                <p className="text-sm font-medium text-white truncate">{b.title || "Picture banner"}</p>
                <p className="mt-0.5 text-xs text-zinc-500">{when(b)}</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5 text-[11px]">
                  <span className={`px-2 py-0.5 rounded-full border ${STATUS[b.status].className}`}>{STATUS[b.status].text}</span>
                  <span className="px-2 py-0.5 rounded-full border border-white/10 text-zinc-400">{b.show_on_iphone ? "Android and iPhone" : "Android only"}</span>
                  {b.link_type !== "NONE" && (
                    <span className="px-2 py-0.5 rounded-full border border-white/10 text-zinc-400 max-w-[220px] truncate">
                      Opens {b.link_type === "COURSE" ? b.course_title || "a removed course" : b.link_url}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => move(i, i - 1)} disabled={busy || i === 0} aria-label="Move up" className={`${smallButton} px-2`}>
                  <ChevronUp className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => move(i, i + 1)} disabled={busy || i === banners.length - 1} aria-label="Move down" className={`${smallButton} px-2`}>
                  <ChevronDown className="w-4 h-4" />
                </button>
                <button type="button" onClick={() => run(async () => put(await setBannerOn(b.id, !b.is_active)))} disabled={busy} className={smallButton}>
                  {b.is_active ? "Turn off" : "Turn on"}
                </button>
                <button type="button" onClick={() => setEditing(b)} disabled={busy} className={smallButton}>
                  <Pencil className="w-3.5 h-3.5" /> Edit
                </button>
                <button type="button" onClick={() => remove(b)} disabled={busy} className={`${smallButton} hover:text-rose-300`}>
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
