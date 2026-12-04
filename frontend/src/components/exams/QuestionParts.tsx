"use client";

import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { countBlanks } from "@/lib/exams";
import { iconBtn, inputCls, labelCls } from "./ui";

// The parts of a question that depend on its type, as the teacher fills them in.

export interface PairRow {
  key: number;
  id?: number;
  text: string;
  match: string;
}

export interface ItemRow {
  key: number;
  id?: number;
  text: string;
}

export const MAX_PARTS = 10;

const nextKey = (rows: { key: number }[]) => Math.max(0, ...rows.map((r) => r.key)) + 1;

function Note({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-zinc-500 mt-2">{children}</p>;
}

function AddButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-zinc-300 hover:text-white" onClick={onClick}>
      <Plus className="w-4 h-4" /> {children}
    </button>
  );
}

/** One box per blank in the question, for its right answer (others after a "/"). */
export function BlanksEditor({
  text,
  answers,
  onChange,
  onAddBlank,
  locked,
}: {
  text: string;
  answers: string[];
  onChange: (answers: string[]) => void;
  onAddBlank: () => void;
  locked: boolean;
}) {
  const count = countBlanks(text);
  const set = (i: number, value: string) => {
    const next = Array.from({ length: Math.max(count, answers.length) }, (_, n) => answers[n] ?? "");
    next[i] = value;
    onChange(next);
  };
  return (
    <div>
      <div className="flex items-center justify-between gap-3 mb-1.5">
        <p className={`${labelCls} mb-0`}>Right answers</p>
        {!locked && count < MAX_PARTS && (
          <button type="button" className="text-xs font-semibold text-[#facc15] hover:underline" onClick={onAddBlank}>
            Add a blank to the question
          </button>
        )}
      </div>
      {count === 0 ? (
        <p className="text-sm text-zinc-400">Type ___ (three underscores) in the question where each blank is.</p>
      ) : (
        <div className="space-y-2">
          {Array.from({ length: count }, (_, i) => (
            <div key={i} className="flex items-center gap-2">
              <span className="text-sm font-semibold text-zinc-400 w-16 shrink-0">Blank {i + 1}</span>
              <input
                value={answers[i] ?? ""}
                maxLength={2200}
                onChange={(e) => set(i, e.target.value)}
                placeholder="Right answer (more after a /)"
                aria-label={`Right answer for blank ${i + 1}`}
                className={inputCls}
              />
            </div>
          ))}
        </div>
      )}
      <Note>
        To accept more than one answer, put a / between them, like: Bharata / Bharata Muni. Capitals and extra spaces don&apos;t
        matter. The marks are shared between the blanks.
      </Note>
    </div>
  );
}

/** Items on the left, each with its right answer on the right. */
export function PairsEditor({
  pairs,
  onChange,
  locked,
}: {
  pairs: PairRow[];
  onChange: (pairs: PairRow[]) => void;
  locked: boolean;
}) {
  const set = (key: number, change: Partial<PairRow>) => onChange(pairs.map((p) => (p.key === key ? { ...p, ...change } : p)));
  return (
    <div>
      <p className={labelCls}>Pairs (each item with its right answer)</p>
      <div className="space-y-2">
        {pairs.map((p, i) => (
          <div key={p.key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 items-center">
            <input
              value={p.text}
              maxLength={300}
              disabled={locked}
              onChange={(e) => set(p.key, { text: e.target.value })}
              placeholder={`Item ${i + 1}`}
              aria-label={`Item ${i + 1}`}
              className={inputCls}
            />
            <input
              value={p.match}
              maxLength={300}
              onChange={(e) => set(p.key, { match: e.target.value })}
              placeholder="Its right answer"
              aria-label={`Right answer for item ${i + 1}`}
              className={inputCls}
            />
            {!locked && pairs.length > 2 ? (
              <button type="button" className={iconBtn} aria-label={`Remove pair ${i + 1}`} onClick={() => onChange(pairs.filter((x) => x.key !== p.key))}>
                <X className="w-4 h-4" />
              </button>
            ) : (
              <span className="w-9" />
            )}
          </div>
        ))}
      </div>
      {!locked && pairs.length < MAX_PARTS && (
        <AddButton onClick={() => onChange([...pairs, { key: nextKey(pairs), text: "", match: "" }])}>Add pair</AddButton>
      )}
      <Note>
        {locked
          ? "You can swap the answers on the right between the items. Students keep seeing the same words."
          : "Students see the answers mixed up, and choose one for each item. The marks are shared between the pairs."}
      </Note>
    </div>
  );
}

/** Items in their right order. */
export function OrderEditor({
  items,
  onChange,
  locked,
}: {
  items: ItemRow[];
  onChange: (items: ItemRow[]) => void;
  locked: boolean;
}) {
  const move = (i: number, by: number) => {
    const next = [...items];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  return (
    <div>
      <p className={labelCls}>Items, in the right order</p>
      <ol className="space-y-2">
        {items.map((item, i) => (
          <li key={item.key} className="flex items-center gap-2">
            <span className="text-sm font-semibold text-zinc-400 w-6 shrink-0 text-right">{i + 1}.</span>
            <input
              value={item.text}
              maxLength={300}
              disabled={locked}
              onChange={(e) => onChange(items.map((x) => (x.key === item.key ? { ...x, text: e.target.value } : x)))}
              placeholder={`Item ${i + 1}`}
              aria-label={`Item ${i + 1}`}
              className={inputCls}
            />
            <button type="button" className={iconBtn} disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move item ${i + 1} up`}>
              <ArrowUp className="w-4 h-4" />
            </button>
            <button type="button" className={iconBtn} disabled={i === items.length - 1} onClick={() => move(i, 1)} aria-label={`Move item ${i + 1} down`}>
              <ArrowDown className="w-4 h-4" />
            </button>
            {!locked && items.length > 2 && (
              <button type="button" className={iconBtn} aria-label={`Remove item ${i + 1}`} onClick={() => onChange(items.filter((x) => x.key !== item.key))}>
                <X className="w-4 h-4" />
              </button>
            )}
          </li>
        ))}
      </ol>
      {!locked && items.length < MAX_PARTS && (
        <AddButton onClick={() => onChange([...items, { key: nextKey(items), text: "" }])}>Add item</AddButton>
      )}
      <Note>Students see the items mixed up and put them in order. Full marks only when the whole order is right.</Note>
    </div>
  );
}

/** The right number, and how far off an answer may be. */
export function NumberEditor({
  value,
  tolerance,
  onChange,
}: {
  value: string;
  tolerance: string;
  onChange: (change: { value?: string; tolerance?: string }) => void;
}) {
  return (
    <div>
      <div className="grid grid-cols-2 gap-4 max-w-md">
        <div>
          <label htmlFor="q-number" className={labelCls}>Right number</label>
          <input id="q-number" inputMode="decimal" value={value} maxLength={30} onChange={(e) => onChange({ value: e.target.value })} className={inputCls} />
        </div>
        <div>
          <label htmlFor="q-tolerance" className={labelCls}>Allowed difference</label>
          <input id="q-tolerance" inputMode="decimal" value={tolerance} maxLength={30} onChange={(e) => onChange({ tolerance: e.target.value })} className={inputCls} />
        </div>
      </div>
      <Note>0 means the answer must be exactly this number. With 3.5 and a difference of 0.1, anything from 3.4 to 3.6 is right.</Note>
    </div>
  );
}
