"use client";

import { useEffect, useState } from "react";
import { countMyExamsToDo } from "@/lib/examsApi";

const CHECK_MS = 2 * 60_000;

/** How many exams are open for the signed-in student and not taken yet, kept fresh while the page is open. */
export function useExamsToDo(enabled: boolean) {
  const [count, setCount] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const check = () => {
      if (document.hidden) return;
      countMyExamsToDo().then(
        (reply) => alive && setCount(reply.count),
        () => undefined,
      );
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    window.addEventListener("focus", check);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [enabled]);

  return enabled ? count : 0;
}

/** The yellow number next to "Exams". */
export function ExamsToDoBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <>
      <span className="sr-only"> ({count} waiting)</span>
      <span
        aria-hidden="true"
        className="ml-1.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-[#facc15] text-black text-[10px] font-extrabold"
      >
        {count > 9 ? "9+" : count}
      </span>
    </>
  );
}
