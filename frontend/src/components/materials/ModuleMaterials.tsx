"use client";

// Study materials of a module: the list students see (Open / Download) and the
// Course Manager list for admins and the course's teachers (add, rename, delete).
import { useRef, useState } from "react";
import {
  Check,
  Download,
  ExternalLink,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Loader2,
  Music,
  Pencil,
  Presentation,
  Trash2,
  X,
} from "lucide-react";
import {
  KIND_LABEL,
  MATERIAL_ACCEPT,
  type Material,
  type MaterialKind,
  deleteMaterial,
  downloadMaterial,
  formatFileSize,
  materialFileProblem,
  openMaterial,
  renameMaterial,
  uploadMaterial,
} from "@/lib/materials";

export function MaterialIcon({ kind, className = "w-4 h-4" }: { kind: MaterialKind; className?: string }) {
  switch (kind) {
    case "pdf":
    case "document":
      return <FileText className={className} aria-hidden />;
    case "image":
      return <ImageIcon className={className} aria-hidden />;
    case "slides":
      return <Presentation className={className} aria-hidden />;
    case "spreadsheet":
      return <FileSpreadsheet className={className} aria-hidden />;
    case "audio":
      return <Music className={className} aria-hidden />;
    default:
      return <FileIcon className={className} aria-hidden />;
  }
}

function describe(m: Material) {
  return [KIND_LABEL[m.kind] || "File", formatFileSize(m.file_size)].filter(Boolean).join(" · ");
}

/** Read-only list with Open and Download, for students (and anyone viewing a course). */
export function MaterialList({ materials, compact = false }: { materials: Material[]; compact?: boolean }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!materials.length) return null;

  const run = async (key: string, action: () => Promise<string | null>) => {
    setBusy(key);
    setError(null);
    const problem = await action();
    setBusy(null);
    if (problem) setError(problem);
  };

  return (
    <div>
      <ul className="space-y-1.5">
        {materials.map((m) => (
          <li
            key={m.id}
            data-testid={`material-${m.id}`}
            className={`flex items-center gap-2 sm:gap-3 rounded-xl border border-white/[0.07] bg-white/[0.02] ${compact ? "px-3 py-2" : "px-3 sm:px-4 py-3"}`}
          >
            <span className="shrink-0 w-8 h-8 rounded-lg bg-[#facc15]/10 text-[#facc15] flex items-center justify-center">
              <MaterialIcon kind={m.kind} />
            </span>
            <span className="flex-1 min-w-0">
              <span className="block text-sm text-white font-medium truncate" title={m.file_name}>{m.title}</span>
              <span className="block text-[11px] text-zinc-500 truncate">{describe(m)}</span>
            </span>
            <button
              type="button"
              onClick={() => run(`open-${m.id}`, () => openMaterial(m.id))}
              disabled={busy !== null}
              aria-label={`Open ${m.title}`}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-2 sm:py-1.5 rounded-lg text-xs font-semibold text-[#facc15] bg-[#facc15]/10 hover:bg-[#facc15]/20 disabled:opacity-50 transition-colors"
            >
              {busy === `open-${m.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
              {!compact && <span className="hidden sm:inline">Open</span>}
            </button>
            <button
              type="button"
              onClick={() => run(`dl-${m.id}`, () => downloadMaterial(m.id))}
              disabled={busy !== null}
              aria-label={`Download ${m.title}`}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-2 sm:py-1.5 rounded-lg text-xs font-semibold text-zinc-300 bg-white/5 hover:bg-white/10 disabled:opacity-50 transition-colors"
            >
              {busy === `dl-${m.id}` ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              {!compact && <span className="hidden sm:inline">Download</span>}
            </button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="mt-2 text-xs text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
          {error}
        </p>
      )}
    </div>
  );
}

/** id of a module's hidden file picker, so a button elsewhere (the module header) can open it. */
export const materialInputId = (moduleId: number) => `module-material-input-${moduleId}`;

type Upload = { key: string; name: string; share: number };

/**
 * Course Manager list: Open, Rename, Delete, plus uploads in progress. The
 * module header's "Add File" opens the picker rendered here (materialInputId).
 * onUpdate gets a function so finished uploads never overwrite each other.
 */
export function MaterialManager({
  moduleId,
  materials,
  onUpdate,
}: {
  moduleId: number;
  materials: Material[];
  onUpdate: (change: (list: Material[]) => Material[]) => void;
}) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ id: number; title: string } | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const counter = useRef(0);

  const addFiles = async (files: File[]) => {
    const problems: string[] = [];
    const ok: File[] = [];
    for (const f of files) {
      const p = materialFileProblem(f);
      if (p) problems.push(p);
      else ok.push(f);
    }
    setErrors(problems);
    for (const file of ok) {
      counter.current += 1;
      const key = `u${counter.current}`;
      setUploads((list) => [...list, { key, name: file.name, share: 0 }]);
      const result = await uploadMaterial(moduleId, file, (share) =>
        setUploads((list) => list.map((u) => (u.key === key ? { ...u, share } : u))),
      );
      setUploads((list) => list.filter((u) => u.key !== key));
      if (result.ok) onUpdate((list) => [...list.filter((x) => x.id !== result.value.id), result.value]);
      else setErrors((list) => [...list, `${file.name}: ${result.error}`]);
    }
  };

  const remove = async (m: Material) => {
    if (!confirm(`Delete "${m.title}"? Students will no longer see this file.`)) return;
    setBusy(m.id);
    const problem = await deleteMaterial(m.id);
    setBusy(null);
    if (problem) setErrors([problem]);
    else onUpdate((list) => list.filter((x) => x.id !== m.id));
  };

  const saveTitle = async () => {
    if (!editing) return;
    const title = editing.title.trim();
    if (!title) return;
    setBusy(editing.id);
    const result = await renameMaterial(editing.id, title);
    setBusy(null);
    if (!result.ok) {
      setErrors([result.error]);
      return;
    }
    setEditing(null);
    onUpdate((list) => list.map((x) => (x.id === result.value.id ? result.value : x)));
  };

  const open = async (m: Material) => {
    setBusy(m.id);
    const problem = await openMaterial(m.id);
    setBusy(null);
    if (problem) setErrors([problem]);
  };

  return (
    <div data-testid={`module-materials-${moduleId}`}>
      <input
        id={materialInputId(moduleId)}
        type="file"
        multiple
        accept={MATERIAL_ACCEPT}
        className="hidden"
        aria-label="Choose study material files"
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = "";
          if (files.length) void addFiles(files);
        }}
      />
      {(materials.length > 0 || uploads.length > 0 || errors.length > 0) && (
        <div className="px-3.5 pt-3.5">
          <p className="text-[11px] font-bold uppercase tracking-wider text-zinc-500 mb-2">Study materials</p>
          <ul className="space-y-1.5">
            {materials.map((m) => (
              <li
                key={m.id}
                data-testid={`material-${m.id}`}
                className="flex items-center gap-3 px-3 py-2 rounded-xl bg-[#101015] border border-white/[0.07]"
              >
                <span className="shrink-0 w-8 h-8 rounded-lg bg-zinc-900 border border-white/10 text-[#facc15] flex items-center justify-center">
                  <MaterialIcon kind={m.kind} />
                </span>
                {editing?.id === m.id ? (
                  <form
                    className="flex-1 flex items-center gap-2 min-w-0"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void saveTitle();
                    }}
                  >
                    <input
                      value={editing.title}
                      onChange={(e) => setEditing({ id: m.id, title: e.target.value })}
                      maxLength={255}
                      autoFocus
                      aria-label="File name"
                      className="flex-1 min-w-0 bg-zinc-900 border border-white/20 rounded-lg px-2.5 py-1 text-sm text-white focus:outline-none focus:border-[#facc15]"
                    />
                    <button type="submit" disabled={busy === m.id || !editing.title.trim()} aria-label="Save name" className="p-1.5 rounded-lg text-[#facc15] hover:bg-white/5 disabled:opacity-40">
                      <Check className="w-4 h-4" />
                    </button>
                    <button type="button" onClick={() => setEditing(null)} aria-label="Cancel rename" className="p-1.5 rounded-lg text-zinc-400 hover:bg-white/5">
                      <X className="w-4 h-4" />
                    </button>
                  </form>
                ) : (
                  <>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm text-white font-medium truncate" title={m.file_name}>{m.title}</span>
                      <span className="block text-[11px] text-zinc-500">{describe(m)}</span>
                    </span>
                    <button type="button" onClick={() => open(m)} disabled={busy === m.id} aria-label={`Open ${m.title}`} title="Open" className="shrink-0 p-1.5 rounded-lg text-zinc-400 hover:text-[#facc15] hover:bg-white/5 disabled:opacity-40">
                      {busy === m.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ExternalLink className="w-3.5 h-3.5" />}
                    </button>
                    <button type="button" onClick={() => setEditing({ id: m.id, title: m.title })} aria-label={`Rename ${m.title}`} title="Rename" className="shrink-0 p-1.5 rounded-lg text-zinc-400 hover:text-[#facc15] hover:bg-white/5">
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button type="button" onClick={() => remove(m)} disabled={busy === m.id} aria-label={`Delete ${m.title}`} title="Delete" className="shrink-0 p-1.5 rounded-lg text-zinc-400 hover:text-red-400 hover:bg-white/5 disabled:opacity-40">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </li>
            ))}
            {uploads.map((u) => (
              <li key={u.key} className="flex items-center gap-3 px-3 py-2 rounded-xl bg-[#101015] border border-[#facc15]/20">
                <Loader2 className="w-4 h-4 text-[#facc15] animate-spin shrink-0" aria-hidden />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm text-zinc-200 truncate">{u.name}</span>
                  <span className="block mt-1 h-1 rounded-full bg-white/10 overflow-hidden">
                    <span className="block h-full bg-[#facc15] transition-all" style={{ width: `${Math.round(u.share * 100)}%` }} />
                  </span>
                </span>
                <span className="text-[11px] text-zinc-400 shrink-0">Uploading {Math.round(u.share * 100)}%</span>
              </li>
            ))}
          </ul>
          {errors.length > 0 && (
            <div role="alert" className="mt-2 text-xs text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2 flex gap-2">
              <span className="flex-1 space-y-0.5">
                {errors.map((e, i) => (
                  <span key={i} className="block">{e}</span>
                ))}
              </span>
              <button type="button" onClick={() => setErrors([])} aria-label="Dismiss" className="text-red-300/70 hover:text-red-200 self-start">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
