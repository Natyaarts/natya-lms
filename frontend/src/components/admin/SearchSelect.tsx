"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { matchesAllWords, searchWords } from "@/lib/textSearch";
import type { PickerOption } from "@/lib/adminClassHistory";

const MAX_SHOWN = 100;

// A dropdown with a search box, for long lists (courses, batches, teachers).
// value "" means "all" (the first row). The list opens below the button in a
// fixed layer, so a scrolling or clipped container never cuts it off.
export default function SearchSelect({
  label,
  value,
  options,
  onChange,
  allLabel,
  searchPlaceholder,
  className = "",
}: {
  label: string;
  value: string;
  options: PickerOption[];
  onChange: (value: string) => void;
  allLabel: string;
  searchPlaceholder: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number }>({ top: 0, left: 0, width: 0 });
  const buttonRef = useRef<HTMLButtonElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const selected = options.find((o) => o.value === value);
  const current = value ? selected?.label || allLabel : allLabel;

  const matches = useMemo(() => {
    const words = searchWords(query);
    return options.filter((o) => matchesAllWords(words, [o.label, o.hint, o.value]));
  }, [options, query]);
  const rows: PickerOption[] = useMemo(
    () => [...(query.trim() ? [] : [{ value: "", label: allLabel }]), ...matches.slice(0, MAX_SHOWN)],
    [matches, query, allLabel],
  );

  const close = (refocus = false) => {
    setOpen(false);
    setQuery("");
    if (refocus) buttonRef.current?.focus();
  };

  const choose = (v: string) => {
    onChange(v);
    close(true);
  };

  const openList = () => {
    const r = buttonRef.current?.getBoundingClientRect();
    if (r) {
      const width = Math.max(r.width, 300);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      setPos({ top: r.bottom + 6, left, width });
    }
    setActive(Math.max(0, rows.findIndex((o) => o.value === value)));
    setOpen(true);
  };

  // Close on a click elsewhere, on resize, and when the page (not the list) scrolls.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (layerRef.current?.contains(t) || buttonRef.current?.contains(t)) return;
      close();
    };
    const onScroll = (e: Event) => {
      if (layerRef.current && e.target instanceof Node && layerRef.current.contains(e.target)) return;
      close();
    };
    const onResize = () => close();
    document.addEventListener("mousedown", onDown);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(rows.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (rows[active]) choose(rows[active].value);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "Tab") {
      close();
    }
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => (open ? close() : openList())}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${current}`}
        data-field=""
        className={`w-full flex items-center justify-between gap-2 bg-black border rounded-xl px-3 py-2 text-xs text-left transition-colors focus:outline-none focus:border-[#facc15] ${
          value ? "border-[#facc15]/40 text-white" : "border-white/10 text-zinc-300"
        } ${className}`}
      >
        <span className="truncate">{current}</span>
        <ChevronDown className={`w-3.5 h-3.5 shrink-0 text-zinc-500 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div
          ref={layerRef}
          className="fixed z-[70] rounded-xl bg-[#18181b] border border-white/10 shadow-2xl shadow-black/50 overflow-hidden"
          style={{ top: pos.top, left: pos.left, width: pos.width }}
        >
          <div className="p-2 border-b border-white/[0.06]">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                autoFocus
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
                aria-label={searchPlaceholder}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={searchPlaceholder}
                className="w-full pl-8 pr-2 py-1.5 bg-black border border-white/10 rounded-lg text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#facc15]"
              />
            </div>
          </div>
          <ul ref={listRef} id={listId} role="listbox" aria-label={label} className="max-h-72 overflow-y-auto py-1">
            {rows.length === 0 && <li className="px-3 py-3 text-xs text-zinc-500">No match.</li>}
            {rows.map((o, i) => {
              const isSelected = o.value === value;
              return (
                <li
                  key={o.value || "__all"}
                  id={`${listId}-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(o.value)}
                  className={`flex items-start gap-2 px-3 py-2 cursor-pointer text-xs ${i === active ? "bg-white/[0.07] text-white" : "text-zinc-300"}`}
                >
                  <Check className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${isSelected ? "text-[#facc15]" : "opacity-0"}`} />
                  <span className="min-w-0">
                    <span className="block truncate">{o.label}</span>
                    {o.hint && <span className="block truncate text-[11px] text-zinc-500">{o.hint}</span>}
                  </span>
                </li>
              );
            })}
            {matches.length > MAX_SHOWN && (
              <li className="px-3 py-2 text-[11px] text-zinc-500">
                Showing {MAX_SHOWN} of {matches.length}. Type to narrow down.
              </li>
            )}
          </ul>
        </div>
      )}
    </>
  );
}
