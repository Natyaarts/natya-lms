"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  ExternalLink,
  Eye,
  Film,
  Flag,
  Heart,
  Loader2,
  MessageCircle,
  Pencil,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  ADMIN_MOMENTS_PAGE_SIZE,
  deleteComment,
  deleteMoment,
  fetchAdminComments,
  fetchAdminMoments,
  formatSize,
  momentVideoProblem,
  MOMENT_VIDEO_ACCEPT,
  shortAge,
  updateMoment,
  uploadMoment,
  type AdminMoment,
  type MomentComment,
} from "@/lib/momentsApi";

function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label className={`inline-flex items-center gap-2 text-xs text-zinc-300 select-none ${disabled ? "opacity-50" : "cursor-pointer"}`}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${checked ? "bg-[#facc15]" : "bg-zinc-700"}`}
      >
        <span
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${checked ? "left-[18px]" : "left-0.5"}`}
        />
      </button>
      <span aria-hidden>{label}</span>
    </label>
  );
}

const inputClass =
  "w-full px-3 bg-zinc-950 border border-white/10 rounded-xl text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-[#facc15]/60";

// ---- upload ------------------------------------------------------------------

function UploadCard({ onAdded }: { onAdded: (m: AdminMoment) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [problem, setProblem] = useState("");
  const [title, setTitle] = useState("");
  const [caption, setCaption] = useState("");
  const [publish, setPublish] = useState(true);
  const [comments, setComments] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const previewRef = useRef("");

  const setPreviewUrl = (url: string) => {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = url;
    setPreview(url);
  };
  useEffect(() => () => {
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
  }, []);

  const pick = (f: File | null | undefined) => {
    setDone("");
    setError("");
    if (!f) return;
    const why = momentVideoProblem(f);
    setProblem(why || "");
    setFile(why ? null : f);
    setPreviewUrl(why ? "" : URL.createObjectURL(f));
  };

  const clear = () => {
    setFile(null);
    setPreviewUrl("");
    setTitle("");
    setCaption("");
    setProblem("");
    if (input.current) input.current.value = "";
  };

  const upload = async () => {
    if (!file || progress !== null) return;
    setError("");
    setDone("");
    setProgress(0);
    abort.current = new AbortController();
    try {
      const added = await uploadMoment(
        file,
        { title: title.trim(), caption: caption.trim(), is_published: publish, comments_enabled: comments },
        setProgress,
        abort.current.signal,
      );
      onAdded(added);
      clear();
      setDone(publish ? "Uploaded. It is now on Natya TV." : "Uploaded. It stays hidden until you switch on Shown.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
      abort.current = null;
    }
  };

  const busy = progress !== null;

  return (
    <section className="rounded-2xl border border-white/[0.08] bg-zinc-900">
      <div className="px-5 py-4 border-b border-white/[0.06]">
        <h2 className="text-base font-semibold text-white">Add a video</h2>
        <p className="text-xs text-zinc-500 mt-0.5">
          Upright (9:16) videos look best. MP4, MOV or WebM, up to 500 MB. The video is stored in S3.
        </p>
      </div>
      <div className="p-5 grid gap-5 md:grid-cols-[180px_minmax(0,1fr)]">
        <div>
          <input
            ref={input}
            type="file"
            accept={MOMENT_VIDEO_ACCEPT}
            aria-label="Choose a video"
            className="hidden"
            onChange={(e) => pick(e.target.files?.[0])}
          />
          <button
            type="button"
            onClick={() => input.current?.click()}
            disabled={busy}
            className="relative w-[180px] aspect-[9/16] rounded-2xl overflow-hidden border border-dashed border-white/15 bg-zinc-950 flex flex-col items-center justify-center gap-2 text-zinc-400 hover:border-[#facc15]/50 hover:text-zinc-200 disabled:opacity-60"
          >
            {preview ? (
              <video src={preview} muted playsInline className="absolute inset-0 h-full w-full object-cover" />
            ) : (
              <>
                <Upload className="w-6 h-6" />
                <span className="text-sm">Choose video</span>
              </>
            )}
          </button>
          {file && (
            <p className="mt-2 w-[180px] text-[11px] text-zinc-500 truncate" title={file.name}>
              {file.name} · {formatSize(file.size)}
            </p>
          )}
        </div>

        <div className="space-y-4 min-w-0">
          <div>
            <label htmlFor="moment-title" className="block text-[13px] font-medium text-zinc-300 mb-1.5">
              Title
            </label>
            <input
              id="moment-title"
              value={title}
              maxLength={120}
              disabled={busy}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Adavu practice, Day 3"
              className={`${inputClass} h-10`}
            />
          </div>
          <div>
            <label htmlFor="moment-caption" className="block text-[13px] font-medium text-zinc-300 mb-1.5">
              Caption <span className="text-zinc-500 font-normal">(optional)</span>
            </label>
            <textarea
              id="moment-caption"
              value={caption}
              maxLength={1000}
              rows={3}
              disabled={busy}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="A line or two about this moment"
              className={`${inputClass} py-2.5 resize-y`}
            />
          </div>
          <div className="flex flex-wrap gap-5">
            <Switch checked={publish} onChange={setPublish} label="Show now" disabled={busy} />
            <Switch checked={comments} onChange={setComments} label="Allow comments" disabled={busy} />
          </div>

          {problem && (
            <p role="alert" className="text-sm text-rose-300">
              {problem}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-rose-300">
              {error}
            </p>
          )}
          {done && <p className="text-sm text-emerald-300">{done}</p>}

          {busy ? (
            <div className="space-y-2">
              <div className="h-2 rounded-full bg-zinc-800 overflow-hidden">
                <div className="h-full bg-[#facc15] transition-all" style={{ width: `${Math.round((progress || 0) * 100)}%` }} />
              </div>
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span>Uploading… {Math.round((progress || 0) * 100)}%</span>
                <button type="button" onClick={() => abort.current?.abort()} className="text-zinc-300 hover:text-white">
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="flex gap-2">
              <button
                type="button"
                onClick={upload}
                disabled={!file}
                className="inline-flex items-center gap-2 h-10 px-4 rounded-xl bg-[#facc15] text-black text-sm font-semibold disabled:opacity-40"
              >
                <Upload className="w-4 h-4" /> Upload
              </button>
              {file && (
                <button
                  type="button"
                  onClick={clear}
                  className="h-10 px-4 rounded-xl border border-white/10 text-sm text-zinc-300 hover:bg-white/5"
                >
                  Clear
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

// ---- edit and comments dialogs ---------------------------------------------------

function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 p-0 sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${wide ? "sm:max-w-2xl" : "sm:max-w-lg"} max-h-[90dvh] flex flex-col rounded-t-2xl sm:rounded-2xl border border-white/10 bg-zinc-900`}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/[0.06]">
          <h2 className="text-base font-semibold text-white">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5">
            <X className="w-4 h-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function EditDialog({ moment, onClose, onSaved }: { moment: AdminMoment; onClose: () => void; onSaved: (m: AdminMoment) => void }) {
  const [title, setTitle] = useState(moment.title);
  const [caption, setCaption] = useState(moment.caption);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = async () => {
    setSaving(true);
    setError("");
    try {
      onSaved(await updateMoment(moment.id, { title: title.trim(), caption: caption.trim() }));
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setSaving(false);
    }
  };
  return (
    <Dialog title="Edit video details" onClose={onClose}>
      <div className="p-5 space-y-4 overflow-y-auto">
        <div>
          <label htmlFor="edit-title" className="block text-[13px] font-medium text-zinc-300 mb-1.5">
            Title
          </label>
          <input id="edit-title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} className={`${inputClass} h-10`} />
        </div>
        <div>
          <label htmlFor="edit-caption" className="block text-[13px] font-medium text-zinc-300 mb-1.5">
            Caption
          </label>
          <textarea
            id="edit-caption"
            value={caption}
            maxLength={1000}
            rows={4}
            onChange={(e) => setCaption(e.target.value)}
            className={`${inputClass} py-2.5 resize-y`}
          />
        </div>
        {error && (
          <p role="alert" className="text-sm text-rose-300">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="h-10 px-4 rounded-xl border border-white/10 text-sm text-zinc-300 hover:bg-white/5">
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="inline-flex items-center gap-2 h-10 px-4 rounded-xl bg-[#facc15] text-black text-sm font-semibold disabled:opacity-50"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />} Save
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function CommentsDialog({
  moment,
  onClose,
  onToggleComments,
  onCountsChange,
}: {
  moment: AdminMoment;
  onClose: () => void;
  onToggleComments: (on: boolean) => void;
  onCountsChange: (removed: MomentComment) => void;
}) {
  const [comments, setComments] = useState<MomentComment[] | null>(null);
  const [reportedOnly, setReportedOnly] = useState(moment.reported_comment_count > 0);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetchAdminComments(moment.id, reportedOnly)
      .then((page) => live && setComments(page.results))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [moment.id, reportedOnly]);

  const remove = async (c: MomentComment) => {
    if (!window.confirm("Delete this comment for everyone?")) return;
    try {
      await deleteComment(moment.id, c.id);
      setComments((list) => (list || []).filter((x) => x.id !== c.id));
      onCountsChange(c);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <Dialog title={`Comments · ${moment.title || "Untitled video"}`} onClose={onClose} wide>
      <div className="px-5 py-3 border-b border-white/[0.06] flex flex-wrap items-center gap-5">
        <Switch checked={moment.comments_enabled} onChange={onToggleComments} label="Comments on" />
        <Switch
          checked={reportedOnly}
          onChange={(v) => {
            setComments(null);
            setReportedOnly(v);
          }}
          label="Reported only"
        />
      </div>
      <div className="flex-1 overflow-y-auto p-5">
        {error && (
          <p role="alert" className="mb-3 text-sm text-rose-300">
            {error}
          </p>
        )}
        {comments === null ? (
          <div role="status" className="flex justify-center py-8 text-zinc-500">
            <Loader2 className="w-5 h-5 animate-spin" />
          </div>
        ) : comments.length === 0 ? (
          <p className="py-8 text-center text-sm text-zinc-500">{reportedOnly ? "No reported comments." : "No comments yet."}</p>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {comments.map((c) => (
              <li key={c.id} className="py-3 flex gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
                    <span className="font-semibold text-zinc-200">{c.author_full_name || c.author_name}</span>
                    <span>{shortAge(c.created_at)}</span>
                    {!!c.report_count && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-400/10 px-1.5 py-px text-[10px] font-semibold text-amber-300">
                        <Flag className="w-3 h-3" /> Reported {c.report_count}
                      </span>
                    )}
                  </p>
                  <p className="mt-1 text-sm text-zinc-100 whitespace-pre-wrap break-words">{c.text}</p>
                </div>
                <button
                  type="button"
                  onClick={() => remove(c)}
                  aria-label="Delete comment"
                  className="self-start inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-white/10 text-xs text-zinc-300 hover:text-rose-300 hover:border-rose-500/30 hover:bg-rose-500/5"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

// ---- page ----------------------------------------------------------------------

/** Page buttons to show: first, last, and the pages around the current one; null = a gap. */
function pageNumbers(current: number, pages: number): (number | null)[] {
  const keep = new Set([1, pages, current - 1, current, current + 1].filter((n) => n >= 1 && n <= pages));
  const out: (number | null)[] = [];
  [...keep].sort((a, b) => a - b).forEach((n, i, all) => {
    if (i > 0 && n - all[i - 1] > 1) out.push(null);
    out.push(n);
  });
  return out;
}

export default function AdminMomentsPage() {
  const [moments, setMoments] = useState<AdminMoment[] | null>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [rowError, setRowError] = useState("");
  const [editing, setEditing] = useState<AdminMoment | null>(null);
  const [commentsOf, setCommentsOf] = useState<AdminMoment | null>(null);

  const pages = Math.max(1, Math.ceil(total / ADMIN_MOMENTS_PAGE_SIZE));

  const applyLoad = useCallback(
    (wanted: number) =>
      fetchAdminMoments(wanted)
        .then((res) => {
          const last = Math.max(1, Math.ceil((res.count ?? res.results.length) / ADMIN_MOMENTS_PAGE_SIZE));
          // The page became empty (its last video was deleted): show the new last page.
          return !res.results.length && wanted > last
            ? fetchAdminMoments(last).then((r) => ({ res: r, at: last }))
            : { res, at: wanted };
        })
        .then(
          ({ res, at }) => {
            setMoments(res.results);
            setTotal(res.count ?? res.results.length);
            setPage(at);
          },
          (e: Error) => setLoadError(e.message),
        ),
    [],
  );

  useEffect(() => {
    applyLoad(1);
  }, [applyLoad]);

  const load = (wanted = page) => {
    setLoadError("");
    setRowError("");
    applyLoad(wanted);
  };

  const goTo = (wanted: number) => {
    if (wanted < 1 || wanted > pages || wanted === page) return;
    setMoments(null);
    load(wanted);
  };

  const replace = (m: AdminMoment) => {
    setMoments((list) => (list || []).map((x) => (x.id === m.id ? m : x)));
    setCommentsOf((c) => (c && c.id === m.id ? m : c));
  };

  const change = async (m: AdminMoment, changes: Partial<Pick<AdminMoment, "is_published" | "comments_enabled">>) => {
    setRowError("");
    replace({ ...m, ...changes });
    try {
      replace(await updateMoment(m.id, changes));
    } catch (e) {
      replace(m);
      setRowError((e as Error).message);
    }
  };

  const remove = async (m: AdminMoment) => {
    if (!window.confirm(`Delete "${m.title || "this video"}" from Natya TV? Its likes and comments go with it.`)) return;
    setRowError("");
    try {
      await deleteMoment(m.id);
      setMoments((list) => (list || []).filter((x) => x.id !== m.id));
      load(page);
    } catch (e) {
      setRowError((e as Error).message);
    }
  };

  return (
    <div className="max-w-5xl mx-auto pb-10 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2.5">
            <Clapperboard className="w-6 h-6 text-[#facc15]" />
            Natya TV
          </h1>
          <p className="text-sm text-zinc-400 mt-1">
            Short videos everyone can watch on the website and in the app. Signed-in people can like and comment.
          </p>
        </div>
        <a
          href="/moments"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl border border-white/10 text-sm text-zinc-200 hover:bg-white/5"
        >
          <ExternalLink className="w-4 h-4" /> Open Natya TV
        </a>
      </div>

      <UploadCard onAdded={() => load(1)} />

      <section className="rounded-2xl border border-white/[0.08] bg-zinc-900">
        <div className="px-5 py-4 border-b border-white/[0.06] flex items-center justify-between">
          <h2 className="text-base font-semibold text-white">Videos</h2>
          {moments && (
            <span className="text-xs text-zinc-500">
              {total === 0
                ? "0 videos"
                : `${(page - 1) * ADMIN_MOMENTS_PAGE_SIZE + 1}–${(page - 1) * ADMIN_MOMENTS_PAGE_SIZE + moments.length} of ${total} videos`}
            </span>
          )}
        </div>

        {rowError && (
          <p role="alert" className="mx-5 mt-4 text-sm text-rose-300">
            {rowError}
          </p>
        )}

        {loadError ? (
          <div className="p-8 text-center space-y-2">
            <AlertTriangle className="w-6 h-6 text-rose-400 mx-auto" />
            <p className="text-sm text-rose-200">{loadError}</p>
            <button type="button" onClick={() => load()} className="px-3.5 py-1.5 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5">
              Try again
            </button>
          </div>
        ) : moments === null ? (
          <div role="status" className="p-10 flex items-center justify-center gap-2 text-sm text-zinc-500">
            <Loader2 className="w-4 h-4 animate-spin text-[#facc15]" /> Loading…
          </div>
        ) : moments.length === 0 ? (
          <div className="p-10 text-center">
            <Film className="w-8 h-8 text-zinc-600 mx-auto" />
            <p className="text-sm text-zinc-300 mt-2">No videos yet</p>
            <p className="text-xs text-zinc-500 mt-1">Upload the first one above.</p>
          </div>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {moments.map((m) => (
              <li key={m.id} className="p-4 sm:p-5 flex gap-4">
                <div className="relative w-[72px] sm:w-[90px] shrink-0 aspect-[9/16] rounded-xl overflow-hidden bg-zinc-950 border border-white/[0.06]">
                  {m.video_url ? (
                    <video src={`${m.video_url}#t=0.5`} muted playsInline preload="metadata" className="h-full w-full object-cover" />
                  ) : (
                    <Film className="absolute inset-0 m-auto w-5 h-5 text-zinc-600" />
                  )}
                  {!m.is_published && (
                    <span className="absolute left-1 top-1 rounded bg-black/70 px-1.5 py-px text-[10px] font-semibold text-zinc-200">Hidden</span>
                  )}
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <div>
                    <p className="text-sm font-semibold text-white truncate">{m.title || "Untitled video"}</p>
                    {m.caption && <p className="text-xs text-zinc-400 line-clamp-2 mt-0.5">{m.caption}</p>}
                    <p className="text-[11px] text-zinc-500 mt-1">
                      {m.created_at ? new Date(m.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : ""}
                      {m.created_by ? ` · ${m.created_by}` : ""} · {formatSize(m.video_size)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400">
                    <span className="inline-flex items-center gap-1" title="People who watched it (signed in)">
                      <Eye className="w-3.5 h-3.5" /> {m.view_count ?? 0} watched
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Heart className="w-3.5 h-3.5" /> {m.like_count} likes
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <MessageCircle className="w-3.5 h-3.5" /> {m.comment_count} comments
                    </span>
                    {m.reported_comment_count > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-400/10 px-2 py-px font-semibold text-amber-300">
                        <Flag className="w-3 h-3" /> {m.reported_comment_count} reported
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1">
                    <Switch checked={m.is_published} onChange={(v) => change(m, { is_published: v })} label="Shown" />
                    <Switch checked={m.comments_enabled} onChange={(v) => change(m, { comments_enabled: v })} label="Comments" />
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setCommentsOf(m)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5"
                    >
                      <MessageCircle className="w-3.5 h-3.5" /> Comments
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditing(m)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-white/10 text-xs text-zinc-200 hover:bg-white/5"
                    >
                      <Pencil className="w-3.5 h-3.5" /> Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(m)}
                      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-white/10 text-xs text-zinc-300 hover:text-rose-300 hover:border-rose-500/30 hover:bg-rose-500/5"
                    >
                      <Trash2 className="w-3.5 h-3.5" /> Delete
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        {pages > 1 && !loadError && (
          <nav aria-label="Pages" className="px-5 py-4 border-t border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs text-zinc-500">
              Page {page} of {pages}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => goTo(page - 1)}
                disabled={page <= 1}
                aria-label="Previous page"
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-white/10 text-zinc-200 hover:bg-white/5 disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              {pageNumbers(page, pages).map((n, i) =>
                n === null ? (
                  <span key={`gap-${i}`} className="px-1 text-xs text-zinc-500">
                    …
                  </span>
                ) : (
                  <button
                    key={n}
                    type="button"
                    onClick={() => goTo(n)}
                    aria-current={n === page ? "page" : undefined}
                    className={`h-8 min-w-8 px-2 rounded-lg text-xs font-semibold border ${
                      n === page
                        ? "bg-[#facc15] text-black border-[#facc15]"
                        : "border-white/10 text-zinc-200 hover:bg-white/5"
                    }`}
                  >
                    {n}
                  </button>
                ),
              )}
              <button
                type="button"
                onClick={() => goTo(page + 1)}
                disabled={page >= pages}
                aria-label="Next page"
                className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-white/10 text-zinc-200 hover:bg-white/5 disabled:opacity-40 disabled:hover:bg-transparent"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </nav>
        )}
      </section>

      {editing && <EditDialog moment={editing} onClose={() => setEditing(null)} onSaved={replace} />}
      {commentsOf && (
        <CommentsDialog
          moment={commentsOf}
          onClose={() => setCommentsOf(null)}
          onToggleComments={(on) => change(commentsOf, { comments_enabled: on })}
          onCountsChange={(removed) => {
            const m = (moments || []).find((x) => x.id === commentsOf.id) || commentsOf;
            replace({
              ...m,
              comment_count: Math.max(0, m.comment_count - 1),
              reported_comment_count: Math.max(0, m.reported_comment_count - (removed.report_count ? 1 : 0)),
            });
          }}
        />
      )}
    </div>
  );
}
