"use client";

import { use, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Image as ImageIcon,
  ImagePlus,
  Loader2,
  Pencil,
  Play,
  Plus,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  PHOTO_ACCEPT,
  VIDEO_ACCEPT,
  addSection,
  chooseCover,
  deleteMedia,
  deleteProgram,
  fetchAdminProgram,
  fileKind,
  groupPhotos,
  moveTo,
  moveToSection,
  orderSections,
  posterFromPhoto,
  removeSection,
  renameSection,
  reorderMedia,
  saveProgram,
  setCaption,
  uploadPhoto,
  uploadPoster,
  uploadVideo,
  type AdminProgram,
  type ProgramForm,
  type ProgramMedia,
  type ProgramSection,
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
  const pending = useRef<{ key: string; file: File; section: number | null }[]>([]);
  // Photo sections: where new photos go, ticked photos, the new-section box.
  const [uploadSection, setUploadSection] = useState<number | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [moveTarget, setMoveTarget] = useState("");
  const [newSection, setNewSection] = useState("");
  const [sectionBusy, setSectionBusy] = useState(false);
  const [posterFor, setPosterFor] = useState<ProgramMedia | null>(null);
  const posterInput = useRef<HTMLInputElement>(null);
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
      const { key, file, section } = pending.current.shift()!;
      const kind = fileKind(file);
      if ("problem" in kind) {
        update(key, { state: "failed", message: kind.problem });
        continue;
      }
      update(key, { state: "sending" });
      try {
        const onProgress = (share: number) => update(key, { share });
        const added = kind.kind === "PHOTO" ? await uploadPhoto(id, file, onProgress, section) : await uploadVideo(id, file, onProgress);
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
    const jobs = list.map((file, i) => ({ key: `${stamp}-${i}-${file.name}`, file, section: uploadSection }));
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
    // `list` may be one section's photos: put the moved ones back into the same places.
    const inList = new Set(list.map((m) => m.id));
    const queue = [...next];
    const merge = (all: ProgramMedia[]) => all.map((m) => (inList.has(m.id) ? queue.shift()! : m));
    const isPhoto = list[0].kind === "PHOTO";
    const photos = isPhoto ? merge(program.photos) : program.photos;
    const videos = isPhoto ? program.videos : merge(program.videos);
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

  // ---- sections ----
  const sectionCall = async (call: () => Promise<AdminProgram>) => {
    setSectionBusy(true);
    setError("");
    try {
      setProgram(await call());
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setSectionBusy(false);
    }
  };

  const createSection = async () => {
    const name = newSection.trim();
    if (!name) return;
    if (await sectionCall(() => addSection(id, name))) setNewSection("");
  };

  const editSection = (s: ProgramSection) => {
    const name = window.prompt("Section name", s.name);
    if (name === null || !name.trim() || name.trim() === s.name) return;
    sectionCall(() => renameSection(id, s.id, name.trim()));
  };

  const dropSection = (s: ProgramSection) => {
    if (!window.confirm(`Remove the section "${s.name}"? Its photos stay in the program, without a section.`)) return;
    if (uploadSection === s.id) setUploadSection(null);
    sectionCall(() => removeSection(id, s.id));
  };

  const shiftSection = (index: number, step: number) => {
    const list = program?.sections || [];
    const next = moveTo(list, index, index + step);
    if (next === list) return;
    sectionCall(() => orderSections(id, next.map((s) => s.id)));
  };

  const toggle = (mid: number) => setSelected((sel) => (sel.includes(mid) ? sel.filter((x) => x !== mid) : [...sel, mid]));

  const moveSelected = async () => {
    if (!selected.length || moveTarget === "") return;
    const target = moveTarget === "none" ? null : Number(moveTarget);
    if (await sectionCall(() => moveToSection(id, selected, target))) {
      setSelected([]);
      setMoveTarget("");
    }
  };

  // ---- video pictures ----
  const setPicture = async (call: () => Promise<ProgramMedia>) => {
    try {
      const fresh = await call();
      setProgram((p) => (p ? { ...p, videos: p.videos.map((v) => (v.id === fresh.id ? { ...v, ...fresh } : v)) } : p));
      setPosterFor(null);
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

  const sections = program.sections || [];
  const groups = groupPhotos(program.photos, sections);
  const sectionOptions = (
    <>
      <option value="none">No section</option>
      {sections.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </>
  );

  const grid = (list: ProgramMedia[], title: string, sub = false) => (
    <section className={sub ? "mt-5" : "mt-8"}>
      <h2 className={`mb-3 font-semibold ${sub ? "text-[13px] text-[#facc15]" : "text-sm text-zinc-300"}`}>
        {title} ({list.length})
      </h2>
      {list.length === 0 ? (
        <p className="text-sm text-zinc-500">{sub ? "No photos in this section yet." : "None yet."}</p>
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
                (overId === m.id && dragId !== m.id) || selected.includes(m.id) ? "border-[#facc15] ring-2 ring-[#facc15]" : "border-white/10"
              } ${dragId === m.id ? "opacity-40" : ""}`}
            >
              <div className="relative aspect-square bg-zinc-800">
                {m.thumb_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={m.thumb_url} alt="" loading="lazy" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
                ) : (
                  m.kind === "VIDEO" &&
                  m.url && (
                    <video src={`${m.url}#t=0.5`} preload="metadata" muted playsInline aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full object-cover" />
                  )
                )}
                {m.kind === "PHOTO" && (
                  <button
                    type="button"
                    onClick={() => toggle(m.id)}
                    aria-label={selected.includes(m.id) ? "Unselect photo" : "Select photo"}
                    aria-pressed={selected.includes(m.id)}
                    className={`absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-md border ${
                      selected.includes(m.id) ? "border-[#facc15] bg-[#facc15] text-black" : "border-white/60 bg-black/40 text-transparent hover:text-white/70"
                    }`}
                  >
                    <Check className="h-4 w-4" strokeWidth={3} />
                  </button>
                )}
                {m.kind === "VIDEO" && !m.thumb_url && (
                  <span className="absolute bottom-1.5 left-1.5 rounded bg-red-500/80 px-1.5 py-px text-[10px] font-semibold text-white">No picture</span>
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
                {m.kind === "VIDEO" && (
                  <button type="button" className={small} onClick={() => setPosterFor(m)} aria-label="Choose the video picture">
                    <ImageIcon className="h-3 w-3" /> Picture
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

      <section className="mt-8 rounded-2xl border border-white/10 bg-zinc-900/50 p-5" aria-label="Photo sections">
        <h2 className="text-sm font-semibold text-zinc-200">Photo sections</h2>
        <p className="mt-1 text-xs text-zinc-500">
          Group the photos, for example “Chilanka Pooja” or “On stage”. People see a button for each section. Videos are one list.
        </p>
        {sections.length > 0 && (
          <ul className="mt-4 flex flex-wrap gap-2">
            {sections.map((s, i) => (
              <li key={s.id} className="flex items-center gap-1 rounded-xl border border-white/10 bg-zinc-950 py-1 pl-3 pr-1 text-sm">
                <span className="mr-1">{s.name}</span>
                <span className="mr-1 text-xs text-zinc-500">{program.photos.filter((p) => p.section === s.id).length}</span>
                <button type="button" className={small} disabled={sectionBusy || i === 0} onClick={() => shiftSection(i, -1)} aria-label={`Move ${s.name} earlier`}>
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <button type="button" className={small} disabled={sectionBusy || i === sections.length - 1} onClick={() => shiftSection(i, 1)} aria-label={`Move ${s.name} later`}>
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
                <button type="button" className={small} disabled={sectionBusy} onClick={() => editSection(s)} aria-label={`Rename ${s.name}`}>
                  <Pencil className="h-3 w-3" />
                </button>
                <button type="button" className={`${small} text-red-300`} disabled={sectionBusy} onClick={() => dropSection(s)} aria-label={`Remove ${s.name}`}>
                  <Trash2 className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <form
          className="mt-4 flex max-w-md gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            createSection();
          }}
        >
          <input
            aria-label="New section name"
            className={input}
            maxLength={80}
            placeholder="New section, e.g. Chilanka Pooja"
            value={newSection}
            onChange={(e) => setNewSection(e.target.value)}
          />
          <button type="submit" disabled={sectionBusy || !newSection.trim()} className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-white px-4 text-sm font-semibold text-black disabled:opacity-40">
            <Plus className="h-4 w-4" /> Add
          </button>
        </form>
      </section>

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
        {sections.length > 0 && (
          <label className="mt-4 inline-flex items-center gap-2 text-sm text-zinc-300">
            New photos go to
            <select
              aria-label="Section for new photos"
              className="h-9 rounded-lg border border-white/10 bg-zinc-950 px-2 text-sm text-white"
              value={uploadSection ?? "none"}
              onChange={(e) => setUploadSection(e.target.value === "none" ? null : Number(e.target.value))}
            >
              {sectionOptions}
            </select>
          </label>
        )}
        <div>
          <button type="button" onClick={() => filesInput.current?.click()} className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-white px-5 text-sm font-semibold text-black">
            Choose files
          </button>
        </div>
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

      {sections.length === 0 ? (
        grid(program.photos, "Photos")
      ) : (
        <section className="mt-8">
          <h2 className="text-sm font-semibold text-zinc-300">Photos ({program.photos.length})</h2>
          <p className="mt-1 text-xs text-zinc-500">Tick photos, then choose a section at the bottom to move them.</p>
          {groups.map((g) => (
            <div key={g.key}>{grid(g.items, g.section?.name || "No section", true)}</div>
          ))}
        </section>
      )}
      {grid(program.videos, "Videos")}
      {media.length > 0 && <p className="mt-6 text-xs text-zinc-500">Drag a photo or video onto another one to put it in that place, or use the arrows. Removing hides it; the file is kept.</p>}

      {selected.length > 0 && (
        <div className="sticky bottom-4 z-20 mt-6 flex flex-wrap items-center gap-3 rounded-2xl border border-[#facc15]/40 bg-zinc-900 px-4 py-3 shadow-xl" role="region" aria-label="Selected photos">
          <span className="text-sm font-semibold">{selected.length} selected</span>
          <select
            aria-label="Move selected photos to"
            className="h-9 rounded-lg border border-white/10 bg-zinc-950 px-2 text-sm text-white"
            value={moveTarget}
            onChange={(e) => setMoveTarget(e.target.value)}
          >
            <option value="" disabled>
              Move to…
            </option>
            {sectionOptions}
          </select>
          <button type="button" onClick={moveSelected} disabled={sectionBusy || moveTarget === ""} className="h-9 rounded-lg bg-[#facc15] px-4 text-sm font-semibold text-black disabled:opacity-40">
            Move
          </button>
          <button type="button" onClick={() => setSelected([])} className="h-9 rounded-lg border border-white/10 px-3 text-sm text-zinc-300 hover:bg-white/5">
            Clear
          </button>
          {sections.length === 0 && <span className="text-xs text-zinc-500">Add a section above first.</span>}
        </div>
      )}

      {posterFor && (
        <div role="dialog" aria-modal="true" aria-label="Video picture" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="max-h-[85vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-white/10 bg-zinc-900 p-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-base font-semibold">Picture for this video</h2>
                <p className="mt-1 text-xs text-zinc-500">People see it before they press play. Pick one of the photos, or upload a picture.</p>
              </div>
              <button type="button" onClick={() => setPosterFor(null)} aria-label="Close" className="rounded-lg p-1.5 hover:bg-white/10">
                <X className="h-5 w-5" />
              </button>
            </div>
            <input
              ref={posterInput}
              type="file"
              accept={PHOTO_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f && posterFor) setPicture(() => uploadPoster(id, posterFor.id, f));
              }}
            />
            <button type="button" onClick={() => posterInput.current?.click()} className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg border border-white/10 px-3 text-sm hover:bg-white/5">
              <ImagePlus className="h-4 w-4" /> Upload a picture
            </button>
            {program.photos.length > 0 ? (
              <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-5">
                {program.photos.map((ph, i) => (
                  <button
                    key={ph.id}
                    type="button"
                    onClick={() => setPicture(() => posterFromPhoto(id, posterFor.id, ph.id))}
                    aria-label={`Use photo ${i + 1}`}
                    className="relative aspect-square overflow-hidden rounded-lg border border-white/10 hover:border-[#facc15]"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={ph.thumb_url || ph.url || ""} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-4 text-sm text-zinc-500">This program has no photos yet.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
