import { FileText, X } from "lucide-react";
import { formatFileSize } from "@/lib/chatApi";
import type { AnswerFile } from "@/lib/examsApi";

const isPicture = (name: string) => /\.(jpe?g|png|webp)$/i.test(name);

/** Photos and PDFs of an answer. Opens in a new tab; with onRemove, each can be taken away. */
export default function AnswerFiles({
  files,
  onRemove,
  disabled = false,
}: {
  files: AnswerFile[];
  onRemove?: (file: AnswerFile) => void;
  disabled?: boolean;
}) {
  if (files.length === 0) return null;
  return (
    <ul className="grid gap-3 grid-cols-2 sm:grid-cols-3">
      {files.map((f) => (
        <li key={f.id} className="relative border border-white/10 rounded-xl overflow-hidden bg-black/20">
          <a href={f.url} target="_blank" rel="noopener noreferrer" className="block" title={`Open ${f.name}`}>
            {isPicture(f.name) ? (
              // eslint-disable-next-line @next/next/no-img-element -- a private link that changes every time
              <img src={f.url} alt={f.name} className="w-full h-32 object-cover" loading="lazy" />
            ) : (
              <span className="w-full h-32 flex items-center justify-center text-zinc-400">
                <FileText className="w-9 h-9" aria-hidden="true" />
              </span>
            )}
            <span className="block px-3 py-2 text-xs text-zinc-300">
              <span className="block truncate">{f.name}</span>
              <span className="text-zinc-500">{formatFileSize(f.size)}</span>
            </span>
          </a>
          {onRemove && (
            <button
              type="button"
              onClick={() => onRemove(f)}
              disabled={disabled}
              aria-label={`Remove ${f.name}`}
              className="absolute top-2 right-2 w-8 h-8 rounded-full bg-black/70 text-white flex items-center justify-center disabled:opacity-50"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
