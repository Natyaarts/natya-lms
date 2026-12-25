"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle, Clock, Flag, Loader2, MessageSquare, MessagesSquare, RefreshCw, Search, X } from "lucide-react";
import { fetchAdminConversations, type AdminConversation, type AdminMessage } from "@/lib/adminChatApi";
import { CHAT_TYPE_OPTIONS, conversationMeta, conversationName, listTime, type ChatType } from "@/lib/adminChat";
import { ChoiceChips } from "@/components/admin/FilterPill";
import { ChatAvatar } from "@/components/admin/chat/ChatBits";
import ChatThread from "@/components/admin/chat/ChatThread";

const PAGE_SIZE = 30;

type ListFilters = { search: string; type: "ALL" | ChatType; hideEmpty: boolean; waitingOnly: boolean; reportedOnly: boolean };

export default function AdminChatPage() {
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<ListFilters>({ search: "", type: "ALL", hideEmpty: true, waitingOnly: false, reportedOnly: false });
  const [reloadKey, setReloadKey] = useState(0);
  const [rows, setRows] = useState<AdminConversation[]>([]);
  const [count, setCount] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadedKey, setLoadedKey] = useState("");
  const [listError, setListError] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const [selected, setSelected] = useState<AdminConversation | null>(null);
  const [toast, setToast] = useState("");
  const seq = useRef(0);

  // The list is (re)loaded whenever this changes; until it has, the list shows as loading.
  const wantKey = JSON.stringify([filters, reloadKey]);
  const loading = loadedKey !== wantKey;

  // Search after a short pause in typing.
  useEffect(() => {
    const q = query.trim();
    if (q === filters.search) return;
    const t = setTimeout(() => setFilters((f) => ({ ...f, search: q })), 350);
    return () => clearTimeout(t);
  }, [query, filters.search]);

  useEffect(() => {
    const mine = ++seq.current;
    const key = JSON.stringify([filters, reloadKey]);
    fetchAdminConversations({
      page: 1,
      page_size: PAGE_SIZE,
      search: filters.search || undefined,
      type: filters.type,
      has_messages: filters.hideEmpty ? true : undefined,
      waiting: filters.waitingOnly || undefined,
      reported: filters.reportedOnly || undefined,
    }).then(
      (data) => {
        if (mine !== seq.current) return;
        setRows(data.results);
        setCount(data.count);
        setPage(1);
        setHasMore(!!data.next);
        setListError("");
        setLoadedKey(key);
      },
      (e: unknown) => {
        if (mine !== seq.current) return;
        setListError(e instanceof Error && e.message ? e.message : "Could not load the chats.");
        setLoadedKey(key);
      },
    );
  }, [filters, reloadKey]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(""), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const loadMore = async () => {
    const mine = seq.current;
    setLoadingMore(true);
    try {
      const data = await fetchAdminConversations({
        page: page + 1,
        page_size: PAGE_SIZE,
        search: filters.search || undefined,
        type: filters.type,
        has_messages: filters.hideEmpty ? true : undefined,
        waiting: filters.waitingOnly || undefined,
        reported: filters.reportedOnly || undefined,
      });
      if (mine !== seq.current) return;
      setRows((cur) => [...cur, ...data.results.filter((r) => !cur.some((c) => c.id === r.id))]);
      setPage((p) => p + 1);
      setHasMore(!!data.next);
      setCount(data.count);
    } catch (e) {
      setToast(e instanceof Error && e.message ? e.message : "Could not load more chats.");
    } finally {
      setLoadingMore(false);
    }
  };

  const clearSearch = () => {
    setQuery("");
    setFilters((f) => ({ ...f, search: "" }));
  };

  // After an admin reply: the row shows it as the latest message and is no longer waiting.
  const markReplied = (m: AdminMessage) => {
    const update = (c: AdminConversation): AdminConversation =>
      c.id === m.conversation
        ? { ...c, last_message_at: m.created_at, last_message_preview: m.content, message_count: c.message_count + 1, waiting_for_reply: false }
        : c;
    setRows((cur) => {
      const next = cur.map(update);
      const i = next.findIndex((c) => c.id === m.conversation);
      return i > 0 ? [next[i], ...next.slice(0, i), ...next.slice(i + 1)] : next;
    });
    setSelected((cur) => (cur ? update(cur) : cur));
  };

  const showEmptyChats = () => setFilters((f) => ({ ...f, hideEmpty: false }));

  return (
    <div className="max-w-[1600px] mx-auto pb-8 space-y-5">
      {toast && (
        <div role="status" className="fixed top-6 right-6 z-[60] flex items-center gap-2 px-4 py-3 rounded-xl bg-zinc-900 border border-white/10 text-zinc-100 shadow-xl shadow-black/40 text-sm">
          <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      <div className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2.5">
            <MessageSquare className="w-6 h-6 text-[#facc15]" />
            Chat Management
          </h1>
          <p className="text-sm text-zinc-400 mt-1">
            Read the chats between students, teachers and mentors. Hide a message if it shouldn&apos;t be there.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setReloadKey((k) => k + 1)}
          disabled={loading}
          className="inline-flex items-center gap-2 h-9 px-3.5 rounded-xl border border-white/10 bg-zinc-900 text-sm font-medium text-zinc-200 hover:bg-white/5 disabled:opacity-60"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(320px,420px)_minmax(0,1fr)] rounded-2xl border border-white/[0.08] bg-zinc-900 overflow-hidden h-[calc(100dvh-210px)] min-h-[540px]">
        {/* Chat list */}
        <aside className={`min-h-0 min-w-0 flex-col lg:border-r border-white/[0.06] ${selected ? "hidden lg:flex" : "flex"}`}>
          <div className="p-3 space-y-2.5 border-b border-white/[0.06]">
            <div className="relative">
              <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search name, phone, course or batch #"
                aria-label="Search chats"
                className="w-full h-9 pl-9 pr-8 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#facc15]/60"
              />
              {query && (
                <button
                  type="button"
                  onClick={clearSearch}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <ChoiceChips
              label="Chat type"
              options={CHAT_TYPE_OPTIONS}
              value={filters.type}
              onChange={(v) => setFilters((f) => ({ ...f, type: v as ListFilters["type"] }))}
            />
            <div className="flex items-center justify-between gap-x-3 gap-y-1.5 flex-wrap text-xs">
              <span className="text-zinc-500" data-testid="chat-count">
                {count === null ? "Loading…" : `${count.toLocaleString("en-IN")} chat${count === 1 ? "" : "s"}`}
              </span>
              <span className="flex items-center gap-3 ml-auto">
                <ToggleSwitch
                  label="Reported"
                  on={filters.reportedOnly}
                  onToggle={() => setFilters((f) => ({ ...f, reportedOnly: !f.reportedOnly }))}
                />
                <ToggleSwitch
                  label="Waiting for reply"
                  on={filters.waitingOnly}
                  onToggle={() => setFilters((f) => ({ ...f, waitingOnly: !f.waitingOnly }))}
                />
                <ToggleSwitch
                  label="Hide empty chats"
                  on={filters.hideEmpty}
                  onToggle={() => setFilters((f) => ({ ...f, hideEmpty: !f.hideEmpty }))}
                />
              </span>
            </div>
          </div>

          <div className={`flex-1 min-h-0 overflow-y-auto transition-opacity ${loading && count !== null ? "opacity-60" : ""}`} aria-busy={loading}>
            {listError && !loading ? (
              <div className="p-8 text-center space-y-2">
                <p className="text-sm font-medium text-rose-300">Couldn&apos;t load the chats</p>
                <p className="text-xs text-zinc-500">{listError}</p>
                <button
                  type="button"
                  onClick={() => setReloadKey((k) => k + 1)}
                  className="mt-1 px-3.5 py-1.5 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5"
                >
                  Try again
                </button>
              </div>
            ) : count === null ? (
              <div className="p-3 space-y-3 animate-pulse" role="status">
                <span className="sr-only">Loading chats…</span>
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="flex gap-3 px-1">
                    <div className="w-10 h-10 rounded-full bg-white/5" />
                    <div className="flex-1 space-y-2 py-1">
                      <div className="h-3 w-2/3 rounded bg-white/10" />
                      <div className="h-2.5 w-1/2 rounded bg-white/5" />
                    </div>
                  </div>
                ))}
              </div>
            ) : rows.length === 0 ? (
              <div className="p-8 text-center space-y-2">
                <MessagesSquare className="w-8 h-8 text-zinc-600 mx-auto" />
                <p className="text-sm font-medium text-zinc-300">No chats found</p>
                <p className="text-xs text-zinc-500">
                  {filters.search
                    ? "Nothing matches this search."
                    : filters.waitingOnly
                      ? "No student is waiting for a reply."
                      : filters.hideEmpty
                      ? "No chat of this kind has messages yet. Empty chats are hidden."
                      : "There are no chats of this kind yet."}
                </p>
                <div className="flex justify-center gap-2 pt-1">
                  {filters.search && (
                    <button type="button" onClick={clearSearch} className="px-3 py-1.5 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5">
                      Clear search
                    </button>
                  )}
                  {filters.waitingOnly && (
                    <button
                      type="button"
                      onClick={() => setFilters((f) => ({ ...f, waitingOnly: false }))}
                      className="px-3 py-1.5 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5"
                    >
                      Show all chats
                    </button>
                  )}
                  {filters.hideEmpty && !filters.waitingOnly && (
                    <button type="button" onClick={showEmptyChats} className="px-3 py-1.5 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5">
                      Show empty chats too
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <ul>
                {rows.map((c) => {
                  const active = selected?.id === c.id;
                  return (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => setSelected(c)}
                        aria-current={active ? "true" : undefined}
                        className={`relative w-full text-left flex gap-3 px-4 py-3 border-b border-white/[0.04] transition-colors ${
                          active ? "bg-[#facc15]/[0.07]" : "hover:bg-white/[0.03]"
                        }`}
                      >
                        {active && <span aria-hidden="true" className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r bg-[#facc15]" />}
                        <ChatAvatar conv={c} />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-baseline gap-2">
                            <span className="flex-1 truncate text-sm font-semibold text-zinc-100">{conversationName(c)}</span>
                            <span className="shrink-0 text-[11px] text-zinc-500">{listTime(c.last_message_at || c.created_at)}</span>
                          </span>
                          <span className="block truncate text-[11px] text-zinc-500 mt-0.5">{conversationMeta(c)}</span>
                          <span className="flex items-center gap-2 mt-0.5">
                            <span className={`flex-1 truncate text-xs ${c.last_message_preview ? "text-zinc-400" : "text-zinc-600 italic"}`}>
                              {c.last_message_preview || "No messages yet"}
                            </span>
                            {!!c.reported_count && (
                              <span className="shrink-0 inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-1.5 py-px text-[10px] font-semibold text-rose-300">
                                <Flag className="w-3 h-3" aria-hidden="true" /> {c.reported_count} reported
                              </span>
                            )}
                            {c.waiting_for_reply && (
                              <span className="shrink-0 inline-flex items-center gap-1 rounded-md border border-amber-500/25 bg-amber-500/10 px-1.5 py-px text-[10px] font-semibold text-amber-300">
                                <Clock className="w-3 h-3" aria-hidden="true" /> Waiting for reply
                              </span>
                            )}
                            {c.message_count > 0 && (
                              <span
                                className="shrink-0 min-w-[20px] text-center rounded-full bg-white/[0.06] px-1.5 text-[10px] font-semibold text-zinc-400"
                                title={`${c.message_count} message${c.message_count === 1 ? "" : "s"}`}
                              >
                                {c.message_count}
                              </span>
                            )}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
                {hasMore && (
                  <li className="p-3 flex justify-center">
                    <button
                      type="button"
                      onClick={loadMore}
                      disabled={loadingMore}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-white/10 text-xs text-zinc-300 hover:text-white hover:border-white/20 disabled:opacity-60"
                    >
                      {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />} Show more chats
                    </button>
                  </li>
                )}
              </ul>
            )}
          </div>
        </aside>

        {/* Open chat */}
        <section className={`min-h-0 min-w-0 flex-col ${selected ? "flex" : "hidden lg:flex"}`}>
          {selected ? (
            <ChatThread
              key={`${selected.id}-${reloadKey}`}
              conversation={selected}
              onBack={() => setSelected(null)}
              onToast={setToast}
              onReplied={markReplied}
            />
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center text-center p-10 gap-3 bg-zinc-950/60">
              <span className="w-14 h-14 rounded-2xl bg-white/5 flex items-center justify-center">
                <MessagesSquare className="w-7 h-7 text-zinc-500" />
              </span>
              <p className="text-sm font-semibold text-zinc-200">Pick a chat to read it</p>
              <p className="text-xs text-zinc-500 max-w-xs">
                Messages show newest at the bottom. You can hide a message that shouldn&apos;t be there and show it again later.
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function ToggleSwitch({ label, on, onToggle }: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={onToggle}
      className="inline-flex items-center gap-2 text-zinc-400 hover:text-zinc-200 whitespace-nowrap"
    >
      {label}
      <span
        aria-hidden="true"
        className={`relative inline-flex h-4 w-7 rounded-full border transition-colors ${
          on ? "bg-emerald-500/80 border-emerald-400/50" : "bg-zinc-700 border-white/10"
        }`}
      >
        <span className={`absolute top-px h-3 w-3 rounded-full bg-white shadow transition-all ${on ? "left-[13px]" : "left-px"}`} />
      </span>
    </button>
  );
}
