"use client";

import Link from "next/link";
import { createPortal } from "react-dom";
import { Heart, X } from "lucide-react";

/** Shown when a visitor taps Like or Comment. */
export default function SignInPrompt({ next, onClose }: { next: string; onClose: () => void }) {
  const q = `?next=${encodeURIComponent(next)}`;
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/70 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="moments-signin-title"
        className="w-full max-w-sm rounded-2xl border border-white/10 bg-zinc-900 p-6 text-center text-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="float-right -mt-2 -mr-2 rounded-full p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-[#facc15]/10 text-[#facc15]">
          <Heart className="h-5 w-5" />
        </div>
        <h2 id="moments-signin-title" className="text-lg font-semibold">
          Sign in to like and comment
        </h2>
        <p className="mt-1.5 text-sm text-zinc-400">Anyone can watch. Sign in to join the conversation.</p>
        <div className="mt-5 flex flex-col gap-2">
          <Link
            href={`/login${q}`}
            className="rounded-full bg-[#facc15] px-5 py-2.5 text-sm font-semibold text-black hover:bg-yellow-400"
          >
            Sign in
          </Link>
          <Link
            href={`/register${q}`}
            className="rounded-full border border-white/15 px-5 py-2.5 text-sm font-semibold text-zinc-200 hover:bg-white/5"
          >
            Create an account
          </Link>
        </div>
      </div>
    </div>,
    document.body,
  );
}
