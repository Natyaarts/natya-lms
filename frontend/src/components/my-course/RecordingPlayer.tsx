"use client";

/**
 * Plays one recording of the student's course page in a pop-up.
 * - A class recording plays from the link the server sent with the class, as on Live Classes.
 * - An earlier-platform recording asks the server for a short-lived link first (the same
 *   endpoint and checks as the app), with subtitles when the recording has them.
 */
import { useCallback, useEffect, useState } from "react";
import { ExternalLink, Loader2, X } from "lucide-react";
import WebVideoPlayer from "@/components/player/WebVideoPlayer";
import { formatWhen, type RecordingItem } from "@/lib/myCourse";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

type Playback = { url: string; expires_in?: number; has_subtitles?: boolean; subtitle_url?: string | null };

async function fetchPlayback(fileId: number): Promise<Playback> {
  const res = await fetch(`${API}/api/courses/historical-recordings/files/${fileId}/playback/`, { credentials: "include" });
  if (!res.ok) {
    throw new Error(res.status === 404 ? "This recording is not available to your account." : "Could not start the recording. Please try again.");
  }
  return res.json();
}

// Subtitles come through the API (same checks as playback). Missing subtitles never stop playback.
async function fetchSubtitles(fileId: number): Promise<string | undefined> {
  try {
    const res = await fetch(`${API}/api/courses/historical-recordings/files/${fileId}/subtitles/`, { credentials: "include" });
    if (!res.ok) return undefined;
    return URL.createObjectURL(new Blob([await res.text()], { type: "text/vtt" }));
  } catch {
    return undefined;
  }
}

function EarlierRecording({ fileId, title }: { fileId: number; title: string }) {
  const [playback, setPlayback] = useState<Playback | null>(null);
  const [subtitleSrc, setSubtitleSrc] = useState<string | undefined>();
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let blobUrl: string | undefined;
    fetchPlayback(fileId)
      .then(async (p) => {
        if (cancelled) return;
        setPlayback(p);
        if (p.has_subtitles || p.subtitle_url) {
          blobUrl = await fetchSubtitles(fileId);
          if (cancelled && blobUrl) URL.revokeObjectURL(blobUrl);
          else setSubtitleSrc(blobUrl);
        }
      })
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [fileId]);

  const refresh = useCallback(async () => {
    try {
      const fresh = await fetchPlayback(fileId);
      return { videoUrl: fresh.url, expiresIn: fresh.expires_in };
    } catch {
      return null;
    }
  }, [fileId]);

  if (error) {
    return <div className="aspect-video flex items-center justify-center text-sm text-red-300 bg-black rounded-xl p-6 text-center">{error}</div>;
  }
  if (!playback) {
    return (
      <div className="aspect-video flex items-center justify-center text-sm text-zinc-500 bg-black rounded-xl">
        <Loader2 className="w-5 h-5 animate-spin mr-2" /> Getting the recording ready…
      </div>
    );
  }
  return (
    <WebVideoPlayer
      videoUrl={playback.url}
      title={title}
      expiresIn={playback.expires_in}
      downloadEnabled={false}
      watermark={{ enabled: false }}
      subtitleSrc={subtitleSrc}
      onRefreshUrls={refresh}
    />
  );
}

export default function RecordingPlayer({ item, onClose }: { item: RecordingItem; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const meta = [formatWhen(item.startIso), item.teacher, item.duration].filter(Boolean).join(" · ");

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={item.title}
      className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="my-auto w-full max-w-3xl bg-zinc-900 border border-white/10 rounded-2xl overflow-hidden shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-white/5">
          <div className="min-w-0">
            <h3 className="font-bold text-white text-base truncate">{item.title}</h3>
            {meta && <p className="text-xs text-zinc-400 mt-0.5 truncate">{meta}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-3">
          {item.source === "earlier" && item.fileId ? (
            <EarlierRecording fileId={item.fileId} title={item.title} />
          ) : item.url ? (
            <>
              <div className="rounded-xl overflow-hidden bg-black aspect-video">
                <video src={item.url} controls autoPlay playsInline className="w-full h-full object-contain">
                  Your browser cannot play this video.
                </video>
              </div>
              <a
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-zinc-300 hover:text-[#facc15]"
              >
                <ExternalLink className="w-3.5 h-3.5" /> Open in a new tab
              </a>
            </>
          ) : (
            <div className="aspect-video flex items-center justify-center text-sm text-zinc-500 bg-black rounded-xl">This recording is not available.</div>
          )}
        </div>
      </div>
    </div>
  );
}
