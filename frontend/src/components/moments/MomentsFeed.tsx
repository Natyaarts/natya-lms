"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  ChevronDown,
  ChevronUp,
  Heart,
  Loader2,
  MessageCircle,
  MessageCircleOff,
  Play,
  Share2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useForceDarkTheme } from "@/components/theme/ThemeToggle";
import {
  SignInRequired,
  compactCount,
  fetchMoment,
  fetchMoments,
  markWatched,
  setLiked,
  type Moment,
} from "@/lib/momentsApi";
import MomentComments from "./MomentComments";
import SignInPrompt from "./SignInPrompt";

const PAGE = 8;
// Playing this long counts as watched (it then comes after unwatched videos next time).
const WATCHED_AFTER_MS = 3000;

type SlideProps = {
  moment: Moment;
  active: boolean;
  muted: boolean;
  onToggleMute: () => void;
  onLike: () => void;
  onComments: () => void;
  onShare: () => void;
  onVideoError: () => void;
  onWatched: () => void;
};

function ActionButton({
  label,
  count,
  onClick,
  children,
  pressed,
}: {
  label: string;
  count?: string;
  onClick: () => void;
  children: React.ReactNode;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
      className="flex flex-col items-center gap-1 text-white"
    >
      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-black/40 backdrop-blur-sm transition-colors hover:bg-black/60">
        {children}
      </span>
      {count !== undefined && <span className="text-xs font-semibold drop-shadow">{count}</span>}
    </button>
  );
}

function MomentSlide({
  moment,
  active,
  muted,
  onToggleMute,
  onLike,
  onComments,
  onShare,
  onVideoError,
  onWatched,
}: SlideProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const onWatchedRef = useRef(onWatched);
  useEffect(() => {
    onWatchedRef.current = onWatched;
  });

  // On screen and playing for a few seconds: watched.
  useEffect(() => {
    if (!active || paused || !moment.video_url) return;
    const t = window.setTimeout(() => onWatchedRef.current(), WATCHED_AFTER_MS);
    return () => window.clearTimeout(t);
  }, [active, paused, moment.video_url]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (active) {
      v.play().catch(() => setPaused(true)); // the browser may block autoplay until a tap
    } else {
      v.pause();
    }
  }, [active, moment.video_url]);

  const togglePlay = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  return (
    <section
      data-moment-id={moment.id}
      className="relative flex h-full items-center justify-center sm:py-4"
      aria-label={moment.title || "Natya TV video"}
    >
      <div className="relative h-full w-full overflow-hidden bg-zinc-950 sm:aspect-[9/16] sm:w-auto sm:rounded-2xl sm:border sm:border-white/10">
        {moment.video_url ? (
          <video
            ref={video}
            src={moment.video_url}
            className="absolute inset-0 h-full w-full object-cover"
            playsInline
            loop
            muted={muted}
            preload={active ? "auto" : "metadata"}
            onClick={togglePlay}
            onPlay={() => setPaused(false)}
            onPause={() => setPaused(true)}
            onError={onVideoError}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-zinc-500">Video unavailable</div>
        )}

        {paused && active && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label="Play"
            className="absolute left-1/2 top-1/2 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white backdrop-blur-sm"
          >
            <Play className="ml-1 h-7 w-7" fill="currentColor" />
          </button>
        )}

        <button
          type="button"
          onClick={onToggleMute}
          aria-label={muted ? "Turn sound on" : "Turn sound off"}
          className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-black/40 text-white backdrop-blur-sm hover:bg-black/60"
        >
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        </button>

        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />

        <div className="absolute bottom-0 left-0 right-16 p-4 pb-6 text-white">
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#facc15]">Natya TV</p>
          {moment.title && <h2 className="mt-1 text-base font-semibold leading-snug drop-shadow">{moment.title}</h2>}
          {moment.caption && (
            <button
              type="button"
              onClick={() => setExpanded((x) => !x)}
              className={`mt-1 block text-left text-sm text-zinc-200 drop-shadow ${expanded ? "" : "line-clamp-2"}`}
            >
              {moment.caption}
            </button>
          )}
        </div>

        <div className="absolute bottom-6 right-3 flex flex-col items-center gap-4">
          <ActionButton
            label={moment.liked ? "Unlike" : "Like"}
            count={compactCount(moment.like_count)}
            onClick={onLike}
            pressed={moment.liked}
          >
            <Heart className={`h-5 w-5 ${moment.liked ? "fill-red-500 text-red-500" : ""}`} />
          </ActionButton>
          <ActionButton
            label={moment.comments_enabled ? "Comments" : "Comments are off"}
            count={moment.comments_enabled ? compactCount(moment.comment_count) : undefined}
            onClick={onComments}
          >
            {moment.comments_enabled ? <MessageCircle className="h-5 w-5" /> : <MessageCircleOff className="h-5 w-5" />}
          </ActionButton>
          <ActionButton label="Share" onClick={onShare}>
            <Share2 className="h-5 w-5" />
          </ActionButton>
        </div>
      </div>
    </section>
  );
}

export default function MomentsFeed() {
  useForceDarkTheme();
  const { isAuthenticated } = useAuth();
  const params = useSearchParams();
  // Read once: the address bar follows the video on screen (replaceState below).
  const [startId] = useState(() => Number(params.get("m")) || null);

  const [moments, setMoments] = useState<Moment[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [muted, setMuted] = useState(true);
  const [commentsFor, setCommentsFor] = useState<Moment | null>(null);
  const [signInNext, setSignInNext] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const scroller = useRef<HTMLDivElement>(null);
  const loadingMore = useRef(false);
  const refreshed = useRef(new Set<number>());
  const watched = useRef(new Set<number>());
  // When this feed opened: the same shuffle for every page (see fetchMoments).
  const [seed] = useState(() => Math.floor(Date.now() / 1000));

  const fetchFirst = useCallback(async () => {
    const [first, page] = await Promise.all([
      startId ? fetchMoment(startId).catch(() => null) : Promise.resolve(null),
      fetchMoments(0, PAGE, seed),
    ]);
    const rest = page.results.filter((m) => m.id !== first?.id);
    return { list: first ? [first, ...rest] : rest, next: page.next_offset };
  }, [startId, seed]);

  const applyFirst = useCallback(
    (p: Promise<{ list: Moment[]; next: number | null }>) =>
      p
        .then(({ list, next }) => {
          setMoments(list);
          setNextOffset(next);
        })
        .catch((e: Error) => setError(e.message))
        .finally(() => setLoading(false)),
    [],
  );

  useEffect(() => {
    applyFirst(fetchFirst());
  }, [applyFirst, fetchFirst]);

  const retry = () => {
    setLoading(true);
    setError("");
    applyFirst(fetchFirst());
  };

  const loadMore = useCallback(async () => {
    if (nextOffset === null || loadingMore.current) return;
    loadingMore.current = true;
    try {
      const page = await fetchMoments(nextOffset, PAGE, seed);
      setMoments((list) => [...list, ...page.results.filter((m) => !list.some((x) => x.id === m.id))]);
      setNextOffset(page.next_offset);
    } catch {
      // try again when the next slide comes into view
    } finally {
      loadingMore.current = false;
    }
  }, [nextOffset, seed]);

  // The slide that fills most of the screen plays; the others pause. Near the
  // end the next page loads, and the address bar follows (for sharing).
  const handleActive = (index: number) => {
    setActiveIndex(index);
    const current = moments[index];
    if (current) window.history.replaceState(null, "", `/moments?m=${current.id}`);
    if (index >= moments.length - 3) loadMore();
  };
  const handleActiveRef = useRef(handleActive);
  useEffect(() => {
    handleActiveRef.current = handleActive;
  });

  useEffect(() => {
    const root = scroller.current;
    if (!root || !moments.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const index = Number((entry.target as HTMLElement).dataset.index);
            if (!Number.isNaN(index)) handleActiveRef.current(index);
          }
        });
      },
      { root, threshold: 0.6 },
    );
    root.querySelectorAll("[data-index]").forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [moments.length]);

  const scrollTo = useCallback((index: number) => {
    const root = scroller.current;
    const target = root?.querySelector<HTMLElement>(`[data-index="${index}"]`);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (commentsFor || signInNext) return;
      const el = e.target as HTMLElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA")) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        scrollTo(Math.min(activeIndex + 1, moments.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        scrollTo(Math.max(activeIndex - 1, 0));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeIndex, moments.length, scrollTo, commentsFor, signInNext]);

  const update = (id: number, change: Partial<Moment>) =>
    setMoments((list) => list.map((m) => (m.id === id ? { ...m, ...change } : m)));

  // Saved for signed-in people only (visitors have nothing to save it to).
  const watchedOnce = (m: Moment) => {
    if (!isAuthenticated || watched.current.has(m.id)) return;
    watched.current.add(m.id);
    markWatched(m.id);
  };

  const askToSignIn = (m: Moment) => setSignInNext(`/moments?m=${m.id}`);

  const like = async (m: Moment) => {
    if (!isAuthenticated) return askToSignIn(m);
    const want = !m.liked;
    update(m.id, { liked: want, like_count: Math.max(0, m.like_count + (want ? 1 : -1)) });
    try {
      const res = await setLiked(m.id, want);
      update(m.id, { liked: res.liked, like_count: res.like_count });
    } catch (e) {
      update(m.id, { liked: m.liked, like_count: m.like_count });
      if (e instanceof SignInRequired) askToSignIn(m);
      else setToast((e as Error).message);
    }
  };

  const share = async (m: Moment) => {
    const url = `${window.location.origin}/moments?m=${m.id}`;
    const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void> };
    if (nav.share) {
      try {
        await nav.share({ title: m.title || "Natya TV", url });
        return;
      } catch {
        return; // cancelled
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setToast("Link copied");
    } catch {
      setToast(url);
    }
  };

  // Video links are signed and expire; fetch a fresh one once if a video fails.
  const refreshVideo = async (m: Moment) => {
    if (refreshed.current.has(m.id)) return;
    refreshed.current.add(m.id);
    try {
      const fresh = await fetchMoment(m.id);
      update(m.id, { video_url: fresh.video_url });
    } catch {
      // leave it; the slide shows the browser's error state
    }
  };

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(""), 2500);
    return () => window.clearTimeout(t);
  }, [toast]);

  return (
    <main className="fixed inset-x-0 bottom-0 top-20 bg-black text-white">
      {loading ? (
        <div className="flex h-full items-center justify-center text-zinc-400" role="status">
          <Loader2 className="h-6 w-6 animate-spin" />
          <span className="sr-only">Loading Natya TV</span>
        </div>
      ) : error ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
          <p role="alert" className="text-sm text-zinc-300">
            {error}
          </p>
          <button
            type="button"
            onClick={retry}
            className="rounded-full border border-white/15 px-4 py-2 text-sm text-zinc-200 hover:bg-white/5"
          >
            Try again
          </button>
        </div>
      ) : moments.length === 0 ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[#facc15]">Natya TV</p>
          <h1 className="text-xl font-semibold">New videos are coming soon</h1>
          <p className="max-w-sm text-sm text-zinc-400">Short moments from our classes and performances will appear here.</p>
          <Link href="/courses" className="mt-2 rounded-full bg-[#facc15] px-5 py-2.5 text-sm font-semibold text-black">
            Explore courses
          </Link>
        </div>
      ) : (
        <>
          <h1 className="sr-only">Natya TV</h1>
          <div ref={scroller} className="h-full snap-y snap-mandatory overflow-y-auto overscroll-contain [scrollbar-width:none]">
            {moments.map((m, i) => (
              <div key={m.id} data-index={i} className="h-full snap-start snap-always">
                <MomentSlide
                  moment={m}
                  active={i === activeIndex}
                  muted={muted}
                  onToggleMute={() => setMuted((x) => !x)}
                  onLike={() => like(m)}
                  onComments={() => setCommentsFor(m)}
                  onShare={() => share(m)}
                  onVideoError={() => refreshVideo(m)}
                  onWatched={() => watchedOnce(m)}
                />
              </div>
            ))}
          </div>

          <div className="absolute right-6 top-1/2 hidden -translate-y-1/2 flex-col gap-3 lg:flex">
            <button
              type="button"
              onClick={() => scrollTo(Math.max(activeIndex - 1, 0))}
              disabled={activeIndex === 0}
              aria-label="Previous video"
              className="flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 disabled:opacity-30"
            >
              <ChevronUp className="h-5 w-5" />
            </button>
            <button
              type="button"
              onClick={() => scrollTo(Math.min(activeIndex + 1, moments.length - 1))}
              disabled={activeIndex >= moments.length - 1}
              aria-label="Next video"
              className="flex h-11 w-11 items-center justify-center rounded-full border border-white/10 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 disabled:opacity-30"
            >
              <ChevronDown className="h-5 w-5" />
            </button>
          </div>
        </>
      )}

      {toast && (
        <div
          role="status"
          className="fixed bottom-6 left-1/2 z-[80] max-w-[90vw] -translate-x-1/2 truncate rounded-full bg-zinc-800 px-4 py-2 text-sm text-white shadow-lg"
        >
          {toast}
        </div>
      )}

      {commentsFor && (
        <MomentComments
          moment={commentsFor}
          signedIn={isAuthenticated}
          onClose={() => setCommentsFor(null)}
          onCountChange={(count) => update(commentsFor.id, { comment_count: count })}
          onNeedSignIn={() => askToSignIn(commentsFor)}
        />
      )}
      {signInNext && <SignInPrompt next={signInNext} onClose={() => setSignInNext(null)} />}
    </main>
  );
}
