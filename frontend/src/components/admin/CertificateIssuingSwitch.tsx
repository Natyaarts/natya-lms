"use client";

import { useEffect, useState } from "react";
import { CirclePause, CircleCheck } from "lucide-react";
import { fetchIssuing, saveIssuing } from "@/lib/certificateDesignApi";

/**
 * Admin switch for issuing certificates. While off, students who finish a course get no
 * certificate and no notification. Certificates issued earlier are not affected.
 */
export default function CertificateIssuingSwitch() {
  const [on, setOn] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchIssuing()
      .then((r) => setOn(r.issuing_enabled))
      .catch((e: Error) => setError(e.message));
  }, []);

  const change = async (next: boolean) => {
    const question = next
      ? "Turn on certificate issuing?\n\nFrom now on, every student who finishes a course will get a certificate and an app notification."
      : "Turn off certificate issuing?\n\nStudents who finish a course will not get a certificate or a notification until you turn it on again.";
    if (!window.confirm(question)) return;
    setBusy(true);
    setError("");
    try {
      setOn((await saveIssuing(next)).issuing_enabled);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (on === null && !error) return null;

  return (
    <div
      data-testid="issuing-switch"
      className={`mb-6 rounded-2xl border p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
        on ? "border-green-500/30 bg-green-500/5" : "border-white/10 bg-zinc-900"
      }`}
    >
      <div className="flex items-start gap-3">
        {on ? (
          <CircleCheck className="w-5 h-5 text-green-400 shrink-0 mt-0.5" />
        ) : (
          <CirclePause className="w-5 h-5 text-zinc-400 shrink-0 mt-0.5" />
        )}
        <div role="status">
          <p className="text-sm font-bold text-white">
            {on === null ? "Certificate issuing" : on ? "Certificate issuing is on" : "Certificate issuing is off"}
          </p>
          <p className="text-xs text-zinc-400 mt-0.5">
            {on
              ? "Students who finish a course get a certificate and an app notification."
              : "No student gets a new certificate or notification. Certificates issued earlier are not changed."}
          </p>
          {error && <p className="text-xs text-red-400 mt-1">{error}</p>}
        </div>
      </div>
      {on !== null && (
        <button
          type="button"
          disabled={busy}
          onClick={() => change(!on)}
          className={`shrink-0 px-4 py-2 rounded-xl text-xs font-bold border transition-colors disabled:opacity-50 ${
            on
              ? "border-white/15 text-zinc-200 hover:bg-white/5"
              : "border-[#facc15]/40 text-[#facc15] hover:bg-[#facc15]/10"
          }`}
        >
          {busy ? "Saving..." : on ? "Turn off issuing" : "Turn on issuing"}
        </button>
      )}
    </div>
  );
}
