"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, PlusCircle, Search, X } from "lucide-react";
import { matchesAllWords, searchWords } from "@/lib/textSearch";

export type PillOption = { value: string; label: string; hint?: string };

const MAX_SHOWN = 100;

// One filter in a toolbar: a dashed "+ Label" button while unused, and a
// solid "Label | value" button with a remove (x) once set. Clicking it opens a
// small panel under the button, in a fixed layer so a clipped card never cuts it.
// variant "plain" is a neutral "Label | value" button (e.g. the sort order).
export function FilterPill({
  label,
  valueLabel,
  title,
  onClear,
  width = 288,
  align = "left",
  icon,
  variant = "filter",
  panelLabel,
  children,
}: {
  label: string;
  valueLabel?: string | null;
  title?: string;
  onClear?: () => void;
  width?: number;
  align?: "left" | "right";
  icon?: ReactNode;
  variant?: "filter" | "plain";
  panelLabel?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, width });
  const groupRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const plain = variant === "plain";
  const active = !!valueLabel && !plain;

  const triggerId = useId();
  // Found by id (not the ref): panels get this function while rendering.
  const close = (refocus = false) => {
    setOpen(false);
    if (refocus) document.getElementById(triggerId)?.focus();
  };

  const toggle = () => {
    if (open) return close();
    const r = (groupRef.current || triggerRef.current)?.getBoundingClientRect();
    if (r) {
      const w = Math.min(width, window.innerWidth - 16);
      const left = align === "right" ? r.right - w : r.left;
      setPos({ top: r.bottom + 6, left: Math.max(8, Math.min(left, window.innerWidth - w - 8)), width: w });
    }
    setOpen(true);
  };

  // Close on a click elsewhere, Escape, resize, and when the page (not the panel) scrolls.
  useEffect(() => {
    if (!open) return;
    const inside = (t: EventTarget | null) =>
      t instanceof Node && !!(panelRef.current?.contains(t) || groupRef.current?.contains(t));
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target)) close();
    };
    const onScroll = (e: Event) => {
      if (!inside(e.target)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close(true);
      }
    };
    const onResize = () => close();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      ref={groupRef}
      className={`inline-flex items-center h-8 rounded-full border text-xs transition-colors ${
        plain
          ? "border-white/10 hover:border-white/25 hover:bg-white/[0.03]"
          : active
            ? "border-[#facc15]/40 bg-[#facc15]/[0.08]"
            : "border-dashed border-white/20 hover:border-white/40 hover:bg-white/[0.03]"
      } ${open ? "ring-2 ring-[#facc15]/25" : ""}`}
    >
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        onClick={toggle}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={valueLabel ? `${label}: ${valueLabel}` : label}
        title={title}
        className={`h-full inline-flex items-center gap-1.5 rounded-full font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-[#facc15]/60 ${
          active ? "pl-3 pr-2 text-zinc-100" : plain ? "px-3 text-zinc-300 hover:text-zinc-100" : "px-3 text-zinc-400 hover:text-zinc-100"
        }`}
      >
        {(!active || plain) && (icon ?? <PlusCircle className="w-3.5 h-3.5" />)}
        <span className={active || plain ? "text-zinc-400" : ""}>{label}</span>
        {(active || (plain && valueLabel)) && (
          <>
            <span className="w-px h-3.5 bg-white/15" aria-hidden="true" />
            <span className="max-w-[200px] truncate font-semibold text-zinc-100">{valueLabel}</span>
          </>
        )}
        <ChevronDown className={`w-3 h-3 opacity-60 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {active && onClear && (
        <button
          type="button"
          onClick={onClear}
          aria-label={`Remove ${label} filter`}
          className="mr-1.5 p-0.5 rounded-full text-zinc-400 hover:text-zinc-100 hover:bg-white/10"
        >
          <X className="w-3 h-3" />
        </button>
      )}
      {open && (
        <div
          ref={panelRef}
          role="dialog"
          aria-label={panelLabel || `${label} filter`}
          className="fixed z-[70] rounded-xl bg-[#18181b] border border-white/10 shadow-2xl shadow-black/50 overflow-hidden text-left"
          style={{ top: pos.top, left: pos.left, width: pos.width }}
        >
          {children(() => close(true))}
        </div>
      )}
    </div>
  );
}

// A pick-one list for a filter panel, with an optional search box (pass
// searchPlaceholder) and an optional first "all" row (pass allLabel; its value is "").
// Arrow keys move, Enter picks.
export function OptionList({
  label,
  options,
  value,
  onSelect,
  allLabel,
  searchPlaceholder,
}: {
  label: string;
  options: PillOption[];
  value: string;
  onSelect: (value: string) => void;
  allLabel?: string;
  searchPlaceholder?: string;
}) {
  const searchable = !!searchPlaceholder;
  const [query, setQuery] = useState("");
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  const matches = useMemo(() => {
    const words = searchWords(query);
    return options.filter((o) => matchesAllWords(words, [o.label, o.hint, o.value]));
  }, [options, query]);
  const rows: PillOption[] = useMemo(
    () => [...(allLabel && !query.trim() ? [{ value: "", label: allLabel }] : []), ...matches.slice(0, MAX_SHOWN)],
    [matches, query, allLabel],
  );
  const [active, setActive] = useState(() => Math.max(0, rows.findIndex((o) => o.value === value)));

  const typed = useRef(false);
  useEffect(() => {
    if (typed.current) setActive(0);
    typed.current = true;
  }, [query]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [active]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(rows.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (rows[active]) onSelect(rows[active].value);
    }
  };

  return (
    <div onKeyDown={onKeyDown}>
      {searchable && (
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
              placeholder={searchPlaceholder}
              className="w-full h-8 pl-8 pr-2 bg-black border border-white/10 rounded-lg text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#facc15]"
            />
          </div>
        </div>
      )}
      <ul
        ref={listRef}
        id={listId}
        role="listbox"
        aria-label={label}
        tabIndex={searchable ? -1 : 0}
        autoFocus={!searchable}
        aria-activedescendant={!searchable && rows[active] ? `${listId}-${active}` : undefined}
        className="max-h-72 overflow-y-auto py-1 focus:outline-none"
      >
        {rows.length === 0 && <li className="px-3 py-3 text-xs text-zinc-500">No match.</li>}
        {rows.map((o, i) => {
          const selected = o.value === value;
          return (
            <li
              key={o.value || "__all"}
              id={`${listId}-${i}`}
              data-index={i}
              role="option"
              aria-selected={selected}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelect(o.value)}
              className={`flex items-start gap-2 px-3 py-2 cursor-pointer text-xs ${i === active ? "bg-white/[0.07] text-zinc-100" : "text-zinc-300"}`}
            >
              <Check className={`w-3.5 h-3.5 mt-0.5 shrink-0 ${selected ? "text-[#facc15]" : "opacity-0"}`} />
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
  );
}

// Tap-to-choose chips for a short list of choices (one selected).
export function ChoiceChips({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: PillOption[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value || "__any"}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(o.value)}
            className={`px-2.5 py-1 rounded-full border text-xs transition-colors ${
              on
                ? "bg-[#facc15] border-[#facc15] text-black font-semibold"
                : "border-white/10 text-zinc-300 hover:border-white/30 hover:text-zinc-100"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
