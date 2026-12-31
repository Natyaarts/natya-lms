"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ArrowLeft, ChevronLeft, ChevronRight, Images, Loader2, Play, Share2, X } from "lucide-react";
import { useForceDarkTheme } from "@/components/theme/ThemeToggle";
import {
  ProgramNotFound,
  fetchProgram,
  groupPhotos,
  programWhenWhere,
  type Program,
  type ProgramMedia,
} from "@/lib/programsApi";

type Tab = "PHOTOS" | "VIDEOS";
/** Which photos: all, one section's, or the ones in no section ("Other"). */
type PhotoPick = "ALL" | string;

/** Full-screen photo viewer: arrows, keyboard and swipe move between photos. */
function PhotoViewer({ photos, start, onClose }: { photos: ProgramMedia[]; start: number; onClose: () => void }) {
  const [index, setIndex] = useState(start);
  const touchX = useRef<number | null>(null);
  const photo = photos[index];
  const go = useCallback((step: number) => setIndex((i) => (i + step + photos.length) % photos.length), [photos.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [go, onClose]);

  // Load the next and previous photos early so moving is instant.
  useEffect(() => {
    [index + 1, index - 1].forEach((i) => {
      const p = photos[(i + photos.length) % photos.length];
      if (p?.url) new window.Image().src = p.url;
    });
  }, [index, photos]);

  if (!photo) return null;
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Photo"
      className="fixed inset-0 z-[100] flex flex-col bg-black/95 text-white"
      onTouchStart={(e) => (touchX.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (touchX.current === null) return;
        const dx = e.changedTouches[0].clientX - touchX.current;
        touchX.current = null;
        if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
      }}
    >
      <div className="flex items-center justify-between px-4 py-3">
        <span className="text-sm text-zinc-400">
          {index + 1} / {photos.length}
        </span>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-2 hover:bg-white/10">
          <X className="h-6 w-6" />
        </button>
      </div>
      <div className="relative flex flex-1 items-center justify-center overflow-hidden px-2">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img key={photo.id} src={photo.url || photo.thumb_url || ""} alt={photo.caption || ""} className="max-h-full max-w-full object-contain" />
        {photos.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => go(-1)}
              aria-label="Previous photo"
              className="absolute left-3 hidden h-12 w-12 items-center justify-center rounded-full bg-black/50 hover:bg-black/70 sm:flex"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
            <button
              type="button"
              onClick={() => go(1)}
              aria-label="Next photo"
              className="absolute right-3 hidden h-12 w-12 items-center justify-center rounded-full bg-black/50 hover:bg-black/70 sm:flex"
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          </>
        )}
      </div>
      <p className="min-h-[3rem] px-6 py-3 text-center text-sm text-zinc-300">{photo.caption}</p>
    </div>,
    document.body,
  );
}

function VideoPlayer({ video, onClose }: { video: ProgramMedia; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Video" className="fixed inset-0 z-[100] flex flex-col bg-black/95 text-white">
      <div className="flex justify-end px-4 py-3">
        <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-2 hover:bg-white/10">
          <X className="h-6 w-6" />
        </button>
      </div>
      <div className="flex flex-1 items-center justify-center px-2 pb-4">
        <video
          src={video.url || ""}
          poster={video.thumb_url || undefined}
          controls
          autoPlay
          playsInline
          className="max-h-full max-w-full rounded-lg"
        />
      </div>
      {video.caption && <p className="px-6 pb-6 text-center text-sm text-zinc-300">{video.caption}</p>}
    </div>,
    document.body,
  );
}

export default function ProgramView({ slug }: { slug: string }) {
  useForceDarkTheme();
  const [program, setProgram] = useState<Program | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("PHOTOS");
  const [pick, setPick] = useState<PhotoPick>("ALL");
  const [photoAt, setPhotoAt] = useState<number | null>(null);
  const [video, setVideo] = useState<ProgramMedia | null>(null);
  const [toast, setToast] = useState("");

  useEffect(() => {
    fetchProgram(slug)
      .then((p) => {
        setProgram(p);
        if (!p.photos.length && p.videos.length) setTab("VIDEOS");
      })
      .catch((e: Error) => setError(e instanceof ProgramNotFound ? "notfound" : e.message));
  }, [slug]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 2500);
    return () => window.clearTimeout(t);
  }, [toast]);

  const share = async () => {
    if (!program) return;
    const url = `${window.location.origin}/programs/${program.slug}`;
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
    if (nav.share) {
      await nav.share({ title: program.title, url }).catch(() => {});
      return;
    }
    try {
      await navigator.clipboard.writeText(url);
      setToast("Link copied");
    } catch {
      setToast(url);
    }
  };

  if (error) {
    return (
      <main className="mx-auto max-w-3xl px-6 pb-24 pt-32 text-center text-white">
        <h1 className="text-2xl font-semibold">{error === "notfound" ? "This program is not available" : "Could not load the program"}</h1>
        {error !== "notfound" && <p className="mt-2 text-sm text-zinc-400">{error}</p>}
        <Link href="/programs" className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold text-[#facc15]">
          <ArrowLeft className="h-4 w-4" /> All programs
        </Link>
      </main>
    );
  }
  if (!program) {
    return (
      <main className="flex min-h-screen items-center justify-center pt-20 text-zinc-500" role="status">
        <Loader2 className="h-6 w-6 animate-spin" />
        <span className="sr-only">Loading the program</span>
      </main>
    );
  }

  const whenWhere = programWhenWhere(program);
  const groups = groupPhotos(program.photos, program.sections).filter((g) => g.items.length);
  const sectioned = groups.some((g) => g.section);
  const shownPhotos = pick === "ALL" ? program.photos : groups.find((g) => g.key === pick)?.items || program.photos;
  const items = tab === "PHOTOS" ? program.photos : program.videos;

  return (
    <main className="pb-24 text-white">
      <div className="relative h-[55vh] min-h-[320px] w-full overflow-hidden bg-zinc-950 pt-20">
        {program.cover_url && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={program.cover_url} alt="" className="absolute inset-0 h-full w-full object-cover" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-black/10" />
        <div className="absolute inset-x-0 bottom-0 mx-auto max-w-6xl px-6 pb-8">
          <Link href="/programs" className="mb-4 inline-flex items-center gap-1.5 text-sm text-zinc-300 hover:text-white">
            <ArrowLeft className="h-4 w-4" /> All programs
          </Link>
          {whenWhere && <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#facc15]">{whenWhere}</p>}
          <h1 className="mt-2 text-3xl font-bold tracking-tight md:text-5xl">{program.title}</h1>
        </div>
      </div>

      <div className="mx-auto max-w-6xl px-6">
        <div className="mt-6 flex flex-wrap items-start justify-between gap-4">
          {program.description || program.summary ? (
            <p className="max-w-3xl whitespace-pre-line leading-relaxed text-zinc-300">{program.description || program.summary}</p>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={share}
            className="inline-flex items-center gap-2 rounded-full border border-white/15 px-4 py-2 text-sm hover:bg-white/5"
          >
            <Share2 className="h-4 w-4" /> Share
          </button>
        </div>

        <div role="tablist" aria-label="Photos and videos" className="mt-10 flex gap-2 border-b border-white/10">
          {(
            [
              ["PHOTOS", `Photos ${program.photos.length}`],
              ["VIDEOS", `Videos ${program.videos.length}`],
            ] as const
          ).map(([key, text]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={`-mb-px border-b-2 px-4 py-3 text-sm font-semibold ${
                tab === key ? "border-[#facc15] text-white" : "border-transparent text-zinc-500 hover:text-zinc-300"
              }`}
            >
              {text}
            </button>
          ))}
        </div>

        {items.length === 0 ? (
          <p className="py-16 text-center text-zinc-500">
            <Images className="mx-auto mb-3 h-8 w-8" />
            {tab === "PHOTOS" ? "Photos will appear here soon." : "Videos will appear here soon."}
          </p>
        ) : tab === "PHOTOS" ? (
          <>
          {sectioned && (
            <div className="-mx-6 mt-5 flex gap-2 overflow-x-auto px-6 pb-1" aria-label="Photo sections">
              {[{ key: "ALL", name: "All", count: program.photos.length }, ...groups.map((g) => ({ key: g.key, name: g.section?.name || "Other", count: g.items.length }))].map((c) => (
                <button
                  key={c.key}
                  type="button"
                  aria-pressed={pick === c.key}
                  onClick={() => setPick(c.key)}
                  className={`shrink-0 rounded-full border px-4 py-1.5 text-sm font-medium transition-colors ${
                    pick === c.key ? "border-[#facc15] bg-[#facc15] text-black" : "border-white/15 text-zinc-300 hover:bg-white/5"
                  }`}
                >
                  {c.name} <span className={pick === c.key ? "text-black/60" : "text-zinc-500"}>{c.count}</span>
                </button>
              ))}
            </div>
          )}
          <div className="mt-6 grid grid-cols-3 gap-1 sm:grid-cols-4 sm:gap-2 lg:grid-cols-5">
            {shownPhotos.map((p, i) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setPhotoAt(i)}
                aria-label={p.caption || `Photo ${i + 1}`}
                className="relative aspect-square overflow-hidden rounded-md bg-zinc-900"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={p.thumb_url || p.url || ""} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover transition-transform hover:scale-105" />
              </button>
            ))}
          </div>
          </>
        ) : (
          <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {program.videos.map((v, i) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setVideo(v)}
                aria-label={v.caption ? `Play: ${v.caption}` : `Play video ${i + 1}`}
                className="group text-left"
              >
                <span className="relative block aspect-[9/16] overflow-hidden rounded-xl bg-zinc-900">
                  {v.thumb_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={v.thumb_url} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover" />
                  ) : (
                    v.url && (
                      // No picture saved: the browser shows a frame from the video itself.
                      <video
                        src={`${v.url}#t=0.5`}
                        preload="metadata"
                        muted
                        playsInline
                        aria-hidden="true"
                        tabIndex={-1}
                        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                      />
                    )
                  )}
                  <span className="absolute inset-0 flex items-center justify-center">
                    <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/55 backdrop-blur-sm transition-colors group-hover:bg-[#facc15] group-hover:text-black">
                      <Play className="ml-1 h-6 w-6" fill="currentColor" />
                    </span>
                  </span>
                </span>
                {v.caption && <span className="mt-2 block line-clamp-2 text-sm text-zinc-300">{v.caption}</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      {photoAt !== null && <PhotoViewer photos={shownPhotos} start={photoAt} onClose={() => setPhotoAt(null)} />}
      {video && <VideoPlayer video={video} onClose={() => setVideo(null)} />}
      {toast && (
        <div role="status" className="fixed bottom-6 left-1/2 z-[110] -translate-x-1/2 rounded-full bg-zinc-800 px-4 py-2 text-sm text-white">
          {toast}
        </div>
      )}
    </main>
  );
}
