"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import type { AnswerResponse, PaperQuestion } from "@/lib/examsApi";
import { inputCls } from "./ui";

// What a student fills in for the questions the computer marks (besides choices).

/** One box per blank. */
export function BlanksInput({
  question,
  value,
  disabled,
  onChange,
}: {
  question: PaperQuestion;
  value: AnswerResponse;
  disabled: boolean;
  onChange: (value: string[]) => void;
}) {
  const typed = question.options.map((_, i) => (typeof value[i] === "string" ? (value[i] as string) : ""));
  return (
    <fieldset disabled={disabled} className="space-y-2.5">
      <legend className="text-xs text-zinc-500 mb-2">Type the missing word or words for each blank.</legend>
      {typed.map((words, i) => (
        <label key={i} className="flex items-center gap-3">
          <span className="text-sm font-semibold text-[#facc15] w-16 shrink-0">Blank {i + 1}</span>
          <input
            value={words}
            maxLength={200}
            onChange={(e) => onChange(typed.map((w, n) => (n === i ? e.target.value : w)))}
            aria-label={`Blank ${i + 1}`}
            className={`${inputCls} text-base`}
          />
        </label>
      ))}
    </fieldset>
  );
}

/** A list of answers to choose from for each item. */
export function MatchInput({
  question,
  value,
  disabled,
  onChange,
}: {
  question: PaperQuestion;
  value: AnswerResponse;
  disabled: boolean;
  onChange: (value: (number | null)[]) => void;
}) {
  const chosen = question.options.map((_, i) => (typeof value[i] === "number" ? (value[i] as number) : null));
  const choices = question.choices ?? [];
  return (
    <fieldset disabled={disabled} className="space-y-2.5">
      <legend className="text-xs text-zinc-500 mb-2">Choose the right answer for each item.</legend>
      {question.options.map((o, i) => (
        <div key={o.id} className="grid gap-2 sm:grid-cols-2 sm:items-center border border-white/10 rounded-xl px-4 py-3">
          <span className="text-sm leading-relaxed break-words">{o.text}</span>
          <select
            value={chosen[i] ?? ""}
            onChange={(e) => onChange(chosen.map((c, n) => (n === i ? (e.target.value ? Number(e.target.value) : null) : c)))}
            aria-label={`Answer for ${o.text}`}
            className={inputCls}
          >
            <option value="">Choose...</option>
            {choices.map((c) => (
              <option key={c.id} value={c.id}>{c.text}</option>
            ))}
          </select>
        </div>
      ))}
    </fieldset>
  );
}

/** The items, moved up and down into order. Nothing is saved until the student moves one. */
export function OrderInput({
  question,
  value,
  disabled,
  onChange,
}: {
  question: PaperQuestion;
  value: number[];
  disabled: boolean;
  onChange: (value: number[]) => void;
}) {
  const words = new Map(question.options.map((o) => [o.id, o.text ?? ""]));
  const moved = value.length === question.options.length && value.every((id) => words.has(id));
  const order = moved ? value : question.options.map((o) => o.id);
  const move = (i: number, by: number) => {
    const next = [...order];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onChange(next);
  };
  return (
    <fieldset disabled={disabled}>
      <legend className="text-xs text-zinc-500 mb-2">Use the arrows to put the items in the right order, first at the top.</legend>
      <ol className="space-y-2">
        {order.map((id, i) => (
          <li key={id} className="flex items-center gap-2 border border-white/10 rounded-xl pl-4 pr-2 py-2">
            <span className="text-sm font-semibold text-[#facc15] w-6 shrink-0">{i + 1}.</span>
            <span className="flex-1 min-w-0 text-sm leading-relaxed break-words">{words.get(id)}</span>
            <button
              type="button"
              disabled={i === 0}
              onClick={() => move(i, -1)}
              aria-label={`Move ${words.get(id)} up`}
              className="w-10 h-10 rounded-lg flex items-center justify-center text-zinc-300 hover:bg-white/10 disabled:opacity-30"
            >
              <ArrowUp className="w-5 h-5" />
            </button>
            <button
              type="button"
              disabled={i === order.length - 1}
              onClick={() => move(i, 1)}
              aria-label={`Move ${words.get(id)} down`}
              className="w-10 h-10 rounded-lg flex items-center justify-center text-zinc-300 hover:bg-white/10 disabled:opacity-30"
            >
              <ArrowDown className="w-5 h-5" />
            </button>
          </li>
        ))}
      </ol>
      {!moved && <p className="text-xs text-amber-400 mt-2">Not answered yet. Move the items into the right order.</p>}
    </fieldset>
  );
}

export function NumberInput({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="max-w-xs">
      <input
        inputMode="decimal"
        value={value}
        maxLength={40}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Type a number"
        aria-label="Your answer"
        className={`${inputCls} text-base`}
      />
      <p className="text-xs text-zinc-500 mt-2">Only the number, like 12 or 3.5.</p>
    </div>
  );
}
