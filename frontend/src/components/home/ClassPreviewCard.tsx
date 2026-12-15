"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ArrowRight, Play, X } from "lucide-react";

export type ClassPreview = {
  preview_video_url?: string | null;
  preview_title?: string;
  preview_subtitle?: string;
  preview_button_text?: string;
  preview_button_link?: string;
};

const isExternal = (href: string) => /^(https?:|tel:|mailto:)/i.test(href);

/**
 * Homepage card with a short real-class clip. It plays silently on a loop;
 * the play button opens it larger with sound and the enquiry button.
 * With no clip uploaded it shows the banner image and no play button.
 */
export default function ClassPreviewCard({ preview }: { preview?: ClassPreview | null }) {
  const [open, setOpen] = useState(false);
  const video = preview?.preview_video_url || "";
  const title = preview?.preview_title || "Adavu Fundamentals";
  const subtitle = preview?.preview_subtitle || "";

  return (
    <>
      <div className="relative rounded-[2rem] overflow-hidden aspect-[4/3] lg:aspect-auto lg:h-full lg:min-h-[420px] bg-black border border-white/5">
        {video ? (
          <video
            key={video}
            src={video}
            autoPlay
            loop
            muted
            playsInline
            preload="metadata"
            aria-hidden="true"
            className="w-full h-full object-cover opacity-80 transition-transform duration-700 group-hover:scale-105"
          />
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src="/img/banner.jpg" alt="" className="w-full h-full object-cover opacity-60" />
        )}

        {video && (
          <span className="absolute top-5 left-5 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-black/60 backdrop-blur-md border border-white/15 text-[11px] font-bold tracking-widest uppercase text-white">
            <span className="w-1.5 h-1.5 rounded-full bg-[#facc15]" aria-hidden="true" />
            Inside a real class
          </span>
        )}

        <div className="absolute inset-0 bg-gradient-to-t from-black via-black/30 to-transparent flex flex-col justify-end p-8 pointer-events-none">
          <h3 className="text-3xl font-bold text-white mb-2 tracking-tight drop-shadow-lg">{title}</h3>
          {subtitle && <p className="text-[#facc15] font-semibold tracking-wide text-sm drop-shadow-md">{subtitle}</p>}
        </div>

        {video && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Watch the class preview with sound"
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-20 h-20 bg-white/10 backdrop-blur-xl border border-white/30 rounded-full flex items-center justify-center group-hover:scale-110 group-hover:bg-white/20 transition-all duration-500 shadow-[0_0_40px_rgba(0,0,0,0.5)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#facc15]"
          >
            <Play className="w-8 h-8 ml-1 text-white fill-white" />
          </button>
        )}
      </div>

      {open && video && <PreviewDialog preview={preview!} title={title} subtitle={subtitle} onClose={() => setOpen(false)} />}
    </>
  );
}

function PreviewDialog({
  preview,
  title,
  subtitle,
  onClose,
}: {
  preview: ClassPreview;
  title: string;
  subtitle: string;
  onClose: () => void;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const link = (preview.preview_button_link || "").trim();
  const buttonText = preview.preview_button_text || "Enquire now";

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  const buttonClass =
    "inline-flex items-center justify-center gap-2 px-6 py-3 rounded-full bg-[#facc15] text-black text-sm font-bold hover:bg-[#fde047] transition-colors";

  // Rendered at the page root: the card sits inside 3D-transformed parents.
  return createPortal(
    <div
      className="fixed inset-0 z-[100] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-3xl rounded-3xl border border-white/10 bg-[#111] overflow-hidden shadow-2xl">
        <div className="relative bg-black">
          <video src={preview.preview_video_url || ""} controls autoPlay playsInline className="w-full max-h-[70vh] bg-black" />
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="absolute top-3 right-3 w-9 h-9 rounded-full bg-black/60 border border-white/20 text-white flex items-center justify-center hover:bg-black/80"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-6 flex flex-col sm:flex-row sm:items-center gap-4 justify-between">
          <div>
            <h2 id={titleId} className="text-xl font-bold text-white">
              {title}
            </h2>
            {subtitle && <p className="text-sm text-[#facc15] font-semibold mt-0.5">{subtitle}</p>}
            <p className="text-sm text-zinc-400 mt-1">A few seconds from one of our live classes.</p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            {link &&
              (isExternal(link) ? (
                <a href={link} target="_blank" rel="noopener noreferrer" className={buttonClass}>
                  {buttonText} <ArrowRight className="w-4 h-4" />
                </a>
              ) : (
                <Link href={link} className={buttonClass}>
                  {buttonText} <ArrowRight className="w-4 h-4" />
                </Link>
              ))}
            <Link
              href="/courses"
              className="inline-flex items-center justify-center px-5 py-3 rounded-full border border-white/15 text-sm font-semibold text-white hover:bg-white/5"
            >
              See courses
            </Link>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
