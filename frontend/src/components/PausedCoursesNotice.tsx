"use client";

import { useEffect, useState } from "react";
import { PauseCircle } from "lucide-react";

// A course an admin has paused for the signed-in student (GET /api/courses/paused/).
export interface PausedCourse {
  course_id: number;
  course_title: string;
  thumbnail?: string | null;
  paused_at?: string | null;
  message?: string;
}

export const PAUSED_MESSAGE = "Your access to this course is paused, please contact the academy.";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

// The signed-in student's paused courses; an empty list when there are none or on any error.
export async function fetchPausedCourses(): Promise<PausedCourse[]> {
  try {
    const res = await fetch(`${API}/api/courses/paused/`, { credentials: "include" });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

// Shows "Your access to this course is paused, please contact the academy." for each
// paused course (or just `courseId`'s), instead of the course simply disappearing.
export default function PausedCoursesNotice({ courseId, className = "" }: { courseId?: number; className?: string }) {
  const [items, setItems] = useState<PausedCourse[]>([]);

  useEffect(() => {
    let cancelled = false;
    fetchPausedCourses().then((rows) => {
      if (!cancelled) setItems(rows);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const shown = courseId == null ? items : items.filter((c) => c.course_id === courseId);
  if (shown.length === 0) return null;

  return (
    <div className={`space-y-3 ${className}`} role="status">
      {shown.map((c) => (
        <div
          key={c.course_id}
          data-testid={`paused-course-${c.course_id}`}
          className="flex items-start gap-3 p-4 rounded-2xl border border-amber-500/30 bg-amber-500/10"
        >
          <PauseCircle className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-bold text-white break-words">{c.course_title}</p>
            <p className="text-sm text-amber-200 mt-0.5">{c.message || PAUSED_MESSAGE}</p>
          </div>
        </div>
      ))}
    </div>
  );
}
