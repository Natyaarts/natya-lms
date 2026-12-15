"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle, ExternalLink, Film, Home, Loader2, Trash2, Upload, X } from "lucide-react";
import {
  checkPreviewVideo,
  fetchHomepageSettings,
  PREVIEW_VIDEO_MAX_MB,
  saveHomepageSettings,
  type HomepageSettings,
  type HomepageTexts,
} from "@/lib/homepageApi";

const EMPTY_TEXTS: HomepageTexts = { preview_title: "", preview_subtitle: "", preview_button_text: "", preview_button_link: "" };

const textsOf = (s: HomepageSettings): HomepageTexts => ({
  preview_title: s.preview_title || "",
  preview_subtitle: s.preview_subtitle || "",
  preview_button_text: s.preview_button_text || "",
  preview_button_link: s.preview_button_link || "",
});

const sizeText = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export default function AdminHomepagePage() {
  const [settings, setSettings] = useState<HomepageSettings | null>(null);
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [texts, setTexts] = useState<HomepageTexts>(EMPTY_TEXTS);
  const [file, setFile] = useState<File | null>(null);
  const [fileUrl, setFileUrl] = useState("");
  const [fileSeconds, setFileSeconds] = useState<number | null>(null);
  const [fileError, setFileError] = useState("");
  const [removeVideo, setRemoveVideo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [progress, setProgress] = useState(0);
  const [saveError, setSaveError] = useState("");
  const [saved, setSaved] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetchHomepageSettings().then(
      (s) => {
        if (cancelled) return;
        setSettings(s);
        setTexts(textsOf(s));
        setLoadError("");
      },
      (e: unknown) => {
        if (!cancelled) setLoadError(e instanceof Error ? e.message : "Could not load the homepage settings.");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // The picked clip's local preview link is freed when replaced, cleared or on leaving the page.
  const fileUrlRef = useRef("");
  const setPreviewUrl = (url: string) => {
    if (fileUrlRef.current) URL.revokeObjectURL(fileUrlRef.current);
    fileUrlRef.current = url;
    setFileUrl(url);
  };
  useEffect(() => () => {
    if (fileUrlRef.current) URL.revokeObjectURL(fileUrlRef.current);
  }, []);

  const pick = async (f: File | undefined | null) => {
    setSaved("");
    setSaveError("");
    if (!f) return;
    const { error, seconds } = await checkPreviewVideo(f);
    if (error) {
      setFileError(error);
      setFile(null);
      setPreviewUrl("");
      return;
    }
    setFileError("");
    setFile(f);
    setPreviewUrl(URL.createObjectURL(f));
    setFileSeconds(seconds);
    setRemoveVideo(false);
  };

  const clearPicked = () => {
    setFile(null);
    setPreviewUrl("");
    setFileSeconds(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  const dirty =
    !!settings &&
    (!!file || removeVideo || (Object.keys(texts) as (keyof HomepageTexts)[]).some((k) => texts[k] !== textsOf(settings)[k]));

  const save = async () => {
    if (!settings || saving) return;
    setSaving(true);
    setProgress(0);
    setSaveError("");
    setSaved("");
    try {
      const updated = await saveHomepageSettings(settings.id, texts, { video: file, removeVideo, onProgress: setProgress });
      setSettings(updated);
      setTexts(textsOf(updated));
      setSaved(file ? "Saved. The homepage now shows the new video." : removeVideo ? "Saved. The video is removed from the homepage." : "Saved.");
      clearPicked();
      setRemoveVideo(false);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  };

  const field = (key: keyof HomepageTexts, label: string, hint: string, placeholder = "", max = 120) => (
    <div>
      <label htmlFor={`hp-${key}`} className="block text-[13px] font-medium text-zinc-300 mb-1.5">
        {label}
      </label>
      <input
        id={`hp-${key}`}
        type="text"
        value={texts[key]}
        maxLength={max}
        placeholder={placeholder}
        onChange={(e) => {
          setTexts((t) => ({ ...t, [key]: e.target.value }));
          setSaved("");
        }}
        className="w-full h-10 px-3 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#facc15]/60"
      />
      <p className="mt-1 text-[11px] text-zinc-500">{hint}</p>
    </div>
  );

  const currentVideo = removeVideo ? "" : settings?.preview_video_url || "";
  const shownVideo = fileUrl || currentVideo;

  return (
    <div className="max-w-5xl mx-auto pb-10 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2.5">
          <Home className="w-6 h-6 text-[#facc15]" />
          Homepage
        </h1>
        <p className="text-sm text-zinc-400 mt-1">
          A short clip from a real class, shown on the homepage so people enquiring can see what happens in class.
        </p>
      </div>

      {loadError ? (
        <div className="rounded-2xl border border-rose-500/20 bg-rose-500/5 p-6 text-center space-y-2">
          <AlertTriangle className="w-6 h-6 text-rose-400 mx-auto" />
          <p className="text-sm text-rose-200">{loadError}</p>
          <button type="button" onClick={() => setAttempt((n) => n + 1)} className="px-3.5 py-1.5 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5">
            Try again
          </button>
        </div>
      ) : !settings ? (
        <div role="status" className="rounded-2xl border border-white/[0.08] bg-zinc-900 p-10 flex items-center justify-center gap-2 text-sm text-zinc-500">
          <Loader2 className="w-4 h-4 animate-spin text-[#facc15]" /> Loading…
        </div>
      ) : (
        <section className="rounded-2xl border border-white/[0.08] bg-zinc-900 overflow-hidden">
          <div className="px-5 py-4 border-b border-white/[0.06] flex items-center justify-between gap-3 flex-wrap">
            <div>
              <h2 className="text-base font-semibold text-white">Class preview video</h2>
              <p className="text-xs text-zinc-500 mt-0.5">
                Plays silently on a loop; visitors press play to watch it with sound and see the enquiry button.
              </p>
            </div>
            <a
              href="/"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl border border-white/10 text-sm text-zinc-200 hover:bg-white/5"
            >
              <ExternalLink className="w-4 h-4" /> Open homepage
            </a>
          </div>

          <div className="p-5 grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] gap-6">
            {/* Video */}
            <div className="space-y-3">
              <div className="relative rounded-2xl overflow-hidden aspect-video bg-zinc-950 border border-white/[0.06] flex items-center justify-center">
                {shownVideo ? (
                  <video key={shownVideo} src={shownVideo} controls muted playsInline className="w-full h-full object-contain bg-black" />
                ) : (
                  <div className="text-center px-6">
                    <Film className="w-8 h-8 text-zinc-600 mx-auto" />
                    <p className="text-sm text-zinc-300 mt-2">No video yet</p>
                    <p className="text-xs text-zinc-500 mt-1">The homepage shows a picture until you add one.</p>
                  </div>
                )}
                {file && (
                  <span className="absolute top-3 left-3 px-2 py-0.5 rounded-md bg-[#facc15] text-black text-[11px] font-bold">Not saved yet</span>
                )}
              </div>

              <input
                ref={inputRef}
                type="file"
                accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov,.m4v"
                aria-label="Choose a video"
                className="hidden"
                onChange={(e) => pick(e.target.files?.[0])}
              />

              {file ? (
                <div className="flex items-center gap-3 rounded-xl border border-white/10 bg-zinc-950/60 px-3 py-2.5">
                  <Film className="w-4 h-4 text-[#facc15] shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-zinc-100 truncate">{file.name}</p>
                    <p className="text-[11px] text-zinc-500">
                      {sizeText(file.size)}
                      {fileSeconds !== null ? ` · ${Math.round(fileSeconds)} seconds` : ""}
                    </p>
                  </div>
                  <button type="button" onClick={clearPicked} aria-label="Don't use this video" className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    pick(e.dataTransfer.files?.[0]);
                  }}
                  className="w-full rounded-xl border border-dashed border-white/15 hover:border-[#facc15]/50 bg-zinc-950/40 px-4 py-4 flex items-center gap-3 text-left transition-colors"
                >
                  <span className="w-9 h-9 rounded-lg bg-white/5 flex items-center justify-center shrink-0">
                    <Upload className="w-4 h-4 text-zinc-300" />
                  </span>
                  <span>
                    <span className="block text-sm font-medium text-zinc-100">
                      {currentVideo ? "Replace the video" : "Choose a video"}
                    </span>
                    <span className="block text-[11px] text-zinc-500">
                      MP4, WebM or MOV · about 15 seconds · up to {PREVIEW_VIDEO_MAX_MB} MB. Or drop the file here.
                    </span>
                  </span>
                </button>
              )}

              {fileError && (
                <p role="alert" className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
                  {fileError}
                </p>
              )}

              {settings.preview_video_url && !file && (
                <button
                  type="button"
                  onClick={() => {
                    setRemoveVideo((r) => !r);
                    setSaved("");
                  }}
                  className={`inline-flex items-center gap-1.5 text-xs ${removeVideo ? "text-zinc-300 hover:text-white" : "text-rose-300 hover:text-rose-200"}`}
                >
                  <Trash2 className="w-3.5 h-3.5" /> {removeVideo ? "Keep the current video" : "Remove the video from the homepage"}
                </button>
              )}

              <p className="text-[11px] text-zinc-500 leading-relaxed">
                Use a clip where everyone shown has agreed to appear on the website (for example the teacher only), with no names or
                phone numbers on screen.
              </p>
            </div>

            {/* Texts */}
            <div className="space-y-4">
              {field("preview_title", "Title", "Big text on the video, e.g. the course name.", "Adavu Fundamentals")}
              {field("preview_subtitle", "Teacher line", "Yellow line under the title. Leave empty to hide it.", "By Kalamandalam Sivaprasad")}
              {field("preview_button_text", "Enquiry button text", "Shown after the visitor presses play.", "Enquire now", 60)}
              {field(
                "preview_button_link",
                "Enquiry button link",
                "WhatsApp: https://wa.me/91 followed by the number. Leave empty to hide the button.",
                "https://wa.me/91XXXXXXXXXX",
                500,
              )}
            </div>
          </div>

          <div className="px-5 py-4 border-t border-white/[0.06] flex items-center justify-end gap-3 flex-wrap">
            {saveError && (
              <p role="alert" className="mr-auto text-xs text-rose-300">
                {saveError}
              </p>
            )}
            {saved && !saveError && (
              <p role="status" className="mr-auto inline-flex items-center gap-1.5 text-xs text-emerald-300">
                <CheckCircle className="w-4 h-4" /> {saved}
              </p>
            )}
            {saving && file && (
              <div className="flex items-center gap-2 text-xs text-zinc-400" aria-live="polite">
                <div className="w-32 h-1.5 rounded-full bg-white/10 overflow-hidden">
                  <div className="h-full bg-[#facc15] transition-all" style={{ width: `${progress}%` }} />
                </div>
                Uploading {progress}%
              </div>
            )}
            <button
              type="button"
              onClick={save}
              disabled={!dirty || saving}
              className="inline-flex items-center gap-2 h-10 px-5 rounded-xl bg-[#facc15] text-black text-sm font-bold hover:bg-[#fde047] disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              Save
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
