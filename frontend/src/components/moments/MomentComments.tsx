"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Flag, Loader2, MessageCircleOff, Send, Trash2, X } from "lucide-react";
import {
  COMMENT_MAX_LENGTH,
  SignInRequired,
  deleteComment,
  fetchComments,
  postComment,
  reportComment,
  shortAge,
  type Moment,
  type MomentComment,
} from "@/lib/momentsApi";

type Props = {
  moment: Moment;
  signedIn: boolean;
  onClose: () => void;
  onCountChange: (count: number) => void;
  onNeedSignIn: () => void;
};

/** Comments of one moment: a bottom sheet on phones, a side panel on wide screens. */
export default function MomentComments({ moment, signedIn, onClose, onCountChange, onNeedSignIn }: Props) {
  const [comments, setComments] = useState<MomentComment[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [enabled, setEnabled] = useState(moment.comments_enabled);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState("");
  const [count, setCount] = useState(moment.comment_count);

  useEffect(() => {
    let live = true;
    fetchComments(moment.id)
      .then((page) => {
        if (!live) return;
        setComments(page.results);
        setNextOffset(page.next_offset);
        if (page.comments_enabled === false) setEnabled(false);
      })
      .catch((e: Error) => live && setError(e.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [moment.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const changeCount = (delta: number) => {
    const next = Math.max(0, count + delta);
    setCount(next);
    onCountChange(next);
  };

  const loadMore = async () => {
    if (nextOffset === null) return;
    try {
      const page = await fetchComments(moment.id, nextOffset);
      setComments((c) => [...c, ...page.results.filter((r) => !c.some((x) => x.id === r.id))]);
      setNextOffset(page.next_offset);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const submit = async () => {
    const value = text.trim();
    if (!value || sending) return;
    if (!signedIn) return onNeedSignIn();
    setSending(true);
    setError("");
    try {
      const added = await postComment(moment.id, value);
      setComments((c) => [added, ...c]);
      setText("");
      changeCount(1);
    } catch (e) {
      if (e instanceof SignInRequired) onNeedSignIn();
      else setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const remove = async (c: MomentComment) => {
    if (!window.confirm("Delete this comment for everyone?")) return;
    try {
      await deleteComment(moment.id, c.id);
      setComments((list) => list.filter((x) => x.id !== c.id));
      changeCount(-1);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const report = async (c: MomentComment) => {
    if (!signedIn) return onNeedSignIn();
    try {
      await reportComment(moment.id, c.id);
      setNotice("Thanks. Our team will review this comment.");
    } catch (e) {
      if (e instanceof SignInRequired) onNeedSignIn();
      else setError((e as Error).message);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[60]" role="presentation">
      <div className="absolute inset-0 bg-black/60 lg:bg-black/30" onClick={onClose} />
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Comments"
        className="absolute inset-x-0 bottom-0 flex h-[75dvh] flex-col rounded-t-2xl border-t border-white/10 bg-zinc-950 text-white shadow-2xl lg:inset-y-0 lg:left-auto lg:right-0 lg:h-auto lg:w-[420px] lg:rounded-none lg:border-l lg:border-t-0"
      >
        <header className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <h2 className="text-base font-semibold">
            Comments{enabled && count > 0 ? ` (${count})` : ""}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close comments"
            className="rounded-full p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-3">
          {loading ? (
            <div className="flex justify-center py-10 text-zinc-500">
              <Loader2 className="h-5 w-5 animate-spin" aria-label="Loading comments" />
            </div>
          ) : !enabled && !comments.length ? (
            <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-zinc-400">
              <MessageCircleOff className="h-6 w-6 text-zinc-500" />
              Comments are turned off for this video.
            </div>
          ) : comments.length === 0 ? (
            <p className="py-12 text-center text-sm text-zinc-400">No comments yet. Be the first to say something.</p>
          ) : (
            <ul className="space-y-4">
              {comments.map((c) => (
                <li key={c.id} className="group flex gap-3">
                  <span
                    aria-hidden
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-zinc-800 text-xs font-semibold text-zinc-300"
                  >
                    {c.author_name.charAt(0).toUpperCase()}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 text-xs text-zinc-400">
                      <span className="font-semibold text-zinc-200">{c.author_name}</span>
                      {c.author_is_team && (
                        <span className="rounded-full border border-[#facc15]/30 px-1.5 py-px text-[10px] font-semibold text-[#facc15]">
                          Natya Arts
                        </span>
                      )}
                      <span>{shortAge(c.created_at)}</span>
                    </p>
                    <p className="mt-0.5 whitespace-pre-wrap break-words text-sm text-zinc-100">{c.text}</p>
                  </div>
                  <div className="flex shrink-0 items-start gap-1">
                    {!c.is_mine && !c.can_delete && (
                      <button
                        type="button"
                        onClick={() => report(c)}
                        aria-label="Report comment"
                        title="Report"
                        className="rounded-md p-1.5 text-zinc-500 opacity-60 hover:bg-white/5 hover:text-zinc-200 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                      >
                        <Flag className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {c.can_delete && (
                      <button
                        type="button"
                        onClick={() => remove(c)}
                        aria-label="Delete comment"
                        title="Delete"
                        className="rounded-md p-1.5 text-zinc-500 opacity-60 hover:bg-red-500/10 hover:text-red-400 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {nextOffset !== null && !loading && (
            <button
              type="button"
              onClick={loadMore}
              className="mx-auto mt-4 block rounded-full border border-white/10 px-4 py-1.5 text-xs font-medium text-zinc-300 hover:bg-white/5"
            >
              Show more comments
            </button>
          )}
        </div>

        <footer className="border-t border-white/10 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {notice && <p className="mb-2 text-xs text-emerald-400">{notice}</p>}
          {error && (
            <p role="alert" className="mb-2 text-xs text-red-400">
              {error}
            </p>
          )}
          {!enabled ? (
            <p className="text-center text-xs text-zinc-500">Comments are turned off.</p>
          ) : !signedIn ? (
            <button
              type="button"
              onClick={onNeedSignIn}
              className="w-full rounded-full bg-[#facc15] py-2.5 text-sm font-semibold text-black hover:bg-yellow-400"
            >
              Sign in to comment
            </button>
          ) : (
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              <textarea
                aria-label="Add a comment"
                value={text}
                maxLength={COMMENT_MAX_LENGTH}
                rows={1}
                placeholder="Add a comment…"
                onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    submit();
                  }
                }}
                className="max-h-28 min-h-[42px] flex-1 resize-none rounded-2xl border border-white/10 bg-zinc-900 px-4 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-[#facc15]/50 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!text.trim() || sending}
                aria-label="Post comment"
                className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-[#facc15] text-black disabled:opacity-40"
              >
                {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </button>
            </form>
          )}
        </footer>
      </section>
    </div>,
    document.body,
  );
}
