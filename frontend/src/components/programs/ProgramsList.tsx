"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { useForceDarkTheme } from "@/components/theme/ThemeToggle";
import { fetchPrograms, type ProgramCard } from "@/lib/programsApi";
import ProgramCardLink from "./ProgramCardLink";

/** /programs: every shown program, newest first. */
export default function ProgramsList() {
  useForceDarkTheme();
  const [programs, setPrograms] = useState<ProgramCard[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchPrograms()
      .then((data) => setPrograms(data.results))
      .catch((e: Error) => setError(e.message));
  }, []);

  return (
    <main className="mx-auto w-full max-w-7xl px-6 pb-24 pt-28 text-white">
      <p className="text-xs font-bold uppercase tracking-[0.3em] text-[#facc15]">Events</p>
      <h1 className="mt-2 text-4xl font-bold tracking-tighter md:text-5xl">Our Programs</h1>
      <p className="mt-3 max-w-2xl text-zinc-400">Photos and videos from our programs and performances.</p>

      {error ? (
        <p className="mt-12 text-sm text-red-300">{error}</p>
      ) : programs === null ? (
        <div className="mt-16 flex justify-center text-zinc-500" role="status">
          <Loader2 className="h-6 w-6 animate-spin" />
          <span className="sr-only">Loading programs</span>
        </div>
      ) : programs.length === 0 ? (
        <p className="mt-12 text-zinc-500">Programs will appear here soon.</p>
      ) : (
        <div className="mt-10 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {programs.map((p) => (
            <ProgramCardLink key={p.id} program={p} />
          ))}
        </div>
      )}
    </main>
  );
}
