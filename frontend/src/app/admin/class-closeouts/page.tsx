"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ClipboardCheck, Loader2, RefreshCw } from "lucide-react";
import CloseClassModal from "@/components/admin/CloseClassModal";
import {
  adminCloseoutAction,
  fetchAdminCloseouts,
  formatClassTime,
  type AdminCloseoutView,
  type CloseoutSummary,
} from "@/lib/classCloseoutApi";

const VIEWS: { value: AdminCloseoutView; label: string; empty: string }[] = [
  { value: "open", label: "Waiting", empty: "Every class is closed." },
  { value: "overdue", label: "Overdue", empty: "No overdue classes." },
  { value: "not_held", label: "Did not happen", empty: "No teacher has said a class did not happen." },
  { value: "late", label: "Closed late", empty: "No class was closed late." },
];

export default function ClassCloseoutsPage() {
  const [view, setView] = useState<AdminCloseoutView>("open");
  const [rows, setRows] = useState<CloseoutSummary[] | null>(null);
  const [requiredFrom, setRequiredFrom] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [rowError, setRowError] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);

  const load = useCallback(
    (v: AdminCloseoutView) =>
      fetchAdminCloseouts(v).then(
        (r) => {
          setRows(r.results);
          setRequiredFrom(r.required_from);
          setError("");
        },
        (e: Error) => setError(e.message),
      ),
    [],
  );

  useEffect(() => {
    load(view);
  }, [load, view]);

  const switchView = (v: AdminCloseoutView) => {
    if (v === view) return;
    setRows(null);
    setRowError("");
    setView(v);
  };

  const act = async (c: CloseoutSummary, action: "excuse" | "reopen") => {
    let reason = "";
    if (action === "excuse") {
      reason = (window.prompt(`Why does "${c.title}" not need attendance and a report?`) || "").trim();
      if (!reason) return;
    } else if (!window.confirm(`Ask the teacher to close "${c.title}" again?`)) {
      return;
    }
    setRowError("");
    try {
      await adminCloseoutAction(c.id, action, reason);
      load(view);
    } catch (e) {
      setRowError((e as Error).message);
    }
  };

  const current = VIEWS.find((v) => v.value === view)!;

  return (
    <div className="max-w-5xl mx-auto pb-10 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-bold tracking-tight text-white">
            <ClipboardCheck className="h-6 w-6 text-[#facc15]" /> Class Reports Due
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            After every class the teacher must add attendance and a class report, by midnight the same day.
            {requiredFrom ? ` Required for classes from ${formatClassTime(requiredFrom)}.` : " Not switched on yet."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => load(view)}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/10 px-3.5 text-sm text-zinc-200 hover:bg-white/5"
        >
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      <div role="tablist" className="flex flex-wrap gap-1 rounded-2xl border border-white/10 bg-zinc-900 p-1 w-fit">
        {VIEWS.map((v) => (
          <button
            key={v.value}
            type="button"
            role="tab"
            aria-selected={view === v.value}
            onClick={() => switchView(v.value)}
            className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors ${
              view === v.value ? "bg-[#facc15] text-black" : "text-zinc-400 hover:text-white"
            }`}
          >
            {v.label}
          </button>
        ))}
      </div>

      <section className="rounded-2xl border border-white/[0.08] bg-zinc-900">
        {rowError && (
          <p role="alert" className="mx-5 mt-4 text-sm text-rose-300">
            {rowError}
          </p>
        )}
        {error ? (
          <div className="space-y-2 p-8 text-center">
            <AlertTriangle className="mx-auto h-6 w-6 text-rose-400" />
            <p className="text-sm text-rose-200">{error}</p>
          </div>
        ) : rows === null ? (
          <div role="status" className="flex items-center justify-center gap-2 p-10 text-sm text-zinc-500">
            <Loader2 className="h-4 w-4 animate-spin text-[#facc15]" /> Loading…
          </div>
        ) : rows.length === 0 ? (
          <p className="p-10 text-center text-sm text-zinc-400">{current.empty}</p>
        ) : (
          <ul className="divide-y divide-white/[0.06]">
            {rows.map((c) => (
              <li key={c.id} className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                <div className="min-w-0 space-y-0.5">
                  <p className="truncate text-sm font-semibold text-white">{c.title}</p>
                  <p className="text-xs text-zinc-400">
                    {formatClassTime(c.scheduled_start)} · {c.teacher_name || "No teacher"}
                    {c.batch_name ? ` · ${c.batch_name}` : ""}
                  </p>
                  {view === "not_held" && c.not_held_reason && <p className="text-xs text-zinc-300">Reason: {c.not_held_reason}</p>}
                  {view === "not_held" && (
                    <p className="text-xs text-zinc-400">
                      {c.makeup_start ? `Make-up class: ${formatClassTime(c.makeup_start)}` : "No make-up class scheduled"}
                    </p>
                  )}
                  {(view === "open" || view === "overdue") && (
                    <p className={`text-xs ${c.overdue ? "font-semibold text-rose-300" : "text-amber-300"}`}>
                      {c.overdue ? `Overdue since ${formatClassTime(c.deadline)}` : `Due by ${formatClassTime(c.deadline)}`}
                      {c.has_report ? " · report written, attendance not confirmed" : ""}
                    </p>
                  )}
                  {view === "late" && (
                    <p className="text-xs text-zinc-400">
                      Closed {c.closed_at ? formatClassTime(c.closed_at) : ""}
                      {c.attendance_changes ? ` · ${c.attendance_changes} attendance changed from Zoom` : ""}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 gap-2">
                  <button
                    type="button"
                    onClick={() => setOpenId(c.id)}
                    className="h-8 rounded-lg border border-white/10 px-3 text-xs text-zinc-200 hover:bg-white/5"
                  >
                    Open
                  </button>
                  {view === "open" || view === "overdue" ? (
                    <button
                      type="button"
                      onClick={() => act(c, "excuse")}
                      className="h-8 rounded-lg border border-white/10 px-3 text-xs text-zinc-200 hover:bg-white/5"
                    >
                      Excuse
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => act(c, "reopen")}
                      className="h-8 rounded-lg border border-white/10 px-3 text-xs text-zinc-200 hover:bg-white/5"
                    >
                      Reopen
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {openId !== null && (
        <CloseClassModal
          classId={openId}
          onClose={() => setOpenId(null)}
          onDone={() => {
            setOpenId(null);
            load(view);
          }}
        />
      )}
    </div>
  );
}
