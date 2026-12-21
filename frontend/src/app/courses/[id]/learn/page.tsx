"use client";

import { useCallback, useEffect, useState, useRef } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { motion, AnimatePresence } from "framer-motion";
import {
  Play, Check, ChevronLeft, Lock, ClipboardList, Trophy, Clock,
  FileText, RotateCcw, Award
} from "lucide-react";
import WebVideoPlayer from "@/components/player/WebVideoPlayer";
import { hasCourseWork, isLiveCourse } from "@/lib/myCourse";
import { materialsOf } from "@/lib/materials";
import { MaterialList } from "@/components/materials/ModuleMaterials";
import LessonCompletePanel from "@/components/learn/LessonCompletePanel";

// Phase 4.3: assessment status -> badge label/color + CTA label/href,
// reusing the exact status values ModuleSerializer.get_assessments
// computes server-side (courses/serializers.py) -- never re-derived
// client-side.
function assessmentStatusMeta(assessment: any) {
  // Phase 4.4, Section 15: CTA wording only -- the status VALUES and
  // access rules are unchanged from Phase 4.3.
  switch (assessment.status) {
    case "IN_PROGRESS":
      return { label: "In Progress", badgeClass: "bg-blue-500/15 text-blue-400", cta: "Continue Assessment", href: `/assessments/attempt/${assessment.attempt_id}` };
    case "PASSED":
      return { label: "Passed", badgeClass: "bg-green-500/15 text-green-400", cta: "View Result", href: `/assessments/attempt/${assessment.attempt_id}` };
    case "FAILED":
      return { label: "Failed", badgeClass: "bg-red-500/15 text-red-400", cta: "Retry Assessment", href: `/assessments/${assessment.id}` };
    case "MAX_ATTEMPTS_REACHED":
      return { label: "Max Attempts Reached", badgeClass: "bg-zinc-700/40 text-zinc-400", cta: "View Result", href: `/assessments/attempt/${assessment.attempt_id}` };
    default:
      return { label: "Not Started", badgeClass: "bg-zinc-700/40 text-zinc-400", cta: "Start Assessment", href: `/assessments/${assessment.id}` };
  }
}

// Phase 4.7: assignment status -> badge label/color, reusing the exact
// status values ModuleSerializer.get_assignments computes server-side
// (courses/serializers.py's _serialize_assignment_summary_for_student)
// -- never re-derived client-side. Every status routes to the same
// detail/submit page; that page itself decides what to show (submit
// form, submitted-awaiting-grading, grade+feedback, or resubmit form).
function assignmentStatusMeta(assignment: any) {
  switch (assignment.status) {
    case "SUBMITTED":
      return { label: "Submitted", badgeClass: "bg-blue-500/15 text-blue-400" };
    case "GRADED":
      return { label: "Graded", badgeClass: "bg-green-500/15 text-green-400" };
    case "RETURNED_FOR_REVISION":
      return { label: "Revision Requested", badgeClass: "bg-orange-500/15 text-orange-400" };
    default:
      return { label: "Not Submitted", badgeClass: "bg-zinc-700/40 text-zinc-400" };
  }
}

// Canonical language list, kept in sync with backend/courses/languages.py.
// Used to display a friendly name when a track's language_name isn't set
// (e.g. legacy AI-generated rows created before that field existed).
const LANGUAGE_NAME_MAP: Record<string, string> = {
  ml: "Malayalam", hi: "Hindi", ta: "Tamil", te: "Telugu", kn: "Kannada",
  bn: "Bengali", mr: "Marathi", gu: "Gujarati", pa: "Punjabi", ar: "Arabic",
  fr: "French", de: "German", es: "Spanish", pt: "Portuguese", it: "Italian",
  ja: "Japanese", ko: "Korean", zh: "Chinese", ru: "Russian",
};

const languageDisplayName = (audio: { language_code: string; language_name?: string }) => {
  if (audio.language_name) return audio.language_name;
  const base = audio.language_code.split('-')[0].toLowerCase();
  return LANGUAGE_NAME_MAP[base] || audio.language_code;
};

export default function CourseLearnPage() {
  const { id } = useParams();
  const [course, setCourse] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [activeLesson, setActiveLesson] = useState<any>(null);

  // Lesson Progress State and Refs
  const [savedProgressPosition, setSavedProgressPosition] = useState<number>(0);
  // The video the student has just watched to the end (the server decides),
  // and the part to play again after a wrong answer.
  const [watchedLessonId, setWatchedLessonId] = useState<number | null>(null);
  const [playFrom, setPlayFrom] = useState<{ seconds: number } | null>(null);
  const playerBoxRef = useRef<HTMLDivElement>(null);
  const lastSavedTime = useRef<number>(0);
  const activeLessonIdRef = useRef<number | null>(null);

  // Playback authorization state for active lesson
  const [playbackAuth, setPlaybackAuth] = useState<{
    video_url: string;
    video_duration?: number;
    watermark?: {
      enabled: boolean;
      text: string;
      student_id: string;
      moving: boolean;
      interval_seconds: number;
    };
    protection?: {
      watermark_enabled: boolean;
      download_enabled: boolean;
      screen_capture_protection_enabled: boolean;
    };
    expires_in?: number;
    translated_audios?: any[];
  } | null>(null);
  const [playbackAuthError, setPlaybackAuthError] = useState<string | null>(null);
  const [playbackLoading, setPlaybackLoading] = useState(false);

  const getCsrfToken = () => {
    let csrfToken = "";
    if (typeof document !== 'undefined' && document.cookie) {
      const cookies = document.cookie.split(';');
      for (let i = 0; i < cookies.length; i++) {
        const cookie = cookies[i].trim();
        if (cookie.startsWith('csrftoken=')) {
          csrfToken = decodeURIComponent(cookie.substring('csrftoken='.length));
          break;
        }
      }
    }
    return csrfToken;
  };

  const saveProgress = async (lessonId: number, position: number, duration: number, completed: boolean) => {
    if (!lessonId) return;

    let finalPosition = position;
    if (duration > 0 && finalPosition > duration) {
      finalPosition = duration;
    }
    if (finalPosition < 0) {
      finalPosition = 0;
    }

    try {
      const csrfToken = getCsrfToken();
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
      };
      if (csrfToken) {
        headers["X-CSRFToken"] = csrfToken;
      }

      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/courses/lessons/${lessonId}/progress/`, {
        method: "POST",
        headers: headers,
        body: JSON.stringify({
          last_watched_position: finalPosition,
          video_duration: duration,
          completed: completed
        }),
        credentials: "include"
      });

      if (res.ok) {
        // Update lastSavedTime only after a successful save
        lastSavedTime.current = finalPosition;
        const saved = await res.json().catch(() => null);
        if (saved?.watched && activeLessonIdRef.current === lessonId) setWatchedLessonId(lessonId);
        return saved;
      }
    } catch (err) {
      console.error("Failed to save progress:", err);
    }
  };

  // Fetch progress for active lesson
  useEffect(() => {
    if (!activeLesson?.id) return;

    const lessonId = activeLesson.id;
    activeLessonIdRef.current = lessonId;

    // Reset temporary states
    setSavedProgressPosition(0);
    setPlayFrom(null);
    lastSavedTime.current = 0;

    const fetchProgress = async () => {
      try {
        const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/courses/lessons/${lessonId}/progress/`, {
          credentials: "include"
        });
        if (res.ok) {
          const data = await res.json();
          // Protect against race conditions
          if (activeLessonIdRef.current === lessonId) {
            const position = data.last_watched_position || 0;
            setSavedProgressPosition(position);
            lastSavedTime.current = position;
          }
        }
      } catch (err) {
        console.error("Failed to load progress:", err);
      }
    };

    fetchProgress();
  }, [activeLesson?.id]);

  // Fetch playback authorization (short-lived signed URL, watermark, protection settings)
  useEffect(() => {
    if (!activeLesson?.id || activeLesson.is_locked) {
      setPlaybackAuth(null);
      setPlaybackAuthError(null);
      setPlaybackLoading(false);
      return;
    }

    const lessonId = activeLesson.id;
    let isCancelled = false;

    const fetchPlaybackAuth = async () => {
      setPlaybackLoading(true);
      try {
        const res = await fetch(
          `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/courses/lessons/${lessonId}/playback-auth/`,
          {
            credentials: "include",
          }
        );
        if (isCancelled) return;
        if (res.ok) {
          const data = await res.json();
          setPlaybackAuth(data);
          setPlaybackAuthError(null);
        } else if (res.status === 403) {
          const errData = await res.json().catch(() => ({}));
          setPlaybackAuth(null);
          setPlaybackAuthError(errData.detail || "You do not have active access to this lesson's video.");
        } else {
          const errData = await res.json().catch(() => ({}));
          setPlaybackAuth(null);
          setPlaybackAuthError(errData.detail || "Unable to authorize playback. Please try again.");
        }
      } catch (err) {
        if (!isCancelled) {
          console.error("Playback authorization fetch failed:", err);
          setPlaybackAuth(null);
          setPlaybackAuthError("Network error while authorizing playback. Please check your connection.");
        }
      } finally {
        if (!isCancelled) {
          setPlaybackLoading(false);
        }
      }
    };

    fetchPlaybackAuth();

    return () => {
      isCancelled = true;
    };
  }, [activeLesson?.id, activeLesson?.is_locked]);

  // Step 5: Refresh expiring signed playback media URLs (video and translated audio)
  const handleRefreshPlaybackUrls = useCallback(async (): Promise<{
    videoUrl: string;
    translatedAudios?: any[];
    expiresIn?: number;
  } | null> => {
    if (!activeLesson?.id) return null;
    try {
      const res = await fetch(
        `${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/courses/lessons/${activeLesson.id}/playback-auth/`,
        {
          credentials: "include",
        }
      );
      if (res.ok) {
        const data = await res.json();
        setPlaybackAuth(data);
        return {
          videoUrl: data.video_url,
          translatedAudios: data.translated_audios || [],
          expiresIn: data.expires_in,
        };
      } else if (res.status === 403) {
        const errData = await res.json().catch(() => ({}));
        setPlaybackAuth(null);
        setPlaybackAuthError(errData.detail || "Your access to this lesson's video has expired.");
        return null;
      }
    } catch (err) {
      console.warn("Failed to refresh playback URLs.");
    }
    return null;
  }, [activeLesson?.id]);


  // Phase 4.5: refreshes just the course/module completion numbers
  // (re-fetches the same GET /api/courses/<id>/ the mount effect below
  // uses) WITHOUT touching activeLesson -- reused after a lesson is
  // marked complete or an assessment is submitted, per "progress should
  // eventually reflect the new backend state without a full browser
  // restart." No new data-fetching pattern: the exact same endpoint and
  // fetch call as the initial load.
  const refreshCourseProgress = useCallback(async () => {
    try {
      const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/courses/${id}/`, {
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        setCourse(data);
      }
    } catch (err) {
      console.error("Failed to refresh course progress:", err);
    }
  }, [id]);

  useEffect(() => {
    const fetchCourse = async () => {
      try {
        const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000'}/api/courses/${id}/`, {
          credentials: "include"
        });
        if (res.ok) {
          const data = await res.json();
          setCourse(data);

          if (data.modules && data.modules.length > 0) {
            // Prefer the first UNLOCKED lesson as the default view (an
            // is_locked lesson has no playable video_file) -- fall back to
            // the very first lesson overall so the course structure is
            // still shown if nothing is unlocked yet.
            let firstLesson: any = null;
            let firstUnlockedLesson: any = null;
            for (let module of data.modules) {
              if (module.lessons && module.lessons.length > 0) {
                if (!firstLesson) firstLesson = module.lessons[0];
                const unlocked = module.lessons.find((l: any) => !l.is_locked);
                if (unlocked) {
                  firstUnlockedLesson = unlocked;
                  break;
                }
              }
            }
            setActiveLesson(firstUnlockedLesson || firstLesson);
          }
        }
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    };
    if (id) fetchCourse();
  }, [id]);



  if (loading) return (
    <div className="min-h-screen bg-[#050505] flex flex-col items-center justify-center gap-4 text-[#facc15]">
      <span className="h-8 w-8 border-2 border-[#facc15]/30 border-t-[#facc15] rounded-full animate-spin" />
      <span className="text-sm font-medium tracking-wide text-zinc-500">Loading player…</span>
    </div>
  );
  if (!course) return (
    <div className="min-h-screen bg-[#050505] text-white flex flex-col items-center justify-center gap-3 p-8">
      <p className="text-lg font-medium text-zinc-300">Course not found.</p>
      <Link href="/dashboard" className="text-sm text-[#facc15] hover:underline font-medium">Back to Dashboard</Link>
    </div>
  );

  // Derived, purely for display: flatten modules -> lessons so we can show a
  // "Module X · Lesson Y" breadcrumb and Previous/Next navigation. Read-only,
  // doesn't touch the video/audio playback or sync logic above.
  const flatLessons: { lesson: any; moduleTitle: string; moduleIdx: number; lessonIdx: number }[] = [];
  course.modules?.forEach((m: any, mIdx: number) => {
    m.lessons?.forEach((l: any, lIdx: number) => {
      flatLessons.push({ lesson: l, moduleTitle: m.title, moduleIdx: mIdx, lessonIdx: lIdx });
    });
  });
  const activeFlatIndex = flatLessons.findIndex(f => f.lesson.id === activeLesson?.id);
  const activeFlatEntry = activeFlatIndex >= 0 ? flatLessons[activeFlatIndex] : null;
  const showsProgress = !isLiveCourse(course) && typeof course.completion_percentage === "number";
  const completedLessons = flatLessons.filter(f => f.lesson.is_completed).length;
  const prevEntry = activeFlatIndex > 0 ? flatLessons[activeFlatIndex - 1] : null;
  const nextEntry = activeFlatIndex >= 0 && activeFlatIndex < flatLessons.length - 1 ? flatLessons[activeFlatIndex + 1] : null;

  return (
    <div className="min-h-screen bg-[#050505] text-white flex flex-col md:flex-row md:h-screen md:overflow-hidden">

      {/* Sidebar: Curriculum */}
      <div className="order-2 md:order-1 w-full md:w-80 bg-gradient-to-b from-zinc-950 to-black border-t md:border-t-0 md:border-r border-white/5 flex flex-col md:h-full md:overflow-hidden shrink-0">
        <div className="p-5 border-b border-white/5 shrink-0 bg-white/[0.02]">
          <Link href={`/my-courses/${id}`} className="inline-flex items-center gap-2 text-zinc-400 hover:text-white text-sm mb-4 font-medium transition-colors group">
            <span className="w-7 h-7 rounded-full bg-white/5 group-hover:bg-white/10 flex items-center justify-center transition-colors">
              <ChevronLeft className="w-4 h-4" />
            </span>
            Back to course
          </Link>
          <h2 className="font-bold text-lg leading-tight tracking-tight">{course.title}</h2>
          {flatLessons.length > 0 && (
            <p className="text-xs text-zinc-500 mt-1.5 font-medium">
              {showsProgress && `${completedLessons} of `}
              {flatLessons.length} {showsProgress ? 'video' : 'lesson'}{flatLessons.length !== 1 ? 's' : ''}
              {showsProgress && ' completed'}
            </p>
          )}
          {/* Phase 4.5: real, backend-derived course completion -- null
              (no course access, or anonymous) simply renders nothing,
              never a fabricated 0%. A course with no lessons or tests
              (most live courses) is reported as 100% complete, which
              means nothing, so it shows no progress at all. */}
          {typeof course.completion_percentage === "number" && hasCourseWork(course) && (
            <div className="mt-3">
              <div className="flex items-center justify-between text-[11px] font-semibold mb-1">
                <span className={course.is_completed ? "text-green-400" : "text-zinc-400"}>
                  {course.is_completed ? "Course Completed" : "Course Progress"}
                </span>
                <span className="text-zinc-500">{course.completion_percentage}%</span>
              </div>
              <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                <div
                  className={`h-full rounded-full ${course.is_completed ? "bg-green-400" : "bg-[#facc15]"}`}
                  style={{ width: `${course.completion_percentage}%` }}
                />
              </div>
              {/* Phase 4.6: shown ONLY when the backend says this course
                  is complete -- never computed/guessed client-side. */}
              {course.is_completed && (
                <Link
                  href={`/certificates/${id}`}
                  className="mt-3 flex items-center justify-center gap-2 w-full py-2 rounded-full bg-green-500/15 text-green-400 text-xs font-semibold hover:bg-green-500/25 transition-colors"
                >
                  <Award className="w-3.5 h-3.5" />
                  <span>View Your Certificate</span>
                </Link>
              )}
            </div>
          )}
        </div>

        <div className="md:overflow-y-auto md:flex-1 p-3 [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-white/10 [&::-webkit-scrollbar-thumb]:rounded-full">
          {course.modules?.map((module: any, idx: number) => (
            <div key={module.id} className="mb-6">
              <h3 className="flex items-center gap-2 text-xs font-bold text-zinc-500 px-3 mb-3 uppercase tracking-widest">
                <span className="w-1 h-3 bg-[#facc15]/40 rounded-full shrink-0" />
                <span className="flex-1">Module {idx + 1}: {module.title}</span>
                {typeof module.completion_percentage === "number" && (
                  module.is_completed ? (
                    <Check className="w-3.5 h-3.5 text-green-400 normal-case" />
                  ) : (
                    <span className="normal-case text-zinc-600">{module.completion_percentage}%</span>
                  )
                )}
              </h3>
              <div className="space-y-1">
                {module.lessons?.map((lesson: any, lIdx: number) => {
                  const isActive = activeLesson?.id === lesson.id;
                  return (
                    <button
                      key={lesson.id}
                      onClick={() => setActiveLesson(lesson)}
                      className={`w-full text-left px-3 py-3 rounded-xl text-sm flex items-center gap-3 transition-all duration-200 ${isActive
                          ? 'bg-gradient-to-r from-[#facc15]/20 to-[#facc15]/5 text-[#facc15] font-semibold shadow-inner ring-1 ring-[#facc15]/20'
                          : 'text-zinc-300 hover:bg-white/5 hover:translate-x-0.5'
                        }`}
                    >
                      <span className={`shrink-0 w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold transition-colors ${lesson.is_completed
                          ? 'bg-green-500 text-black'
                          : isActive
                            ? 'bg-[#facc15] text-black'
                            : 'bg-white/5 text-zinc-500'
                        }`}>
                        {lesson.is_completed ? (
                          <Check className="w-3.5 h-3.5" strokeWidth={3} role="img" aria-label="Completed" />
                        ) : isActive ? (
                          <Play className="w-2.5 h-2.5 fill-black ml-0.5" />
                        ) : (
                          lIdx + 1
                        )}
                      </span>
                      <span className="leading-relaxed truncate flex-1">{lesson.title}</span>
                      {lesson.is_locked && <Lock className="w-3.5 h-3.5 text-zinc-600 shrink-0" />}
                    </button>
                  );
                })}

                {/* Phase 4.3: assessment entries -- a separate destination
                    page (/assessments/...), not shown inline in the video
                    player, so these are plain nav links rather than
                    setActiveLesson buttons. Server-computed status/is_published
                    only -- no client-side guessing. */}
                {module.assessments?.map((assessment: any) => {
                  const meta = assessmentStatusMeta(assessment);
                  return (
                    <Link
                      key={`assessment-${assessment.id}`}
                      href={meta.href}
                      className="w-full text-left px-3 py-3 rounded-xl text-sm flex items-center gap-3 transition-all duration-200 text-zinc-300 hover:bg-white/5 hover:translate-x-0.5"
                    >
                      <span className="shrink-0 w-6 h-6 rounded-full flex items-center justify-center bg-white/5 text-[#facc15]">
                        {assessment.status === "PASSED" ? <Trophy className="w-3.5 h-3.5" /> : <ClipboardList className="w-3.5 h-3.5" />}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block leading-relaxed truncate font-medium">{assessment.title}</span>
                        <span className="flex items-center gap-2 text-[11px] text-zinc-500 mt-0.5">
                          <span>{assessment.question_count} question{assessment.question_count !== 1 ? 's' : ''}</span>
                          {assessment.time_limit_minutes && (
                            <span className="flex items-center gap-0.5"><Clock className="w-2.5 h-2.5" /> {assessment.time_limit_minutes}m</span>
                          )}
                        </span>
                      </span>
                      <span className={`shrink-0 text-[10px] font-semibold px-2 py-1 rounded-full ${meta.badgeClass}`}>
                        {meta.cta}
                      </span>
                    </Link>
                  );
                })}

                {/* Phase 4.7: assignment entries -- same "separate destination
                    page, server-computed status only" pattern as assessments
                    above. */}
                {module.assignments?.map((assignment: any) => {
                  const meta = assignmentStatusMeta(assignment);
                  return (
                    <Link
                      key={`assignment-${assignment.id}`}
                      href={`/assignments/${assignment.id}`}
                      className="w-full text-left px-3 py-3 rounded-xl text-sm flex items-center gap-3 transition-all duration-200 text-zinc-300 hover:bg-white/5 hover:translate-x-0.5"
                    >
                      <span className="shrink-0 w-6 h-6 rounded-full flex items-center justify-center bg-white/5 text-[#facc15]">
                        {assignment.status === "GRADED" ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : assignment.status === "RETURNED_FOR_REVISION" ? (
                          <RotateCcw className="w-3.5 h-3.5" />
                        ) : (
                          <FileText className="w-3.5 h-3.5" />
                        )}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="block leading-relaxed truncate font-medium">{assignment.title}</span>
                        <span className="flex items-center gap-2 text-[11px] text-zinc-500 mt-0.5">
                          <span>Max marks: {assignment.max_marks}</span>
                        </span>
                      </span>
                      <span className={`shrink-0 text-[10px] font-semibold px-2 py-1 rounded-full ${meta.badgeClass}`}>
                        {meta.label}
                      </span>
                    </Link>
                  );
                })}

                {/* Study materials (PDFs, pictures, documents...): opened
                    through a short-lived link the server hands out on click. */}
                {materialsOf(module).length > 0 && (
                  <div className="pt-2" aria-label={`Study materials for ${module.title}`}>
                    <p className="px-3 mb-1.5 text-[10px] font-bold uppercase tracking-widest text-zinc-600">Study materials</p>
                    <MaterialList materials={materialsOf(module)} compact />
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Main Content: Video Player */}
      <div className="order-1 md:order-2 w-full md:flex-1 md:h-full relative bg-black md:overflow-y-auto [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:bg-white/10 [&::-webkit-scrollbar-thumb]:rounded-full">
        {activeLesson ? (
          activeLesson.is_locked ? (
            <div className="w-full aspect-video md:aspect-auto md:h-full flex flex-col items-center justify-center text-zinc-600 bg-[#050505] p-6 text-center">
              <Lock className="w-14 h-14 mb-6 opacity-40" />
              <p className="text-lg font-medium text-zinc-300 mb-2">{activeLesson.title}</p>
              <p className="text-sm text-zinc-500 mb-6 max-w-sm">This lesson is locked. Enroll in this course or subscribe to a plan that includes it to watch.</p>
              <Link
                href={`/courses/${id}`}
                className="px-5 py-2.5 bg-[#facc15] text-black font-semibold text-sm rounded-full hover:bg-yellow-400 transition-colors"
              >
                View Course Options
              </Link>
            </div>
          ) : playbackLoading ? (
            <div className="w-full aspect-video bg-black flex flex-col items-center justify-center gap-3 text-[#facc15] md:rounded-2xl p-6">
              <span className="h-8 w-8 border-2 border-[#facc15]/30 border-t-[#facc15] rounded-full animate-spin" />
              <span className="text-xs font-medium text-zinc-400 tracking-wide">Authorizing secure playback…</span>
            </div>
          ) : playbackAuthError ? (
            <div className="w-full aspect-video md:aspect-auto md:h-full flex flex-col items-center justify-center text-zinc-600 bg-[#050505] p-6 text-center">
              <Lock className="w-14 h-14 mb-6 text-amber-500/80" />
              <p className="text-lg font-medium text-zinc-200 mb-2">{activeLesson.title}</p>
              <p className="text-sm text-zinc-400 mb-6 max-w-sm leading-relaxed">{playbackAuthError}</p>
              <Link
                href={`/courses/${id}`}
                className="px-5 py-2.5 bg-[#facc15] text-black font-semibold text-sm rounded-full hover:bg-yellow-400 transition-colors"
              >
                Renew or Enroll
              </Link>
            </div>
          ) : playbackAuth?.video_url ? (
            <div className="w-full flex flex-col relative">

              <div ref={playerBoxRef} className="relative bg-black md:p-6 md:pb-3">
                {/* Ambient glow behind the player frame */}
                <div className="hidden md:block absolute inset-6 bg-[#facc15]/5 blur-[80px] rounded-full pointer-events-none" />

                <WebVideoPlayer
                  videoUrl={playbackAuth.video_url}
                  title={activeLesson.title}
                  lessonId={activeLesson.id}
                  translatedAudios={playbackAuth.translated_audios || []}
                  savedProgressPosition={savedProgressPosition}
                  watermark={playbackAuth.watermark}
                  downloadEnabled={playbackAuth.protection?.download_enabled ?? false}
                  expiresIn={playbackAuth.expires_in}
                  onRefreshUrls={handleRefreshPlaybackUrls}
                  playFrom={playFrom}
                  onSaveProgress={async (pos, dur, comp) => {
                    const saved = await saveProgress(activeLesson.id, pos, dur, comp);
                    if (comp && saved?.completed) refreshCourseProgress();
                  }}
                />
              </div>

              {/* Lesson Details */}
              <div className="px-6 md:px-10 pt-6 pb-12 max-w-4xl">
                {activeFlatEntry && (
                  <div className="flex items-center gap-2 text-xs font-bold text-[#facc15]/80 uppercase tracking-widest mb-3">
                    <span className="w-1.5 h-1.5 rounded-full bg-[#facc15]/60" />
                    Module {activeFlatEntry.moduleIdx + 1} · Lesson {activeFlatEntry.lessonIdx + 1}
                  </div>
                )}
                <h1 className="text-2xl md:text-3xl font-bold mb-4 tracking-tight">{activeLesson.title}</h1>
                {activeLesson.description && (
                  <p className="text-zinc-400 leading-relaxed whitespace-pre-line text-base md:text-lg">{activeLesson.description}</p>
                )}

                {!isLiveCourse(course) && (
                  <LessonCompletePanel
                    key={activeLesson.id}
                    lessonId={activeLesson.id}
                    completed={!!activeFlatEntry?.lesson.is_completed}
                    watched={watchedLessonId === activeLesson.id}
                    courseCompleted={!!course.is_completed}
                    onCompleted={refreshCourseProgress}
                    onWatchAgain={(seconds) => {
                      setPlayFrom({ seconds });
                      playerBoxRef.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
                    }}
                  />
                )}

                {/* Previous / Next lesson navigation */}
                {(prevEntry || nextEntry) && (
                  <div className="flex items-center justify-between gap-4 mt-10 pt-6 border-t border-white/10">
                    <button
                      disabled={!prevEntry}
                      onClick={() => prevEntry && setActiveLesson(prevEntry.lesson)}
                      className="flex items-center gap-1.5 text-sm font-medium text-zinc-400 hover:text-white disabled:opacity-30 disabled:hover:text-zinc-400 disabled:cursor-not-allowed transition-colors"
                    >
                      <ChevronLeft className="w-4 h-4" /> Previous
                    </button>

                    {nextEntry ? (
                      <button
                        onClick={() => setActiveLesson(nextEntry.lesson)}
                        className="flex items-center gap-2 pl-5 pr-4 py-2.5 bg-[#facc15] text-black font-semibold text-sm rounded-full hover:bg-yellow-400 transition-colors shadow-[0_8px_24px_-8px_rgba(250,204,21,0.5)]"
                      >
                        <span className="max-w-[14rem] truncate">Next: {nextEntry.lesson.title}</span>
                        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="shrink-0"><line x1="5" y1="12" x2="19" y2="12" /><polyline points="12 5 19 12 12 19" /></svg>
                      </button>
                    ) : (
                      <span className="text-sm font-medium text-zinc-600">🎉 Last lesson in this course</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="w-full aspect-video bg-black flex flex-col items-center justify-center gap-2 text-zinc-500 md:rounded-2xl p-6">
              <Play className="w-12 h-12 opacity-30 mb-2" />
              <p className="text-sm font-medium">No video available for this lesson.</p>
            </div>
          )
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center text-zinc-600 bg-[#050505] p-6 text-center">
            <Play className="w-16 h-16 mb-6 opacity-20" />
            {flatLessons.length > 0 ? (
              <p className="text-lg font-medium">Select a lesson to start learning.</p>
            ) : (
              <>
                <p className="text-lg font-medium">This course has no lessons.</p>
                <Link href={`/my-courses/${id}`} className="mt-3 text-sm font-semibold text-[#facc15] hover:underline">
                  See its classes and recordings
                </Link>
              </>
            )}
          </div>
        )}
      </div>

    </div>
  );
}
