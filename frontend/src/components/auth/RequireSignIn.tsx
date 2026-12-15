"use client";

import { useEffect, type ReactNode } from "react";
import { useAuth } from "@/context/AuthContext";

/**
 * For pages that only make sense when signed in (My Learning, Live Classes...).
 * A visitor who is not signed in goes straight to the sign-in page and comes
 * back to this page afterwards; the empty page is never shown to them.
 */
export default function RequireSignIn({ children }: { children: ReactNode }) {
  const { isAuthenticated, loading } = useAuth();
  const mustSignIn = !loading && !isAuthenticated;

  useEffect(() => {
    if (!mustSignIn) return;
    const here = window.location.pathname + window.location.search;
    // replace: the back button doesn't return to a page that would bounce again.
    window.location.replace(`/login?next=${encodeURIComponent(here)}`);
  }, [mustSignIn]);

  if (!isAuthenticated) {
    return (
      <div role="status" className="min-h-screen bg-black flex flex-col items-center justify-center gap-3 text-sm text-zinc-400">
        <span className="w-8 h-8 rounded-full border-2 border-[#facc15] border-t-transparent animate-spin" aria-hidden="true" />
        {loading ? "Loading…" : "Please sign in to continue…"}
      </div>
    );
  }
  return <>{children}</>;
}
