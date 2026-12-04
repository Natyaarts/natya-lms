"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ClipboardList, Drama, FolderOpen, Mic, Music, PenLine, Repeat, Video, X, type LucideIcon } from "lucide-react";
import { EXAM_KINDS, PHASE_LABELS, splitLinks } from "@/lib/exams";
import { ApiError, type ExamKind, type ExamPhase } from "@/lib/examsApi";

export const inputCls =
  "w-full bg-black border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#facc15] disabled:opacity-50 disabled:cursor-not-allowed transition-colors";
export const labelCls = "block text-xs font-semibold text-zinc-400 mb-1.5";
export const cardCls = "bg-zinc-900 border border-white/10 rounded-2xl";

const btn =
  "inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
export const primaryBtn = `${btn} text-black bg-[#facc15] hover:bg-[#eab308]`;
export const secondaryBtn = `${btn} text-zinc-200 bg-white/5 border border-white/10 hover:bg-white/10`;
export const dangerBtn = `${btn} text-red-400 bg-red-500/10 border border-red-500/20 hover:bg-red-500/20`;
export const iconBtn =
  "inline-flex items-center justify-center w-9 h-9 rounded-lg text-zinc-400 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-30 disabled:cursor-not-allowed";

export const KIND_ICONS: Record<ExamKind, LucideIcon> = {
  MCQ: ClipboardList,
  MOCK: Repeat,
  WRITTEN: PenLine,
  VIDEO: Video,
  AUDIO: Music,
  ASSIGNMENT: FolderOpen,
  PRACTICAL: Drama,
  VIVA: Mic,
};

const PHASE_STYLE: Record<ExamPhase, string> = {
  DRAFT: "bg-zinc-700/40 text-zinc-300 border-white/10",
  UPCOMING: "bg-blue-500/10 text-blue-400 border-blue-500/20",
  OPEN: "bg-green-500/10 text-green-400 border-green-500/20",
  ENDED: "bg-white/5 text-zinc-400 border-white/10",
};

export function Pill({ className = "", children }: { className?: string; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border whitespace-nowrap ${className}`}>
      {children}
    </span>
  );
}

export function PhasePill({ phase }: { phase: ExamPhase }) {
  return <Pill className={PHASE_STYLE[phase]}>{PHASE_LABELS[phase]}</Pill>;
}

export function KindPill({ kind }: { kind: ExamKind }) {
  const Icon = KIND_ICONS[kind];
  return (
    <Pill className="bg-[#facc15]/10 text-[#facc15] border-[#facc15]/20">
      <Icon className="w-3.5 h-3.5" aria-hidden="true" />
      {EXAM_KINDS.find((k) => k.value === kind)?.label}
    </Pill>
  );
}

export function PassPill({ passed }: { passed: boolean }) {
  return passed ? (
    <Pill className="bg-green-500/10 text-green-400 border-green-500/20">Pass</Pill>
  ) : (
    <Pill className="bg-red-500/10 text-red-400 border-red-500/20">Fail</Pill>
  );
}

export function Spinner({ label = "Loading..." }: { label?: string }) {
  return (
    <div className="py-20 flex flex-col items-center gap-3 text-sm text-zinc-500" role="status">
      <div className="w-7 h-7 rounded-full border-2 border-[#facc15] border-t-transparent animate-spin" />
      {label}
    </div>
  );
}

/** One line for a problem. Nothing when there is none. */
export function ErrorLine({ children, className = "" }: { children: ReactNode; className?: string }) {
  if (!children) return null;
  return (
    <p role="alert" className={`text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-xl px-4 py-3 ${className}`}>
      {children}
    </p>
  );
}

export function NoticeLine({ children, className = "" }: { children: ReactNode; className?: string }) {
  if (!children) return null;
  return (
    <p className={`text-sm text-zinc-300 bg-[#facc15]/5 border border-[#facc15]/20 rounded-xl px-4 py-3 ${className}`}>
      {children}
    </p>
  );
}

/** A page that could not be loaded: why, and what to do. */
export function LoadProblem({ error, onRetry, signIn }: { error: unknown; onRetry: () => void; signIn: string }) {
  const signedOut = error instanceof ApiError && error.status === 401;
  return (
    <div className={`${cardCls} p-8 text-center space-y-4`}>
      <p className="text-sm text-zinc-300">
        {error instanceof ApiError && error.status === 404 ? "This exam was not found." : errorMessage(error)}
      </p>
      {signedOut ? (
        <Link href={signIn} className={primaryBtn}>Sign in</Link>
      ) : (
        <button type="button" onClick={onRetry} className={secondaryBtn}>Try again</button>
      )}
    </div>
  );
}

export const errorMessage = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Something went wrong. Please try again.";

export function Modal({
  title,
  children,
  onClose,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`w-full ${wide ? "sm:max-w-2xl" : "sm:max-w-md"} max-h-[92dvh] overflow-y-auto bg-zinc-900 border border-white/10 rounded-t-2xl sm:rounded-2xl shadow-2xl`}
      >
        <div className="flex items-center justify-between gap-4 px-5 pt-5">
          <h2 className="text-lg font-bold text-white">{title}</h2>
          <button type="button" onClick={onClose} className={iconBtn} aria-label="Close">
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/** Asks before doing something that students will notice or that can't be undone. */
export function ConfirmModal({
  title,
  children,
  confirmLabel,
  danger = false,
  busy,
  waiting = false,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy: boolean;
  /** The confirm button waits (something is not ready yet); Not now still works. */
  waiting?: boolean;
  error: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose}>
      <div className="space-y-4">
        <div className="text-sm text-zinc-300 leading-relaxed">{children}</div>
        <ErrorLine>{error}</ErrorLine>
        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3">
          <button type="button" onClick={onClose} className={secondaryBtn} disabled={busy}>Not now</button>
          <button type="button" onClick={onConfirm} className={danger ? dangerBtn : primaryBtn} disabled={busy || waiting}>
            {busy ? "Please wait..." : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Text as it was typed, with its links working. */
export function PlainText({ text, className = "" }: { text: string; className?: string }) {
  return (
    <p className={`whitespace-pre-wrap break-words ${className}`}>
      {splitLinks(text).map((part, i) =>
        part.url ? (
          <a key={i} href={part.text} target="_blank" rel="noopener noreferrer" className="text-[#facc15] underline break-all">
            {part.text}
          </a>
        ) : (
          part.text
        ),
      )}
    </p>
  );
}

/** The picture of a question. With onRenew, a link that no longer works is replaced by a new one. */
export function QuestionImage({ url, onRenew }: { url: string | null; onRenew?: () => Promise<void> }) {
  const [failed, setFailed] = useState<string | null>(null);
  const renewed = useRef(false);
  if (!url) return null;

  const retry = async () => {
    await onRenew?.();
    setFailed(null);
  };
  if (failed === url) {
    return (
      <p className="mt-3 text-sm text-zinc-400">
        The picture did not load.{" "}
        <button type="button" onClick={retry} className="font-semibold text-[#facc15] underline">
          Try again
        </button>
      </p>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a private link that changes every time
    <img
      src={url}
      alt="Picture for this question"
      onError={() => {
        setFailed(url);
        // Once by itself, then only when the button is pressed.
        if (!renewed.current) void onRenew?.();
        renewed.current = true;
      }}
      className="mt-3 max-h-72 max-w-full rounded-xl border border-white/10 bg-white"
    />
  );
}

/** Asks before the page is closed or reloaded while something typed is not saved. */
export function useLeaveWarning(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [unsaved]);
}
