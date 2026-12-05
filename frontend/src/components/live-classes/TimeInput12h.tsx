"use client";

import { useId, useState } from "react";
import { Clock } from "lucide-react";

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

// One box that matches the form's other inputs (same height, border and focus colour).
const boxCls =
  "flex items-center gap-1 w-full h-[38px] pl-3 pr-1 bg-zinc-950 border border-white/10 rounded-xl text-white text-sm focus-within:border-[#facc15] transition-colors";
const selectCls =
  "h-7 w-9 shrink-0 appearance-none bg-transparent text-center text-sm font-semibold tabular-nums text-white rounded-md cursor-pointer hover:bg-white/10 focus:outline-none focus-visible:bg-white/10 focus-visible:ring-1 focus-visible:ring-[#facc15] invalid:text-zinc-500";
const two = (n: string) => n.padStart(2, "0");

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
    <div className={boxCls}>
      <Clock className="w-4 h-4 text-zinc-500 shrink-0 mr-1" aria-hidden />
      <select
        aria-label="Hour"
        required={required}
        value={parts.hour}
        onChange={(e) => update({ hour: e.target.value })}
        className={selectCls}
      >
        <option value="" disabled className="bg-zinc-900">
          --
        </option>
        {HOURS.map((h) => (
          <option key={h} value={h} className="bg-zinc-900">
            {two(h)}
          </option>
        ))}
      </select>
      <span className="text-zinc-500 font-bold" aria-hidden>
        :
      </span>
      <select
        aria-label="Minute"
        value={parts.minute}
        onChange={(e) => update({ minute: e.target.value })}
        className={selectCls}
      >
        {minutes.map((m) => (
          <option key={m} value={m} className="bg-zinc-900">
            {two(m)}
          </option>
        ))}
      </select>
      <div role="radiogroup" aria-label="AM or PM" className="ml-auto flex shrink-0 gap-0.5 rounded-lg bg-white/[0.06] p-0.5">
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
            <span className="block px-2 py-1 rounded-md text-xs font-bold leading-4 text-zinc-400 hover:text-white peer-checked:bg-[#facc15] peer-checked:text-black peer-focus-visible:ring-1 peer-focus-visible:ring-[#facc15]">
              {p}
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
