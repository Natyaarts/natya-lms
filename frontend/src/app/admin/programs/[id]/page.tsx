"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ImagePlus,
  Loader2,
  Pencil,
  Play,
  Star,
  Trash2,
  Upload,
} from "lucide-react";
import {
  PHOTO_ACCEPT,
  VIDEO_ACCEPT,
  chooseCover,
  deleteMedia,
  deleteProgram,
  fetchAdminProgram,
  fileKind,
  moveTo,
  reorderMedia,
  saveProgram,
  setCaption,
  uploadPhoto,
  uploadVideo,
  type AdminProgram,
  type ProgramForm,
  type ProgramMedia,
} from "@/lib/programsApi";
import AdminSwitch from "@/components/programs/AdminSwitch";

const input =
  "w-full px-3 h-10 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#facc15]/60";
const area =
  "w-full px-3 py-2 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#facc15]/60";
const label = "block text-[13px] font-medium text-zinc-300 mb-1.5";
const small =
  "inline-flex items-center justify-center gap-1 h-7 px-2 rounded-md border border-white/10 text-[11px] text-zinc-200 hover:bg-white/5 disabled:opacity-30";

type QueueItem = { key: string; name: string; kind: "PHOTO" | "VIDEO" | null; share: number; state: "waiting" | "sending" | "done" | "failed"; message?: string };

const toForm = (p: AdminProgram): ProgramForm => ({
  title: p.title,
  event_date: p.event_date || "",
  place: p.place,
  summary: p.summary,
  description: p.description,
  is_published: p.is_published,
  show_on_home: p.show_on_home,
});

export default function AdminProgramPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: rawId } = use(params);
  const id = Number(rawId);
  const router = useRouter();
  const [program, setProgram] = useState<AdminProgram | null>(null);
  const [form, setForm] = useState<ProgramForm | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [dragging, setDragging] = useState(false);
  // Moving a photo or video inside the grid (not files from the computer).
  // The ref is what the drop logic reads; the state only fades the card (set a moment later,
  // so the browser's drag picture is taken before the card fades).
  const dragRef = useRef<number | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [overId, setOverId] = useState<number | null>(null);
  const running = useRef(false);
  const pending = useRef<{ key: string; file: File }[]>([]);
  const coverInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);

  const load = useCallback(
    () =>
      fetchAdminProgram(id)
        .then((p) => {
          setProgram(p);
          setForm((f) => f ?? toForm(p));
        })
        .catch((e: Error) => setError(e.message)),
    [id],
  );

  useEffect(() => {
    load();
  }, [load]);

  const media: ProgramMedia[] = program ? [...program.photos, ...program.videos] : [];

  const set = <K extends keyof ProgramForm>(k: K, v: ProgramForm[K]) => {
    setForm((f) => (f ? { ...f, [k]: v } : f));
    setSaved(false);
  };

  const save = async (cover?: File) => {
    if (!form) return;
    setSaving(true);
    setError("");
    try {
      const p = await saveProgram(id, cover ? {} : form, cover);
      setProgram(p);
      if (!cover) setSaved(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const update = (key: string, change: Partial<QueueItem>) =>
    setQueue((q) => q.map((x) => (x.key === key ? { ...x, ...change } : x)));

  // One file at a time, in the order chosen; the grid fills in as each arrives.
  const run = async () => {
    if (running.current) return;
    running.current = true;
    while (pending.current.length) {
      const { key, file } = pending.current.shift()!;
      const kind = fileKind(file);
      if ("problem" in kind) {
        update(key, { state: "failed", message: kind.problem });
        continue;
      }
      update(key, { state: "sending" });
      try {
        const onProgress = (share: number) => update(key, { share });
        const added = kind.kind === "PHOTO" ? await uploadPhoto(id, file, onProgress) : await uploadVideo(id, file, onProgress);
        update(key, { state: "done", share: 1 });
        setProgram((p) =>
          p
            ? added.kind === "PHOTO"
              ? { ...p, photos: [...p.photos, added], photo_count: p.photo_count + 1 }
              : { ...p, videos: [...p.videos, added], video_count: p.video_count + 1 }
            : p,
        );
      } catch (e) {
        update(key, { state: "failed", message: (e as Error).message });
      }
    }
    running.current = false;
    load(); // the cover may have been set by the first photo
  };

  const addFiles = (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    const stamp = Date.now();
    const jobs = list.map((file, i) => ({ key: `${stamp}-${i}-${file.name}`, file }));
    const rows: QueueItem[] = jobs.map(({ key, file }) => {
      const kind = fileKind(file);
      return { key, name: file.name, kind: "kind" in kind ? kind.kind : null, share: 0, state: "waiting" };
    });
    pending.current.push(...jobs);
    setQueue((q) => [...q.filter((x) => x.state !== "done"), ...rows]);
    run();
  };

  const busy = queue.some((q) => q.state === "waiting" || q.state === "sending");
  useEffect(() => {
    if (!busy) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [busy]);

  const move = async (list: ProgramMedia[], index: number, target: number) => {
    if (!program) return;
    if (target < 0 || target >= list.length || target === index) return;
    const next = moveTo(list, index, target);
    const isPhoto = list[0].kind === "PHOTO";
    const photos = isPhoto ? next : program.photos;
    const videos = isPhoto ? program.videos : next;
    setProgram({ ...program, photos, videos });
    try {
      await reorderMedia(id, [...photos, ...videos].map((m) => m.id));
    } catch (e) {
      setError((e as Error).message);
      load();
    }
  };

  const remove = async (m: ProgramMedia) => {
    if (!window.confirm(`Remove this ${m.kind === "PHOTO" ? "photo" : "video"} from the program?`)) return;
    try {
      await deleteMedia(id, m.id);
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const editCaption = async (m: ProgramMedia) => {
    const text = window.prompt("Caption (optional)", m.caption);
    if (text === null) return;
    try {
      const fresh = await setCaption(id, m.id, text);
      setProgram((p) =>
        p ? { ...p, photos: p.photos.map((x) => (x.id === m.id ? { ...x, caption: fresh.caption } : x)), videos: p.videos.map((x) => (x.id === m.id ? { ...x, caption: fresh.caption } : x)) } : p,
      );
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const makeCover = async (m: ProgramMedia) => {
    try {
      setProgram(await chooseCover(id, m.id));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const removeProgram = async () => {
    if (!program || !window.confirm(`Delete "${program.title}"? It disappears from the website and app.`)) return;
    try {
      await deleteProgram(id);
      router.push("/admin/programs");
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!program || !form) {
    return (
      <div className="p-6 text-white">
        {error ? <p className="text-sm text-red-300">{error}</p> : <Loader2 className="h-6 w-6 animate-spin text-zinc-500" />}
      </div>
    );
  }

  const isCover = (m: ProgramMedia) => !!program.cover_key && m.file_key === program.cover_key;

  const endDrag = () => {
    dragRef.current = null;
    setDragId(null);
    setOverId(null);
  };

  const grid = (list: ProgramMedia[], title: string) => (
    <section className="mt-8">
      <h2 className="mb-3 text-sm font-semibold text-zinc-300">
        {title} ({list.length})
      </h2>
      {list.length === 0 ? (
        <p className="text-sm text-zinc-500">None yet.</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
          {list.map((m, i) => (
            <div
              key={m.id}
              data-testid={`media-${m.id}`}
              draggable
              onDragStart={(e) => {
                dragRef.current = m.id;
                window.setTimeout(() => dragRef.current === m.id && setDragId(m.id), 0);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(m.id));
              }}
              onDragEnd={endDrag}
              onDragOver={(e) => {
                // Only a card from this same grid (photos with photos, videos with videos).
                const moving = dragRef.current;
                if (moving === null || !list.some((x) => x.id === moving)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                if (overId !== m.id) setOverId(m.id);
              }}
              onDrop={(e) => {
                const moving = dragRef.current;
                if (moving === null) return;
                e.preventDefault();
                const from = list.findIndex((x) => x.id === moving);
                endDrag();
                if (from >= 0) move(list, from, i);
              }}
              className={`cursor-grab overflow-hidden rounded-xl border bg-zinc-900 transition active:cursor-grabbing ${
                overId === m.id && dragId !== m.id ? "border-[#facc15] ring-2 ring-[#facc15]" : "border-white/10"
              } ${dragId === m.id ? "opacity-40" : ""}`}
            >
              <div className="relative aspect-square bg-zinc-800">
                {m.thumb_url && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={m.thumb_url} alt="" loading="lazy" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
                )}
                {m.kind === "VIDEO" && (
                  <span className="absolute inset-0 flex items-center justify-center">
                    <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/60">
                      <Play className="ml-0.5 h-5 w-5" fill="currentColor" />
                    </span>
                  </span>
                )}
                {isCover(m) && (
                  <span className="absolute left-1.5 top-1.5 rounded bg-[#facc15] px-1.5 py-px text-[10px] font-bold text-black">Cover</span>
                )}
              </div>
              {m.caption && <p className="truncate px-2 pt-1.5 text-[11px] text-zinc-400">{m.caption}</p>}
              <div className="flex flex-wrap gap-1 p-2">
                <button type="button" className={small} onClick={() => move(list, i, i - 1)} disabled={i === 0} aria-label="Move earlier">
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button type="button" className={small} onClick={() => move(list, i, i + 1)} disabled={i === list.length - 1} aria-label="Move later">
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button type="button" className={small} onClick={() => editCaption(m)} aria-label="Edit caption">
                  <Pencil className="h-3 w-3" />
                </button>
                {m.kind === "PHOTO" && !isCover(m) && (
                  <button type="button" className={small} onClick={() => makeCover(m)} aria-label="Use as cover">
                    <Star className="h-3 w-3" />
                  </button>
                )}
                <button type="button" className={`${small} text-red-300`} onClick={() => remove(m)} aria-label="Remove">
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  return (
    <div className="mx-auto max-w-6xl p-6 text-white">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <Link href="/admin/programs" className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-white">
          <ArrowLeft className="h-4 w-4" /> Programs
        </Link>
        <div className="flex gap-2">
          <a
            href={`/programs/${program.slug}`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 px-3 text-sm hover:bg-white/5"
          >
            <ExternalLink className="h-4 w-4" /> View page
          </a>
          <button type="button" onClick={removeProgram} className="inline-flex h-9 items-center gap-2 rounded-lg border border-red-500/30 px-3 text-sm text-red-300 hover:bg-red-500/10">
            <Trash2 className="h-4 w-4" /> Delete
          </button>
        </div>
      </div>

      {error && <p className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">{error}</p>}

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          className="space-y-4 rounded-2xl border border-white/10 bg-zinc-900/50 p-5"
        >
          <div>
            <label htmlFor="p-title" className={label}>Name</label>
            <input id="p-title" className={input} maxLength={150} value={form.title} onChange={(e) => set("title", e.target.value)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="p-date" className={label}>Date</label>
              <input id="p-date" type="date" className={input} value={form.event_date} onChange={(e) => set("event_date", e.target.value)} />
            </div>
            <div>
              <label htmlFor="p-place" className={label}>Place</label>
              <input id="p-place" className={input} maxLength={120} value={form.place} onChange={(e) => set("place", e.target.value)} />
            </div>
          </div>
          <div>
            <label htmlFor="p-summary" className={label}>Card text (on Home, up to 300 letters)</label>
            <textarea id="p-summary" rows={2} maxLength={300} className={area} value={form.summary} onChange={(e) => set("summary", e.target.value)} placeholder="Our students on stage at Kochi" />
            <p className="mt-1 text-right text-[11px] text-zinc-500">{form.summary.length}/300</p>
          </div>
          <div>
            <label htmlFor="p-desc" className={label}>Full write-up (on the program page)</label>
            <textarea id="p-desc" rows={6} maxLength={5000} className={area} value={form.description} onChange={(e) => set("description", e.target.value)} />
          </div>
          <div className="flex flex-wrap gap-6">
            <AdminSwitch checked={form.is_published} onChange={(v) => set("is_published", v)} text="Shown (everyone can see it)" />
            <AdminSwitch checked={form.show_on_home} onChange={(v) => set("show_on_home", v)} text="Card on Home" />
          </div>
          <div className="flex items-center gap-3">
            <button type="submit" disabled={saving} className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#facc15] px-5 text-sm font-semibold text-black disabled:opacity-50">
              {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save
            </button>
            {saved && <span className="text-sm text-emerald-300">Saved</span>}
          </div>
        </form>

        <div className="rounded-2xl border border-white/10 bg-zinc-900/50 p-5">
          <p className={label}>Cover photo</p>
          <div className="relative aspect-[16/10] overflow-hidden rounded-xl bg-zinc-800">
            {program.cover_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={program.cover_url} alt="" className="absolute inset-0 h-full w-full object-cover" />
            ) : (
              <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-xs text-zinc-500">
                The first photo you add becomes the cover. You can choose another one.
              </p>
            )}
          </div>
          <input
            ref={coverInput}
            type="file"
            accept={PHOTO_ACCEPT}
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) save(f);
            }}
          />
          <button type="button" onClick={() => coverInput.current?.click()} disabled={saving} className="mt-3 inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 px-3 text-sm hover:bg-white/5 disabled:opacity-50">
            <ImagePlus className="h-4 w-4" /> Upload a cover
          </button>
          <p className="mt-2 text-xs text-zinc-500">Or press the star on any photo below.</p>
        </div>
      </div>

      <div
        onDragOver={(e) => {
          if (dragRef.current !== null) return; // a photo being moved, not files
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          if (dragRef.current !== null) return;
          e.preventDefault();
          setDragging(false);
          addFiles(e.dataTransfer.files);
        }}
        className={`mt-8 rounded-2xl border-2 border-dashed p-8 text-center transition-colors ${
          dragging ? "border-[#facc15] bg-[#facc15]/5" : "border-white/15"
        }`}
      >
        <Upload className="mx-auto h-8 w-8 text-zinc-500" />
        <p className="mt-2 text-sm text-zinc-300">Drop photos and videos here, many at once</p>
        <p className="mt-1 text-xs text-zinc-500">Photos: JPG, PNG, WebP up to 40 MB. Videos: MP4, MOV, M4V, WebM up to 1 GB.</p>
        <input
          ref={filesInput}
          type="file"
          multiple
          accept={`${PHOTO_ACCEPT},${VIDEO_ACCEPT}`}
          className="hidden"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <button type="button" onClick={() => filesInput.current?.click()} className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-white px-5 text-sm font-semibold text-black">
          Choose files
        </button>
      </div>

      {queue.length > 0 && (
        <ul className="mt-4 space-y-1.5" aria-label="Uploads">
          {queue.map((q) => (
            <li key={q.key} className="rounded-lg border border-white/10 bg-zinc-900/60 px-3 py-2 text-xs">
              <div className="flex items-center justify-between gap-3">
                <span className="truncate text-zinc-300">{q.name}</span>
                <span
                  className={
                    q.state === "failed" ? "text-red-300" : q.state === "done" ? "text-emerald-300" : "text-zinc-400"
                  }
                >
                  {q.state === "waiting" ? "Waiting" : q.state === "sending" ? `${Math.round(q.share * 100)}%` : q.state === "done" ? "Added" : "Failed"}
                </span>
              </div>
              {q.state === "sending" && (
                <div className="mt-1.5 h-1 overflow-hidden rounded bg-zinc-800">
                  <div className="h-full bg-[#facc15]" style={{ width: `${Math.round(q.share * 100)}%` }} />
                </div>
              )}
              {q.message && <p className="mt-1 text-red-300">{q.message}</p>}
            </li>
          ))}
        </ul>
      )}
      {busy && <p className="mt-2 text-xs text-amber-300">Keep this page open until the uploads finish.</p>}

      {grid(program.photos, "Photos")}
      {grid(program.videos, "Videos")}
      {media.length > 0 && <p className="mt-6 text-xs text-zinc-500">Drag a photo or video onto another one to put it in that place, or use the arrows. Removing hides it; the file is kept.</p>}
    </div>
  );
}
