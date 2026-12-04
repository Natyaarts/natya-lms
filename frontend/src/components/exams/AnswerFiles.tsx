import { Download, FileText, X } from "lucide-react";
import { formatFileSize } from "@/lib/chatApi";
import type { AnswerFile } from "@/lib/examsApi";

const isPicture = (name: string) => /\.(jpe?g|png|webp)$/i.test(name);
const isSound = (name: string) => /\.(mp3|m4a|aac|wav|ogg|oga|opus)$/i.test(name);
const isVideo = (name: string) => /\.(mp4|mov|m4v|webm|3gp|mkv)$/i.test(name);

/**
 * Photos, PDFs and recordings of an answer. Photos and PDFs open in a new tab, recordings play
 * here. With onRemove, each can be taken away. sound: the answer to a sound question, where a
 * .webm file (what the website records) is sound, not a video.
 */
export default function AnswerFiles({
  files,
  sound = false,
  onRemove,
  disabled = false,
}: {
  files: AnswerFile[];
  sound?: boolean;
  onRemove?: (file: AnswerFile) => void;
  disabled?: boolean;
}) {
  if (files.length === 0) return null;
  const removeButton = (f: AnswerFile) =>
    onRemove && (
      <button
        type="button"
        onClick={() => onRemove(f)}
        disabled={disabled}
        aria-label={`Remove ${f.name}`}
        className="absolute top-2 right-2 w-8 h-8 rounded-full bg-black/70 text-white flex items-center justify-center disabled:opacity-50"
      >
        <X className="w-4 h-4" />
      </button>
    );
  return (
    <ul className="grid gap-3 grid-cols-2 sm:grid-cols-3">
      {files.map((f) =>
        isSound(f.name) || isVideo(f.name) ? (
          <li key={f.id} className="relative col-span-full border border-white/10 rounded-xl overflow-hidden bg-black/20">
            {isVideo(f.name) && !(sound && /\.webm$/i.test(f.name)) ? (
              <video src={f.url} controls playsInline preload="metadata" className="w-full max-h-[70vh] bg-black" aria-label={f.name} />
            ) : (
              <div className="px-3 pt-3 pr-12">
                <audio src={f.url} controls preload="metadata" className="w-full" aria-label={f.name} />
              </div>
            )}
            <div className="flex items-center justify-between gap-3 px-3 py-2 text-xs text-zinc-300">
              <span className="min-w-0">
                <span className="block truncate">{f.name}</span>
                <span className="text-zinc-500">{formatFileSize(f.size)}</span>
              </span>
              <a href={f.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 shrink-0 text-zinc-300 hover:text-white">
                <Download className="w-3.5 h-3.5" aria-hidden="true" /> Download
              </a>
            </div>
            {removeButton(f)}
          </li>
        ) : (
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
            {removeButton(f)}
          </li>
        ),
      )}
    </ul>
  );
}
