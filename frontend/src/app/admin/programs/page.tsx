"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CalendarDays, ExternalLink, Loader2, Plus, X } from "lucide-react";
import {
  fetchAdminPrograms,
  programCounts,
  programWhenWhere,
  saveProgram,
  setProgramFlags,
  type AdminProgramCard,
} from "@/lib/programsApi";
import AdminSwitch from "@/components/programs/AdminSwitch";

const input =
  "w-full px-3 h-10 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#facc15]/60";
const label = "block text-[13px] font-medium text-zinc-300 mb-1.5";

function NewProgram({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [place, setPlace] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError("Give the program a name.");
    setSaving(true);
    setError("");
    try {
      const p = await saveProgram(null, { title: title.trim(), event_date: date, place: place.trim() });
      router.push(`/admin/programs/${p.id}`);
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <form onSubmit={create} className="mb-6 rounded-2xl border border-white/10 bg-zinc-900/60 p-5">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="font-semibold text-white">New program</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-zinc-400 hover:bg-white/5">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-3">
          <label htmlFor="np-title" className={label}>Name</label>
          <input id="np-title" className={input} value={title} maxLength={150} onChange={(e) => setTitle(e.target.value)} placeholder="Natya Annual Day 2026" />
        </div>
        <div>
          <label htmlFor="np-date" className={label}>Date</label>
          <input id="np-date" type="date" className={input} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="np-place" className={label}>Place</label>
          <input id="np-place" className={input} value={place} maxLength={120} onChange={(e) => setPlace(e.target.value)} placeholder="Kochi" />
        </div>
      </div>
      {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
      <p className="mt-3 text-xs text-zinc-500">It stays hidden until you switch on Shown. Next you add the text, cover, photos and videos.</p>
      <button
        type="submit"
        disabled={saving}
        className="mt-4 inline-flex h-10 items-center gap-2 rounded-xl bg-[#facc15] px-5 text-sm font-semibold text-black disabled:opacity-50"
      >
        {saving && <Loader2 className="h-4 w-4 animate-spin" />} Create and add photos
      </button>
    </form>
  );
}

export default function AdminProgramsPage() {
  const [programs, setPrograms] = useState<AdminProgramCard[] | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    fetchAdminPrograms()
      .then((d) => setPrograms(d.results))
      .catch((e: Error) => setError(e.message));
  }, []);

  const flag = async (p: AdminProgramCard, change: Partial<Pick<AdminProgramCard, "is_published" | "show_on_home">>) => {
    setPrograms((list) => list?.map((x) => (x.id === p.id ? { ...x, ...change } : x)) ?? null);
    try {
      await setProgramFlags(p.id, change);
    } catch (e) {
      setPrograms((list) => list?.map((x) => (x.id === p.id ? p : x)) ?? null);
      setError((e as Error).message);
    }
  };

  return (
    <div className="mx-auto max-w-5xl p-6 text-white">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-semibold">
            <CalendarDays className="h-6 w-6 text-[#facc15]" /> Programs
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Events with photos and videos. Shown programs appear on the website and app Home, for everyone.
          </p>
        </div>
        <div className="flex gap-2">
          <a href="/programs" target="_blank" rel="noreferrer" className="inline-flex h-10 items-center gap-2 rounded-xl border border-white/10 px-4 text-sm hover:bg-white/5">
            <ExternalLink className="h-4 w-4" /> Open on website
          </a>
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-[#facc15] px-4 text-sm font-semibold text-black"
          >
            <Plus className="h-4 w-4" /> New program
          </button>
        </div>
      </div>

      {adding && <NewProgram onClose={() => setAdding(false)} />}
      {error && <p className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-200">{error}</p>}

      {programs === null ? (
        !error && (
          <div className="flex justify-center py-16 text-zinc-500" role="status">
            <Loader2 className="h-6 w-6 animate-spin" />
          </div>
        )
      ) : programs.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-white/15 px-6 py-14 text-center text-sm text-zinc-500">
          No programs yet. Click New program to add the first one.
        </p>
      ) : (
        <ul className="space-y-3">
          {programs.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-4 rounded-2xl border border-white/10 bg-zinc-900/50 p-3">
              <div className="relative h-20 w-32 shrink-0 overflow-hidden rounded-xl bg-zinc-800">
                {p.cover_url && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.cover_url} alt="" className="absolute inset-0 h-full w-full object-cover" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{p.title}</p>
                <p className="mt-0.5 text-xs text-zinc-400">{programWhenWhere(p) || "No date yet"}</p>
                <p className="mt-0.5 text-xs text-zinc-500">{programCounts(p) || "No photos or videos yet"}</p>
              </div>
              <div className="flex flex-col gap-2">
                <AdminSwitch checked={p.is_published} onChange={(v) => flag(p, { is_published: v })} text="Shown" />
                <AdminSwitch checked={p.show_on_home} onChange={(v) => flag(p, { show_on_home: v })} text="On Home" />
              </div>
              <Link
                href={`/admin/programs/${p.id}`}
                className="inline-flex h-9 items-center rounded-lg border border-white/10 px-4 text-sm hover:bg-white/5"
              >
                Open
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
