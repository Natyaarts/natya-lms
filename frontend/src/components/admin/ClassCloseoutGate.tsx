"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ClipboardCheck, Clock } from "lucide-react";
import CloseClassModal from "@/components/admin/CloseClassModal";
import { fetchMyPendingCloseouts, formatClassTime, type CloseoutSummary } from "@/lib/classCloseoutApi";

/**
 * Teachers must close every class (attendance + class report). Pending classes show
 * as a banner; once one is overdue, teachers (not admins) cannot use the rest of the
 * portal until it is closed. Live Classes always stays open so a teacher can start
 * their next class. Loads on page change only, never on a timer.
 */
export default function ClassCloseoutGate({ pathname, blocking }: { pathname: string; blocking: boolean }) {
  const [items, setItems] = useState<CloseoutSummary[]>([]);
  // Opened from a reminder: /admin/...?close=<class id>
  const [openId, setOpenId] = useState<number | null>(() => {
    if (typeof window === "undefined") return null;
    const id = Number(new URLSearchParams(window.location.search).get("close"));
    return id > 0 ? id : null;
  });
  const [message, setMessage] = useState("");

  const load = useCallback(
    () =>
      fetchMyPendingCloseouts().then(
        (r) => setItems(Array.isArray(r?.results) ? r.results : []),
        () => undefined, // never lock anyone out because the check failed
      ),
    [],
  );

  useEffect(() => {
    load();
  }, [load, pathname]);

  const overdue = items.filter((i) => i.overdue);
  const locked = blocking && overdue.length > 0 && !pathname.startsWith("/admin/live-classes");

  const modal = openId !== null && (
    <CloseClassModal
      classId={openId}
      onClose={() => setOpenId(null)}
      onDone={(m) => {
        setOpenId(null);
        setMessage(m);
        load();
      }}
    />
  );

  const list = (
    <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08]">
      {items.map((c) => (
        <li key={c.id} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-white">{c.title}</p>
            <p className="text-xs text-zinc-500">
              {formatClassTime(c.scheduled_start)}
              {c.batch_name ? ` · ${c.batch_name}` : ""}
              {" · "}
              <span className={c.overdue ? "font-semibold text-rose-300" : "text-amber-300"}>
                {c.overdue ? "Overdue" : `Due by ${formatClassTime(c.deadline)}`}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={() => setOpenId(c.id)}
            className="shrink-0 rounded-lg bg-[#facc15] px-3 py-1.5 text-xs font-semibold text-black hover:bg-[#fde047]"
          >
            Close class
          </button>
        </li>
      ))}
    </ul>
  );

  return (
    <>
      {message && (
        <div role="status" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-200">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4" /> {message}
          </span>
          <button type="button" onClick={() => setMessage("")} className="text-xs text-emerald-300 hover:underline">
            Dismiss
          </button>
        </div>
      )}

      {locked ? (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 p-4" role="dialog" aria-modal="true" aria-labelledby="closeout-gate-title">
          <div className="w-full max-w-xl space-y-4 rounded-2xl border border-white/10 bg-zinc-900 p-5 shadow-2xl">
            <div>
              <h2 id="closeout-gate-title" className="flex items-center gap-2 text-lg font-bold text-white">
                <Clock className="h-5 w-5 text-rose-400" /> Classes waiting to be closed
              </h2>
              <p className="mt-1 text-sm text-zinc-400">
                Add attendance and the class report for these classes to continue. You can still start your next class from{" "}
                <Link href="/admin/live-classes" className="text-[#facc15] hover:underline">
                  Live Classes
                </Link>
                .
              </p>
            </div>
            <div className="max-h-[50vh] overflow-y-auto">{list}</div>
          </div>
        </div>
      ) : (
        items.length > 0 && (
          <section aria-label="Classes to close" className="mb-6 space-y-3 rounded-2xl border border-amber-500/25 bg-amber-500/[0.06] p-4">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
              <ClipboardCheck className="h-4 w-4 text-amber-300" />
              {items.length === 1 ? "1 class needs" : `${items.length} classes need`} attendance and a class report
            </h2>
            {list}
          </section>
        )
      )}

      {modal}
    </>
  );
}
