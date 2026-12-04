"use client";

/**
 * A clear, always-visible bar shown while an admin is viewing the site AS
 * another user (internal testing). It appears only when /api/users/me/ reports
 * this session as impersonated, and "Exit" hands the admin session back.
 */
import { useState } from "react";
import { UserCog } from "lucide-react";
import { useAuth } from "@/context/AuthContext";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

function csrfToken(): string {
  if (typeof document === "undefined") return "";
  const found = document.cookie.split("; ").find((c) => c.startsWith("csrftoken="));
  return found ? decodeURIComponent(found.slice("csrftoken=".length)) : "";
}

export default function ImpersonationBanner() {
  const { user } = useAuth();
  const [leaving, setLeaving] = useState(false);

  if (!user?.impersonated) return null;

  const viewingAs = [user.first_name, user.last_name].filter(Boolean).join(" ") || user.username;

  const exit = async () => {
    setLeaving(true);
    try {
      await fetch(`${API}/api/users/impersonate/stop/`, {
        method: "POST",
        credentials: "include",
        headers: { "X-CSRFToken": csrfToken() },
      });
    } catch {
      /* fall through: a full reload below re-checks the session either way */
    }
    window.location.href = "/admin/users";
  };

  return (
    <div
      role="status"
      className="fixed bottom-0 inset-x-0 z-[60] bg-amber-500 text-black shadow-[0_-2px_12px_rgba(0,0,0,0.3)]"
    >
      <div className="max-w-5xl mx-auto px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap">
        <span className="flex items-center gap-2 text-sm font-semibold min-w-0">
          <UserCog className="w-4 h-4 shrink-0" />
          <span className="truncate">
            Viewing as <strong>{viewingAs}</strong> — for internal testing
            {user.impersonator ? ` (you are ${user.impersonator.name})` : ""}.
          </span>
        </span>
        <button
          type="button"
          onClick={exit}
          disabled={leaving}
          className="shrink-0 px-4 py-1.5 rounded-lg bg-black text-white text-xs font-bold hover:bg-zinc-800 transition-colors disabled:opacity-60"
        >
          {leaving ? "Exiting…" : "Exit to my account"}
        </button>
      </div>
    </div>
  );
}
