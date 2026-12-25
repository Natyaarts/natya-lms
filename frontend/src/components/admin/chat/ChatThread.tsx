"use client";

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Download,
  EyeOff,
  Flag,
  FileText,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  RotateCcw,
  SendHorizontal,
  ShieldCheck,
  Users,
  X,
} from "lucide-react";
import {
  fetchAdminConversationDetail,
  fetchAdminMessages,
  formatFileSize,
  getAdminAttachmentPresignedUrl,
  moderateAdminMessage,
  sendAdminReply,
  type AdminConversation,
  type AdminMessage,
} from "@/lib/adminChatApi";
import {
  conversationMeta,
  conversationName,
  messageTime,
  nameOf,
  isStaff,
  peopleOf,
  roleOf,
  sideOf,
  threadItems,
  withOlder,
} from "@/lib/adminChat";
import { closePendingTab, navigatePendingTab, openPendingTab } from "@/lib/staffHostJoin";
import { ChatAvatar, PersonAvatar, RoleTag } from "@/components/admin/chat/ChatBits";

type Moderation = { message: AdminMessage; action: "soft_delete" | "restore" };

const errorText = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

const startedOn = (iso: string) =>
  new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/**
 * One conversation, read-only for admins: newest messages at the bottom,
 * older ones on request, members on demand, and hide / restore per message.
 * The page mounts a fresh one per conversation (key = conversation id).
 */
export default function ChatThread({
  conversation,
  onBack,
  onToast,
  onReplied,
}: {
  /** The list row: shown at once while the full details load. */
  conversation: AdminConversation;
  /** Small screens: back to the list. */
  onBack: () => void;
  onToast: (message: string) => void;
  /** After a reply is sent (the page updates the list row). */
  onReplied?: (message: AdminMessage) => void;
}) {
  const [conv, setConv] = useState<AdminConversation>(conversation);
  const [messages, setMessages] = useState<AdminMessage[]>([]);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [loadError, setLoadError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [pagesLoaded, setPagesLoaded] = useState(0);
  const [olderAvailable, setOlderAvailable] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [moderation, setModeration] = useState<Moderation | null>(null);
  const [openingFile, setOpeningFile] = useState<number | null>(null);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [replyError, setReplyError] = useState("");
  const scrollRef = useRef<HTMLDivElement>(null);
  const membersRef = useRef<HTMLDivElement>(null);
  // How to place the scroll after the next render of the messages.
  const pendingScroll = useRef<"bottom" | { height: number; top: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // The detail call also records the inspection in the audit log.
        const [detail, page] = await Promise.all([
          fetchAdminConversationDetail(conversation.id),
          fetchAdminMessages(conversation.id, 1, { newestFirst: true }),
        ]);
        if (cancelled) return;
        pendingScroll.current = "bottom";
        setConv(detail);
        setMessages([...page.results].reverse());
        setPagesLoaded(1);
        setOlderAvailable(!!page.next);
        setPhase("ready");
      } catch (e) {
        if (cancelled) return;
        setLoadError(errorText(e, "Could not open this chat."));
        setPhase("failed");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [conversation.id, attempt]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const want = pendingScroll.current;
    if (!el || !want) return;
    el.scrollTop = want === "bottom" ? el.scrollHeight : el.scrollHeight - want.height + want.top;
    pendingScroll.current = null;
  }, [messages]);

  // Members panel: close on a click elsewhere or Escape.
  useEffect(() => {
    if (!membersOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!membersRef.current?.contains(e.target as Node)) setMembersOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMembersOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [membersOpen]);

  const loadOlder = async () => {
    if (loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await fetchAdminMessages(conversation.id, pagesLoaded + 1, { newestFirst: true });
      const el = scrollRef.current;
      // Keep the messages on screen where they are while older ones appear above.
      pendingScroll.current = el ? { height: el.scrollHeight, top: el.scrollTop } : null;
      setMessages((cur) => withOlder(cur, page.results));
      setPagesLoaded((n) => n + 1);
      setOlderAvailable(!!page.next);
    } catch (e) {
      onToast(errorText(e, "Could not load earlier messages."));
    } finally {
      setLoadingOlder(false);
    }
  };

  const sendReply = async () => {
    const text = reply.trim();
    if (!text || sending) return;
    setSending(true);
    setReplyError("");
    try {
      const sent = await sendAdminReply(conversation.id, text);
      pendingScroll.current = "bottom";
      setMessages((cur) => [...cur, sent]);
      setReply("");
      onReplied?.(sent);
    } catch (e) {
      setReplyError(errorText(e, "Could not send the reply. Please try again."));
    } finally {
      setSending(false);
    }
  };

  const openFile = async (m: AdminMessage) => {
    setOpeningFile(m.id);
    // Opened now (on the click) so the browser doesn't block it as a pop-up.
    const tab = openPendingTab();
    try {
      const data = await getAdminAttachmentPresignedUrl(m.id);
      navigatePendingTab(tab, data.download_url);
    } catch (e) {
      closePendingTab(tab);
      onToast(errorText(e, "Could not open the file."));
    } finally {
      setOpeningFile(null);
    }
  };

  const items = useMemo(() => threadItems(messages), [messages]);
  // Teachers, mentors and admins first in the members list.
  const members = [...peopleOf(conv)].sort((a, b) => Number(isStaff(b)) - Number(isStaff(a)));
  const participants = conv.participants || [];

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="relative px-4 py-3 border-b border-white/[0.06] flex items-center gap-3" ref={membersRef}>
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to chats"
          className="lg:hidden -ml-1 p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <ChatAvatar conv={conv} />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-white truncate">{conversationName(conv)}</h2>
          <p className="text-xs text-zinc-500 truncate">
            {conversationMeta(conv)} · Started {startedOn(conv.created_at)}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setMembersOpen((o) => !o)}
          aria-expanded={membersOpen}
          className={`shrink-0 inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border text-xs font-medium transition-colors ${
            membersOpen ? "border-[#facc15]/40 bg-[#facc15]/10 text-zinc-100" : "border-white/10 text-zinc-300 hover:bg-white/5"
          }`}
        >
          <Users className="w-3.5 h-3.5" /> Members
          <span className="text-zinc-500">{participants.length}</span>
        </button>

        {membersOpen && (
          <div
            role="dialog"
            aria-label="Members"
            className="absolute right-3 top-full mt-1 z-20 w-[min(22rem,calc(100%-1.5rem))] max-h-[60vh] overflow-y-auto rounded-xl border border-white/10 bg-[#18181b] shadow-2xl shadow-black/50 p-1.5"
          >
            {members.length === 0 ? (
              <p className="px-3 py-3 text-xs text-zinc-500">No members.</p>
            ) : (
              members.map((u) => (
                <div key={u.id} className="flex items-center gap-2.5 px-2.5 py-2 rounded-lg hover:bg-white/[0.04]">
                  <PersonAvatar user={u} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-zinc-100 truncate">{nameOf(u)}</p>
                    <p className="text-[11px] text-zinc-500 truncate">{u.phone_number || u.email || `@${u.username}`}</p>
                  </div>
                  <RoleTag user={u} />
                </div>
              ))
            )}
          </div>
        )}
      </div>

      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto bg-zinc-950/60 px-3 sm:px-5 py-4">
        {phase === "loading" ? (
          <div role="status" className="h-full flex flex-col items-center justify-center gap-3 text-zinc-500">
            <Loader2 className="w-5 h-5 animate-spin text-[#facc15]" />
            <span className="text-xs">Loading messages…</span>
          </div>
        ) : phase === "failed" ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-center px-6">
            <AlertTriangle className="w-7 h-7 text-rose-400" />
            <p className="text-sm font-medium text-zinc-200">Couldn&apos;t open this chat</p>
            <p className="text-xs text-zinc-500">{loadError}</p>
            <button
              type="button"
              onClick={() => {
                setPhase("loading");
                setAttempt((n) => n + 1);
              }}
              className="mt-2 px-3.5 py-1.5 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5"
            >
              Try again
            </button>
          </div>
        ) : messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-center px-6">
            <MessageSquare className="w-8 h-8 text-zinc-600" />
            <p className="text-sm font-medium text-zinc-300">No messages yet</p>
            <p className="text-xs text-zinc-500">Nobody has written in this chat.</p>
          </div>
        ) : (
          <div className="space-y-1">
            {olderAvailable && (
              <div className="flex justify-center pb-3">
                <button
                  type="button"
                  onClick={loadOlder}
                  disabled={loadingOlder}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-white/10 bg-zinc-900 text-xs text-zinc-300 hover:text-white hover:border-white/20 disabled:opacity-60"
                >
                  {loadingOlder && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Load earlier messages
                </button>
              </div>
            )}
            {items.map((item) =>
              item.kind === "day" ? (
                <div key={item.key} className="flex justify-center py-2.5">
                  <span className="px-2.5 py-0.5 rounded-full bg-zinc-900 border border-white/[0.06] text-[11px] font-medium text-zinc-400">
                    {item.label}
                  </span>
                </div>
              ) : (
                <MessageBubble
                  key={item.key}
                  message={item.message}
                  side={sideOf(conv, item.message)}
                  showSender={item.showSender}
                  opening={openingFile === item.message.id}
                  onOpenFile={openFile}
                  onModerate={(action) => setModeration({ message: item.message, action })}
                />
              ),
            )}
          </div>
        )}
      </div>

      <form
        className="px-3 sm:px-4 pt-3 pb-2.5 border-t border-white/[0.06]"
        onSubmit={(e) => {
          e.preventDefault();
          sendReply();
        }}
      >
        {replyError && (
          <p role="alert" className="mb-2 text-xs text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
            {replyError}
          </p>
        )}
        <div className="flex items-end gap-2">
          <textarea
            aria-label="Reply"
            value={reply}
            onChange={(e) => {
              setReply(e.target.value);
              if (replyError) setReplyError("");
            }}
            onKeyDown={(e) => {
              // Enter sends, Shift+Enter starts a new line (not while typing with a language keyboard).
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                sendReply();
              }
            }}
            rows={Math.min(5, Math.max(1, reply.split("\n").length))}
            maxLength={4000}
            disabled={phase !== "ready"}
            placeholder="Write a reply…"
            className="flex-1 min-w-0 resize-none px-3.5 py-2 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white leading-relaxed placeholder:text-zinc-500 focus:outline-none focus:border-[#facc15]/60 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={!reply.trim() || sending || phase !== "ready"}
            className="shrink-0 inline-flex items-center gap-1.5 h-[38px] px-4 rounded-xl bg-[#facc15] text-black text-sm font-semibold hover:bg-[#fde047] disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {sending ? <Loader2 className="w-4 h-4 animate-spin" /> : <SendHorizontal className="w-4 h-4" />}
            Send
          </button>
        </div>
        <p className="mt-2 flex items-start gap-1.5 text-[11px] text-zinc-500">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0 mt-px" aria-hidden="true" />
          <span>
            Your reply shows your name with &ldquo;(Admin)&rdquo; and everyone in the chat gets a notification. Opening a chat and
            replying are recorded in the audit log. Use the eye icon beside a message to hide it.
          </span>
        </p>
      </form>

      {moderation && (
        <ModerationDialog
          {...moderation}
          onClose={() => setModeration(null)}
          onDone={(updated) => {
            setMessages((cur) => cur.map((m) => (m.id === updated.id ? updated : m)));
            setModeration(null);
            onToast(moderation.action === "soft_delete" ? "Message hidden from the chat." : "Message is visible in the chat again.");
          }}
        />
      )}
    </div>
  );
}

function MessageBubble({
  message: m,
  side,
  showSender,
  opening,
  onOpenFile,
  onModerate,
}: {
  message: AdminMessage;
  side: "left" | "right";
  showSender: boolean;
  opening: boolean;
  onOpenFile: (m: AdminMessage) => void;
  onModerate: (action: "soft_delete" | "restore") => void;
}) {
  if (m.message_type === "SYSTEM") {
    return (
      <div className="flex justify-center py-1">
        <span className="px-2.5 py-1 rounded-full bg-white/[0.04] text-[11px] text-zinc-400">
          {m.content} · {messageTime(m.created_at)}
        </span>
      </div>
    );
  }
  const right = side === "right";
  const hidden = m.is_deleted;
  const isImage = m.attachment_mime_type?.startsWith("image/");
  return (
    <div className={`group flex gap-2 ${right ? "flex-row-reverse" : ""} ${showSender ? "pt-2.5" : ""}`} data-testid={`message-${m.id}`} data-side={side}>
      <div className="w-8 shrink-0">{showSender && <PersonAvatar user={m.sender} />}</div>
      <div className={`min-w-0 max-w-[78%] sm:max-w-[70%] flex flex-col ${right ? "items-end" : "items-start"}`}>
        {showSender && (
          <p className={`mb-1 px-1 text-[11px] ${right ? "text-right" : ""}`}>
            <span className="font-semibold text-zinc-200">{nameOf(m.sender)}</span>
            <span className="text-zinc-500"> · {roleOf(m.sender)}</span>
          </p>
        )}
        <div className={`flex items-center gap-1.5 max-w-full ${right ? "flex-row-reverse" : ""}`}>
          <div
            className={`min-w-0 rounded-2xl px-3.5 py-2 border ${
              hidden
                ? "border-dashed border-rose-500/40 bg-rose-500/[0.06]"
                : right
                  ? "border-[#facc15]/15 bg-[#facc15]/[0.08]"
                  : "border-white/[0.06] bg-zinc-800/60"
            } ${right ? "rounded-tr-md" : "rounded-tl-md"}`}
          >
            {!!m.report_count && !hidden && (
              <p className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-rose-300">
                <Flag className="w-3 h-3" aria-hidden="true" /> Reported by {m.report_count} {m.report_count === 1 ? "person" : "people"}
              </p>
            )}
            {hidden && (
              <p className="mb-1 flex items-center gap-1 text-[11px] font-semibold text-rose-300">
                <EyeOff className="w-3 h-3" aria-hidden="true" /> Hidden from the chat
                {m.deleted_by?.username ? <span className="font-normal text-rose-300/80"> by {m.deleted_by.username}</span> : null}
              </p>
            )}
            {m.content && (
              <p className={`text-sm leading-relaxed whitespace-pre-wrap break-words ${hidden ? "text-zinc-400 italic" : "text-zinc-100"}`}>
                {m.content}
              </p>
            )}
            {m.has_attachment && (
              <div className="mt-2 flex items-center gap-2.5 rounded-xl border border-white/10 bg-black/20 p-2 pr-2.5 max-w-xs">
                <span className="w-8 h-8 rounded-lg bg-white/5 text-[#facc15] flex items-center justify-center shrink-0">
                  {isImage ? <ImageIcon className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium text-zinc-100">{m.attachment_name || "Attachment"}</span>
                  <span className="block text-[10px] text-zinc-500">
                    {formatFileSize(m.attachment_size)}
                    {isImage ? " · image" : ""}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => onOpenFile(m)}
                  disabled={opening}
                  className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold text-[#facc15] hover:underline disabled:opacity-60"
                >
                  {opening ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />} Open
                </button>
              </div>
            )}
            {hidden && m.moderation_reason && <p className="mt-1.5 text-[11px] text-rose-300/90">Reason: {m.moderation_reason}</p>}
            <p className="mt-1 text-right text-[10px] text-zinc-500">{messageTime(m.created_at)}</p>
          </div>
          <button
            type="button"
            onClick={() => onModerate(hidden ? "restore" : "soft_delete")}
            aria-label={hidden ? "Show this message again" : "Hide this message"}
            title={hidden ? "Show this message again" : "Hide this message"}
            className={`shrink-0 p-1.5 rounded-lg transition-opacity focus:opacity-100 ${
              hidden
                ? "text-emerald-400 hover:bg-emerald-500/10"
                : "opacity-40 group-hover:opacity-100 [@media(hover:none)]:opacity-100 text-zinc-500 hover:text-rose-300 hover:bg-rose-500/10"
            }`}
          >
            {hidden ? <RotateCcw className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
}

const QUICK_REASONS = ["Spam", "Rude or abusive", "Shares personal details", "Not related to the class"];

function ModerationDialog({
  message,
  action,
  onClose,
  onDone,
}: Moderation & { onClose: () => void; onDone: (updated: AdminMessage) => void }) {
  const titleId = useId();
  const reasonId = useId();
  const hide = action === "soft_delete";
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const submit = async () => {
    if (hide && !reason.trim()) {
      setError("Write why it is hidden. The reason is kept in the audit log.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      onDone(await moderateAdminMessage(message.id, action, reason.trim()));
    } catch (e) {
      setError(errorText(e, "Could not change this message. Please try again."));
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-900 shadow-2xl">
        <div className="px-5 pt-5 pb-3 flex items-start gap-3">
          <span
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              hide ? "bg-rose-500/10 text-rose-400" : "bg-emerald-500/10 text-emerald-400"
            }`}
          >
            {hide ? <EyeOff className="w-4 h-4" /> : <RotateCcw className="w-4 h-4" />}
          </span>
          <div className="flex-1 min-w-0">
            <h3 id={titleId} className="text-base font-bold text-white">
              {hide ? "Hide this message?" : "Show this message again?"}
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              {hide
                ? "People in this chat won't see it any more. Admins can still read it here and show it again later."
                : "People in this chat will see it again."}
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="p-1 rounded-lg text-zinc-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-5 pb-4 space-y-3">
          <div className="rounded-xl border border-white/[0.06] bg-zinc-950/60 px-3 py-2.5">
            <p className="text-[11px] text-zinc-500 mb-1">
              {nameOf(message.sender)} · {roleOf(message.sender)} · {messageTime(message.created_at)}
            </p>
            <p className="text-sm text-zinc-200 whitespace-pre-wrap break-words max-h-28 overflow-y-auto">
              {message.content || message.attachment_name || "(file)"}
            </p>
          </div>

          {hide && (
            <div>
              <label htmlFor={reasonId} className="block text-[13px] font-medium text-zinc-300 mb-1.5">
                Reason
              </label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {QUICK_REASONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => {
                      setReason(r);
                      setError("");
                    }}
                    className={`px-2.5 py-1 rounded-full border text-xs transition-colors ${
                      reason === r ? "border-[#facc15] bg-[#facc15] text-black font-semibold" : "border-white/10 text-zinc-300 hover:border-white/30"
                    }`}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <textarea
                id={reasonId}
                rows={2}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  setError("");
                }}
                placeholder="Or write your own reason"
                className="w-full px-3 py-2 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#facc15]/70"
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
              {error}
            </p>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-white/[0.06] flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="px-4 py-2 rounded-xl text-sm text-zinc-300 hover:text-white hover:bg-white/5">
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={busy}
            className={`px-4 py-2 rounded-xl text-sm font-bold flex items-center gap-2 disabled:opacity-60 ${
              hide ? "bg-rose-600 hover:bg-rose-500 text-white" : "bg-emerald-600 hover:bg-emerald-500 text-white"
            }`}
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            {hide ? "Hide message" : "Show again"}
          </button>
        </div>
      </div>
    </div>
  );
}
