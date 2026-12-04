"use client";

import { useId, useState } from "react";

/**
 * Class time picker with an explicit AM / PM choice, so nobody books 9 AM
 * when they meant 9 PM. Value in and out is the 24-hour "HH:MM" string the
 * scheduling code already uses; it stays "" until an hour and AM/PM are picked.
 */
type Period = "AM" | "PM" | "";
type Parts = { hour: string; minute: string; period: Period };

const EMPTY: Parts = { hour: "", minute: "00", period: "" };
const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 1));
const MINUTE_STEPS = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, "0"));

export function to12h(value: string): Parts {
  const m = /^(\d{1,2}):(\d{2})/.exec(value || "");
  if (!m) return EMPTY;
  const h = Number(m[1]);
  return { hour: String(h % 12 || 12), minute: m[2], period: h >= 12 ? "PM" : "AM" };
}

export function to24h({ hour, minute, period }: Parts): string {
  if (!hour || !period) return "";
  const h = (Number(hour) % 12) + (period === "PM" ? 12 : 0);
  return `${String(h).padStart(2, "0")}:${minute || "00"}`;
}

/** "21:05" -> "9:05 PM" */
export function formatTime12h(value: string): string {
  const p = to12h(value);
  return p.period ? `${p.hour}:${p.minute} ${p.period}` : value;
}

const selectCls =
  "px-2 py-2 bg-zinc-950 border border-white/10 rounded-xl text-white text-sm focus:outline-none focus:border-[#facc15]";

export default function TimeInput12h({
  value,
  onChange,
  required,
}: {
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
}) {
  const name = useId();
  // Half-picked time (e.g. hour chosen, AM/PM not yet) lives here until complete.
  const [draft, setDraft] = useState<Parts>(EMPTY);
  const parts = value ? to12h(value) : draft;

  const update = (patch: Partial<Parts>) => {
    const next = { ...parts, ...patch };
    const v = to24h(next);
    setDraft(v ? EMPTY : next);
    onChange(v);
  };

  // Keep an exact minute (e.g. the default "now + 15 min") selectable.
  const minutes = MINUTE_STEPS.includes(parts.minute) ? MINUTE_STEPS : [...MINUTE_STEPS, parts.minute].sort();

  return (
    <div className="flex items-center gap-1.5">
      <select
        aria-label="Hour"
        required={required}
        value={parts.hour}
        onChange={(e) => update({ hour: e.target.value })}
        className={`${selectCls} flex-1 min-w-0`}
      >
        <option value="" disabled>
          Hr
        </option>
        {HOURS.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </select>
      <span className="text-zinc-400 font-bold">:</span>
      <select
        aria-label="Minute"
        value={parts.minute}
        onChange={(e) => update({ minute: e.target.value })}
        className={`${selectCls} flex-1 min-w-0`}
      >
        {minutes.map((m) => (
          <option key={m} value={m}>
            {m}
          </option>
        ))}
      </select>
      <div role="radiogroup" aria-label="AM or PM" className="flex shrink-0 rounded-xl border border-white/10 overflow-hidden">
        {(["AM", "PM"] as const).map((p) => (
          <label key={p} className="cursor-pointer">
            <input
              type="radio"
              name={name}
              value={p}
              checked={parts.period === p}
              onChange={() => update({ period: p })}
              required={required}
              className="peer sr-only"
            />
            <span className="block px-2.5 py-2 text-sm font-bold bg-zinc-950 text-zinc-400 hover:text-white peer-checked:bg-[#facc15] peer-checked:text-black peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-[#facc15]">
              {p}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
