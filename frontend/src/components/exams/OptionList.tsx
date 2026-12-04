import { Check, X } from "lucide-react";
import type { ExamOption } from "@/lib/examsApi";

/**
 * A question's options, read only. The right ones are green when they are known; with
 * `selected`, what the student chose is marked too.
 */
export default function OptionList({
  options,
  selected,
  className = "",
}: {
  options: ExamOption[];
  selected?: number[];
  className?: string;
}) {
  const known = options.some((o) => o.correct);
  return (
    <ul className={`space-y-1.5 ${className}`}>
      {options.map((o, i) => {
        const chosen = selected?.includes(o.id) ?? false;
        const style = o.correct
          ? "border-green-500/30 bg-green-500/10 text-green-400"
          : chosen
            ? known
              ? "border-red-500/30 bg-red-500/10 text-red-400"
              : "border-[#facc15]/40 bg-[#facc15]/10 text-white"
            : "border-white/5 text-zinc-300";
        return (
          <li key={o.id} className={`flex items-start gap-2.5 text-sm border rounded-lg px-3 py-2 ${style}`}>
            <span className="font-semibold shrink-0">{"ABCDEFGHIJ"[i]}.</span>
            <span className="flex-1 min-w-0 break-words">{o.text}</span>
            {chosen && (
              <span className="text-xs font-semibold whitespace-nowrap shrink-0 pt-0.5">
                {selected && "Chosen"}
              </span>
            )}
            {o.correct && <Check className="w-4 h-4 shrink-0 mt-0.5" aria-label="Right answer" />}
            {chosen && known && !o.correct && <X className="w-4 h-4 shrink-0 mt-0.5" aria-label="Wrong" />}
          </li>
        );
      })}
    </ul>
  );
}
