"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { fetchPrograms, type ProgramCard } from "@/lib/programsApi";
import ProgramCardLink from "./ProgramCardLink";

/** "Our Programs" on the homepage: the programs marked for Home. Shows nothing when there are none. */
export default function HomePrograms() {
  const [programs, setPrograms] = useState<ProgramCard[]>([]);

  useEffect(() => {
    let alive = true;
    fetchPrograms(true)
      .then((data) => alive && setPrograms(data.results))
      .catch(() => {
        // the homepage works without this section
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!programs.length) return null;

  return (
    <section aria-labelledby="home-programs" className="relative z-20 mx-auto w-full max-w-7xl px-6 py-24">
      <div className="mb-10 flex items-end justify-between gap-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.3em] text-[#facc15]">Events</p>
          <h2 id="home-programs" className="mt-2 text-4xl font-bold tracking-tighter text-white md:text-5xl">
            Our Programs
          </h2>
        </div>
        <Link
          href="/programs"
          className="hidden items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-zinc-300 hover:text-[#facc15] sm:inline-flex"
        >
          See all programs <ArrowRight className="h-4 w-4" />
        </Link>
      </div>

      {/* Phones: swipe sideways. Larger screens: a grid. */}
      <div className="-mx-6 flex snap-x snap-mandatory gap-5 overflow-x-auto px-6 pb-2 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-3">
        {programs.map((p) => (
          <ProgramCardLink key={p.id} program={p} className="w-[82%] shrink-0 snap-start sm:w-auto" />
        ))}
      </div>

      <Link
        href="/programs"
        className="mt-6 inline-flex items-center gap-1.5 text-sm font-semibold text-zinc-300 hover:text-[#facc15] sm:hidden"
      >
        See all programs <ArrowRight className="h-4 w-4" />
      </Link>
    </section>
  );
}
