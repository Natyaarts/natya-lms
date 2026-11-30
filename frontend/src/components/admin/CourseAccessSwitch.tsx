"use client";

import { useEffect, useState } from "react";
import { Loader2, PauseCircle, PlayCircle } from "lucide-react";

// A course card's access state, as GET /api/users/admin-users/<id>/courses/ returns it.
export interface CourseAccessState {
  access_paused?: boolean;
  paused_at?: string | null;
  paused_by_name?: string;
  pause_reason?: string;
}

export const STUDENT_PAUSED_MESSAGE = "Your access to this course is paused, please contact the academy.";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

function csrfToken() {
  if (typeof document === "undefined" || !document.cookie) return "";
  const hit = document.cookie.split(";").map((c) => c.trim()).find((c) => c.startsWith("csrftoken="));
  return hit ? decodeURIComponent(hit.substring("csrftoken=".length)) : "";
}

interface Props {
  userId: number | string;
  courseId: number;
  courseTitle: string;
  state: CourseAccessState;
  onChanged: (next: CourseAccessState) => void;
}

// The admin "Access" switch on a student's course card: pauses or resumes that one
// student's access to that one course (POST /api/users/admin-users/<id>/course-access/).
export default function CourseAccessSwitch({ userId, courseId, courseTitle, state, onChanged }: Props) {
  const paused = !!state.access_paused;
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!confirming) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !saving) setConfirming(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirming, saving]);

  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      const res = await fetch(`${API}/api/users/admin-users/${userId}/course-access/`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "X-CSRFToken": csrfToken() },
        body: JSON.stringify({ course_id: courseId, paused: !paused, reason: paused ? "" : reason.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || data.detail || "Could not change access. Please try again.");
        return;
      }
      onChanged({
        access_paused: !!data.access_paused,
        paused_at: data.paused_at ?? null,
        paused_by_name: data.paused_by_name || "",
        pause_reason: data.pause_reason || "",
      });
      setConfirming(false);
      setReason("");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={!paused}
        aria-label={`Course access for ${courseTitle}`}
        onClick={() => {
          setError("");
          setConfirming(true);
        }}
        title={paused ? "Access is paused. Click to resume." : "Access is on. Click to pause."}
        className="inline-flex items-center gap-2 px-2 py-1.5 rounded-xl hover:bg-white/5 transition-colors"
      >
        <span className={`text-[11px] font-semibold ${paused ? "text-amber-300" : "text-emerald-300"}`}>
          {paused ? "Paused" : "Access on"}
        </span>
        <span
          aria-hidden="true"
          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors ${
            paused ? "bg-zinc-700 border-white/10" : "bg-emerald-500/80 border-emerald-400/50"
          }`}
        >
          <span
            className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-all ${paused ? "left-0.5" : "left-[18px]"}`}
          />
        </span>
      </button>

      {confirming && (
        <div
          className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex justify-center p-4 overflow-y-auto"
          onClick={() => !saving && setConfirming(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="course-access-title"
            className="my-auto w-full max-w-md bg-zinc-900 border border-white/10 rounded-2xl p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 mb-3">
              {paused ? <PlayCircle className="w-6 h-6 text-emerald-400" /> : <PauseCircle className="w-6 h-6 text-amber-400" />}
              <h2 id="course-access-title" className="text-lg font-bold text-white">
                {paused ? "Resume access?" : "Pause access?"}
              </h2>
            </div>
            <p className="text-sm text-zinc-300 font-semibold mb-2">{courseTitle}</p>
            {paused ? (
              <p className="text-sm text-zinc-400">
                The student will get this course back exactly as before: lessons, videos, live classes and recordings.
              </p>
            ) : (
              <>
                <p className="text-sm text-zinc-400">
                  Until you turn access back on, the student cannot open this course&apos;s lessons or videos, see or join its
                  live classes, or watch its recordings, and gets no class reminders for it. Their other courses are not affected.
                  Nothing is deleted.
                </p>
                <p className="text-xs text-zinc-500 mt-3">The student sees:</p>
                <p className="text-sm text-amber-200 mt-1">&ldquo;{STUDENT_PAUSED_MESSAGE}&rdquo;</p>
                <label htmlFor="course-access-reason" className="block text-xs font-medium text-zinc-300 mt-4 mb-1.5">
                  Reason <span className="text-zinc-500 font-normal">(optional, only admins see it)</span>
                </label>
                <textarea
                  id="course-access-reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value.slice(0, 500))}
                  rows={2}
                  placeholder="e.g. Fees pending"
                  className="w-full bg-zinc-800 border border-white/10 rounded-xl px-3 py-2 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#facc15]"
                />
              </>
            )}
            {error && (
              <p role="alert" className="mt-3 text-xs text-red-400">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-3 mt-5">
              <button
                type="button"
                onClick={() => setConfirming(false)}
                disabled={saving}
                className="px-4 py-2 text-sm font-semibold text-zinc-400 hover:text-white disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submit}
                disabled={saving}
                className={`inline-flex items-center gap-2 px-5 py-2 rounded-xl text-sm font-bold disabled:opacity-50 transition-colors ${
                  paused ? "bg-emerald-500 hover:bg-emerald-400 text-black" : "bg-amber-400 hover:bg-amber-300 text-black"
                }`}
              >
                {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                {paused ? "Resume access" : "Pause access"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
