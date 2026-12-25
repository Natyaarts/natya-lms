import Link from "next/link";
import { ArrowRight, CalendarDays } from "lucide-react";
import { programCounts, programWhenWhere, type ProgramCard } from "@/lib/programsApi";

/** A program's cover card: picture, heading, short text, counts. Opens the program page. */
export default function ProgramCardLink({ program, className = "" }: { program: ProgramCard; className?: string }) {
  const whenWhere = programWhenWhere(program);
  const counts = programCounts(program);
  return (
    <Link
      href={`/programs/${program.slug}`}
      className={`group block overflow-hidden rounded-[1.5rem] border border-white/10 bg-[#0b0b0b] transition-colors hover:border-[#facc15]/40 ${className}`}
    >
      <div className="relative aspect-[16/10] overflow-hidden bg-zinc-900">
        {program.cover_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={program.cover_url}
            alt=""
            loading="lazy"
            className="absolute inset-0 h-full w-full object-cover transition-transform duration-700 group-hover:scale-105"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center text-zinc-700">
            <CalendarDays className="h-10 w-10" />
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/80 to-transparent" />
        {whenWhere && (
          <p className="absolute bottom-3 left-4 right-4 text-xs font-semibold uppercase tracking-[0.15em] text-[#facc15] drop-shadow">
            {whenWhere}
          </p>
        )}
      </div>
      <div className="p-5">
        <h3 className="text-lg font-semibold leading-snug text-white">{program.title}</h3>
        {program.summary && <p className="mt-1.5 line-clamp-3 text-sm leading-relaxed text-zinc-400">{program.summary}</p>}
        <p className="mt-4 flex items-center justify-between text-xs text-zinc-500">
          <span>{counts || "Photos coming soon"}</span>
          <span className="inline-flex items-center gap-1 font-semibold text-zinc-200 group-hover:text-[#facc15]">
            View <ArrowRight className="h-3.5 w-3.5" />
          </span>
        </p>
      </div>
    </Link>
  );
}
