"use client";

/**
 * The student's course page (/my-courses/<id>), opened from My Learning: what the
 * course is, who teaches it, the next classes and the recordings. Lessons (for
 * courses that have them) open in the lesson player at /courses/<id>/learn.
 *
 * Course progress and "Course Completed" are deliberately not shown here: a live
 * course has no lessons, so the server reports it as 100% complete, which means nothing.
 */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Award, BookOpen, CalendarClock, ChevronLeft, FileText, Film, MessageSquare, Play, User, Users, Video } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import PausedCoursesNotice from "@/components/PausedCoursesNotice";
import RecordingPlayer from "@/components/my-course/RecordingPlayer";
import { MaterialList } from "@/components/materials/ModuleMaterials";
import { materialsOf } from "@/lib/materials";
import {
  batchesForCourse,
  batchTitle,
  comingClasses,
  formatWhen,
  fromClass,
  fromEarlier,
  isLiveCourse,
  lessonCount,
  mentorOf,
  sortNewestFirst,
  substitutesOf,
  teacherOf,
  type Batch,
  type ClassRow,
  type EarlierRow,
  type RecordingItem,
} from "@/lib/myCourse";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const FALLBACK_THUMBNAIL = "https://images.unsplash.com/photo-1514320291840-2e0a9bf2a9ae?q=80&w=1470&auto=format&fit=crop";
const CLASSES_SHOWN = 3;
const RECORDINGS_SHOWN = 8;

class HttpError extends Error {
  constructor(public status: number) {
    super(`HTTP ${status}`);
  }
}

type Course = {
  id: number;
  title: string;
  course_type?: string | null;
  description?: string | null;
  thumbnail?: string | null;
  modules?: { id: number; title: string; lessons?: unknown[] | null; assessments?: unknown[] | null; materials?: unknown[] | null }[] | null;
};

/** One page of a paged list. */
type Paged = { results?: unknown[]; next?: string | null; access?: { mapping_pending?: boolean } };

async function getJson<T = unknown>(path: string): Promise<T> {
  const res = await fetch(`${API}${path}`, { credentials: "include" });
  if (!res.ok) throw new HttpError(res.status);
  return res.json();
}

/** Every page of a paged list (100 rows a page, at most maxPages pages), plus each page's reply. */
async function getPages(path: string, maxPages: number): Promise<{ rows: unknown[]; replies: Paged[] }> {
  const rows: unknown[] = [];
  const replies: Paged[] = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const data = await getJson<Paged | unknown[]>(`${path}${path.includes("?") ? "&" : "?"}page_size=100&page=${page}`);
    if (Array.isArray(data)) {
      rows.push(...data);
      break;
    }
    replies.push(data);
    rows.push(...(data?.results || []));
    if (!data?.next) break;
  }
  return { rows, replies };
}

type Section<T> = { status: "loading" } | { status: "error" } | { status: "ready"; data: T };
type Recordings = { items: RecordingItem[]; partial: boolean; mappingPending: boolean };
type CourseState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "error" }
  | { status: "ready"; course: Course; hasAccess: boolean };

async function loadClasses(courseId: number): Promise<ClassRow[]> {
  const [today, upcoming] = await Promise.allSettled([
    getPages(`/api/courses/live-classes/today/?course=${courseId}`, 2),
    getPages(`/api/courses/live-classes/upcoming/?course=${courseId}`, 2),
  ]);
  if (today.status === "rejected" && upcoming.status === "rejected") throw upcoming.reason;
  return comingClasses(
    (today.status === "fulfilled" ? today.value.rows : []) as ClassRow[],
    (upcoming.status === "fulfilled" ? upcoming.value.rows : []) as ClassRow[],
  );
}

async function loadRecordings(courseId: number): Promise<Recordings> {
  const [classes, earlier] = await Promise.allSettled([
    getPages(`/api/courses/live-classes/history/?course=${courseId}`, 10),
    getPages(`/api/courses/historical-recordings/?course=${courseId}&has_video=1`, 10),
  ]);
  if (classes.status === "rejected" && earlier.status === "rejected") throw classes.reason;
  const items: RecordingItem[] = [];
  if (classes.status === "fulfilled") {
    for (const row of classes.value.rows as ClassRow[]) {
      const item = fromClass(row);
      if (item) items.push(item);
    }
  }
  if (earlier.status === "fulfilled") {
    for (const row of earlier.value.rows as EarlierRow[]) {
      const item = fromEarlier(row);
      if (item) items.push(item);
    }
  }
  return {
    items: sortNewestFirst(items),
    partial: classes.status === "rejected" || earlier.status === "rejected",
    mappingPending: earlier.status === "fulfilled" && earlier.value.replies.some((r) => r?.access?.mapping_pending),
  };
}

// ---- small building blocks

function Card({ title, icon, count, children }: { title: string; icon: React.ReactNode; count?: number; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="bg-[#0a0a0a] border border-white/10 rounded-3xl p-6">
      <h2 className="text-lg font-bold text-white flex items-center gap-2 mb-4">
        <span className="text-[#facc15]">{icon}</span>
        {title}
        {typeof count === "number" && count > 0 && (
          <span className="text-xs px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-white/5 font-medium">{count}</span>
        )}
      </h2>
      {children}
    </section>
  );
}

function Note({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "error" | "info" }) {
  const cls =
    tone === "error"
      ? "text-red-300 bg-red-500/10 border-red-500/20"
      : tone === "info"
        ? "text-amber-200 bg-amber-500/10 border-amber-500/20"
        : "text-zinc-400 bg-white/[0.02] border-white/5";
  return <p className={`text-sm rounded-2xl border px-4 py-3 ${cls}`}>{children}</p>;
}

function Loading() {
  return <div className="h-16 rounded-2xl bg-zinc-900 animate-pulse" aria-label="Loading" />;
}

function Person({ icon, label, name, empty }: { icon: React.ReactNode; label: string; name: string; empty: string }) {
  return (
    <div className="flex items-center gap-3">
      <span className="w-9 h-9 rounded-xl bg-[#facc15]/10 border border-[#facc15]/20 text-[#facc15] flex items-center justify-center shrink-0">{icon}</span>
      <div className="min-w-0">
        <p className="text-[11px] uppercase tracking-wider text-zinc-500 font-semibold">{label}</p>
        <p className={`text-sm font-semibold truncate ${name ? "text-white" : "text-zinc-500"}`}>{name || empty}</p>
      </div>
    </div>
  );
}

// ---- the sections

function TeacherCard({ batches, live }: { batches: Section<Batch[]>; live: boolean }) {
  return (
    <Card title="Your teacher and mentor" icon={<User className="w-5 h-5" />}>
      {batches.status === "loading" ? (
        <Loading />
      ) : batches.status === "error" ? (
        <Note tone="error">Could not load your teacher and mentor. Please refresh the page.</Note>
      ) : batches.data.length === 0 ? (
        <Note>
          {live
            ? "You have not been added to a class batch yet. Your teacher and mentor will show here once you are."
            : "No teacher is assigned to you for this course."}
        </Note>
      ) : (
        <div className="space-y-5">
          {batches.data.map((b) => {
            const subs = substitutesOf(b);
            return (
              <div key={b.id} className="space-y-3" data-testid={`batch-${b.id}`}>
                {batches.data.length > 1 && <p className="text-xs font-bold text-zinc-400">{batchTitle(b)}</p>}
                <Person icon={<User className="w-4 h-4" />} label="Teacher" name={teacherOf(b)} empty="To be assigned" />
                <Person icon={<Award className="w-4 h-4" />} label="Mentor" name={mentorOf(b)} empty="Not assigned" />
                {subs.length > 0 && <Person icon={<Users className="w-4 h-4" />} label="Substitute teachers" name={subs.join(", ")} empty="" />}
              </div>
            );
          })}
          <Link
            href="/chat"
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-semibold text-xs transition-colors"
          >
            <MessageSquare className="w-3.5 h-3.5 text-[#facc15]" /> Message your teacher or mentor
          </Link>
        </div>
      )}
    </Card>
  );
}

function ClassesCard({ classes }: { classes: Section<ClassRow[]> }) {
  const list = classes.status === "ready" ? classes.data : [];
  const liveNow = list.some((c) => c.status === "LIVE");
  return (
    <Card title="Upcoming classes" icon={<CalendarClock className="w-5 h-5" />} count={list.length}>
      {classes.status === "loading" ? (
        <Loading />
      ) : classes.status === "error" ? (
        <Note tone="error">Could not load your classes. Please refresh the page.</Note>
      ) : list.length === 0 ? (
        <Note>No classes are scheduled yet. New classes will show here.</Note>
      ) : (
        <ul className="space-y-3">
          {list.slice(0, CLASSES_SHOWN).map((c) => (
            <li key={c.id} className="flex items-start justify-between gap-3 p-4 rounded-2xl bg-white/[0.02] border border-white/5">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white truncate">{c.title || "Live class"}</p>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {[formatWhen(c.scheduled_start), c.duration_minutes ? `${c.duration_minutes} min` : ""].filter(Boolean).join(" · ")}
                </p>
                {c.instructor_name && <p className="text-xs text-zinc-500 mt-0.5">With {c.instructor_name}</p>}
              </div>
              {c.status === "LIVE" && (
                <span className="shrink-0 px-2 py-0.5 text-[10px] font-bold rounded bg-green-500/15 text-green-400 border border-green-500/30">LIVE NOW</span>
              )}
            </li>
          ))}
          {list.length > CLASSES_SHOWN && (
            <li className="text-xs text-zinc-500 px-1">
              and {list.length - CLASSES_SHOWN} more {list.length - CLASSES_SHOWN === 1 ? "class" : "classes"}
            </li>
          )}
        </ul>
      )}
      <Link
        href="/live-classes"
        className={`mt-4 w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl font-bold text-xs transition-colors ${
          liveNow ? "bg-[#facc15] hover:bg-yellow-400 text-black" : "bg-white/5 hover:bg-white/10 border border-white/10 text-white"
        }`}
      >
        <Video className="w-3.5 h-3.5" /> {liveNow ? "A class is live now: join it in Live Classes" : "Open Live Classes to join a class"}
      </Link>
    </Card>
  );
}

function RecordingsCard({ recordings, onPlay }: { recordings: Section<Recordings>; onPlay: (item: RecordingItem) => void }) {
  const [showAll, setShowAll] = useState(false);
  const data = recordings.status === "ready" ? recordings.data : null;
  const items = data?.items || [];
  const shown = showAll ? items : items.slice(0, RECORDINGS_SHOWN);
  return (
    <Card title="Recordings" icon={<Film className="w-5 h-5" />} count={items.length}>
      {recordings.status === "loading" ? (
        <Loading />
      ) : recordings.status === "error" ? (
        <Note tone="error">Could not load the recordings. Please refresh the page.</Note>
      ) : (
        <div className="space-y-3">
          {data?.partial && <Note tone="info">Some recordings could not be loaded. Please refresh the page to try again.</Note>}
          {items.length === 0 ? (
            // The server says "being linked" for anyone with no earlier-platform recordings,
            // new students included, so this is worded to be true for both.
            <Note>
              No recordings yet. The recording of each class shows here after the class.
              {data?.mappingPending && " Recordings from the earlier platform will show here too, once they are linked to your batch."}
            </Note>
          ) : (
            <ul className="space-y-2">
              {shown.map((item) => (
                <li key={item.key}>
                  <button
                    type="button"
                    onClick={() => onPlay(item)}
                    className="w-full text-left flex items-center gap-3 p-3 rounded-2xl bg-white/[0.02] border border-white/5 hover:border-[#facc15]/40 hover:bg-white/[0.04] transition-colors group"
                  >
                    <span className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0 group-hover:bg-emerald-500 group-hover:text-black transition-colors">
                      <Play className="w-4 h-4 fill-current" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-white truncate">{item.title}</span>
                      <span className="block text-xs text-zinc-400 truncate">
                        {[formatWhen(item.startIso), item.teacher, item.duration].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                    {item.source === "earlier" && (
                      <span className="shrink-0 hidden sm:inline px-2 py-0.5 text-[10px] font-bold rounded bg-zinc-800 text-zinc-400 border border-white/10">
                        Earlier platform
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {items.length > RECORDINGS_SHOWN && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="w-full py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-white font-semibold text-xs transition-colors"
            >
              {showAll ? "Show fewer recordings" : `Show all ${items.length} recordings`}
            </button>
          )}
        </div>
      )}
    </Card>
  );
}

function LessonsCard({ course, courseId }: { course: Course; courseId: number }) {
  const modules = (course.modules || []).filter((m) => (m?.lessons?.length || 0) > 0);
  const total = lessonCount(course);
  return (
    <Card title="Lessons" icon={<BookOpen className="w-5 h-5" />} count={total}>
      <ul className="space-y-2 mb-4">
        {modules.map((m) => (
          <li key={m.id} className="flex items-center justify-between gap-3 text-sm px-4 py-3 rounded-2xl bg-white/[0.02] border border-white/5">
            <span className="text-white font-medium truncate">{m.title}</span>
            <span className="text-xs text-zinc-500 shrink-0">
              {m.lessons?.length} {m.lessons?.length === 1 ? "lesson" : "lessons"}
            </span>
          </li>
        ))}
      </ul>
      <Link
        href={`/courses/${courseId}/learn`}
        className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-[#facc15] hover:bg-yellow-400 text-black font-bold text-xs transition-colors"
      >
        <Play className="w-3.5 h-3.5 fill-current" /> Open lessons
      </Link>
    </Card>
  );
}

/** PDFs, pictures and other files the teachers added, by module. */
function MaterialsCard({ course }: { course: Course }) {
  const modules = (course.modules || []).filter((m) => materialsOf(m).length > 0);
  const total = modules.reduce((n, m) => n + materialsOf(m).length, 0);
  if (!total) return null;
  return (
    <Card title="Study materials" icon={<FileText className="w-5 h-5" />} count={total}>
      <div className="space-y-5">
        {modules.map((m) => (
          <div key={m.id}>
            {modules.length > 1 || (course.modules || []).length > 1 ? (
              <h3 className="text-xs font-bold uppercase tracking-widest text-zinc-500 mb-2">{m.title}</h3>
            ) : null}
            <MaterialList materials={materialsOf(m)} />
          </div>
        ))}
      </div>
    </Card>
  );
}

function Header({ course }: { course: Course }) {
  const [expanded, setExpanded] = useState(false);
  const description = course.description || "";
  const long = description.length > 240 || description.split("\n").length > 4;
  return (
    <div className="flex flex-col sm:flex-row gap-6 items-start">
      {/* eslint-disable-next-line @next/next/no-img-element -- course pictures come from other sites, as on My Learning */}
      <img
        src={course.thumbnail || FALLBACK_THUMBNAIL}
        alt=""
        className="w-full sm:w-56 h-40 sm:h-36 object-cover rounded-2xl border border-white/10 shrink-0"
      />
      <div className="min-w-0">
        <span className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/5 border border-white/10 text-xs font-semibold text-zinc-300 mb-3">
          <span className="w-2 h-2 rounded-full bg-[#facc15]" />
          {isLiveCourse(course) ? "Live course" : "Recorded course"}
        </span>
        <h1 className="text-3xl md:text-4xl font-bold leading-tight">{course.title}</h1>
        {description && (
          <>
            <p className={`text-zinc-400 mt-3 leading-relaxed whitespace-pre-line ${long && !expanded ? "line-clamp-3" : ""}`}>{description}</p>
            {long && (
              <button type="button" onClick={() => setExpanded((v) => !v)} className="mt-1 text-xs font-semibold text-[#facc15] hover:underline">
                {expanded ? "Show less" : "Read more"}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-black text-white font-sans pb-24">
      <div className="pt-28 px-6 max-w-6xl mx-auto">
        <Link href="/dashboard" className="inline-flex items-center gap-2 text-zinc-400 hover:text-white text-sm mb-6 font-medium transition-colors">
          <ChevronLeft className="w-4 h-4" /> My Learning
        </Link>
        {children}
      </div>
    </div>
  );
}

// ---- the page

export default function MyCourseView({ courseId }: { courseId: number }) {
  const { user, loading: authLoading } = useAuth();
  const signedIn = Boolean(user);
  const validId = Number.isInteger(courseId) && courseId > 0;

  const [loaded, setLoaded] = useState<CourseState>({ status: "loading" });
  const state: CourseState = validId ? loaded : { status: "missing" };
  const [batches, setBatches] = useState<Section<Batch[]>>({ status: "loading" });
  const [classes, setClasses] = useState<Section<ClassRow[]>>({ status: "loading" });
  const [recordings, setRecordings] = useState<Section<Recordings>>({ status: "loading" });
  const [playing, setPlaying] = useState<RecordingItem | null>(null);
  const closePlayer = useCallback(() => setPlaying(null), []);

  // Signed out or not onboarded: same rules as My Learning.
  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      window.location.href = "/login";
    } else if (user.is_onboarded === false && !user.is_superuser && !user.is_teacher) {
      window.location.href = "/onboarding";
    }
  }, [user, authLoading]);

  useEffect(() => {
    if (authLoading || !signedIn || !validId) return;
    let cancelled = false;
    (async () => {
      const [course, mine] = await Promise.allSettled([
        getJson<Course>(`/api/courses/${courseId}/`),
        getJson<{ id?: unknown }[]>("/api/courses/my_courses/"),
      ]);
      if (cancelled) return;
      if (course.status === "rejected") {
        setLoaded({ status: course.reason instanceof HttpError && course.reason.status === 404 ? "missing" : "error" });
        return;
      }
      // My Learning's own list decides access. If it can't be read, show the page:
      // every list on it is limited by the server to the student anyway.
      const list = mine.status === "fulfilled" && Array.isArray(mine.value) ? mine.value : null;
      const hasAccess = list ? list.some((c) => Number(c?.id) === courseId) : true;
      setLoaded({ status: "ready", course: course.value, hasAccess });
    })();
    return () => {
      cancelled = true;
    };
  }, [authLoading, signedIn, validId, courseId]);

  const ready = state.status === "ready" && state.hasAccess;

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    const fill = <T,>(set: (s: Section<T>) => void, load: Promise<T>) => {
      load.then(
        (data) => !cancelled && set({ status: "ready", data }),
        () => !cancelled && set({ status: "error" }),
      );
    };
    fill(setBatches, getPages("/api/courses/live-batches/", 3).then((r) => batchesForCourse(r.rows, courseId)));
    fill(setClasses, loadClasses(courseId));
    fill(setRecordings, loadRecordings(courseId));
    return () => {
      cancelled = true;
    };
  }, [ready, courseId]);

  if (authLoading || !signedIn || state.status === "loading") {
    return (
      <Shell>
        <div className="space-y-6">
          <div className="h-36 rounded-3xl bg-zinc-900 animate-pulse" />
          <div className="h-64 rounded-3xl bg-zinc-900 animate-pulse" />
        </div>
      </Shell>
    );
  }

  if (state.status === "missing" || state.status === "error") {
    return (
      <Shell>
        <div className="text-center py-20 bg-[#0a0a0a] border border-white/10 rounded-3xl px-6">
          <h1 className="text-2xl font-bold mb-3">{state.status === "missing" ? "Course not found" : "Could not load this course"}</h1>
          <p className="text-zinc-400 mb-6">
            {state.status === "missing" ? "This course is not in your account, or it has been removed." : "Please check your connection and refresh the page."}
          </p>
          <Link href="/dashboard" className="inline-flex px-6 py-2.5 bg-[#facc15] text-black font-semibold rounded-full hover:bg-yellow-400">
            Back to My Learning
          </Link>
        </div>
      </Shell>
    );
  }

  const { course } = state;

  if (!state.hasAccess) {
    return (
      <Shell>
        <Header course={course} />
        <div className="mt-8 space-y-4">
          <PausedCoursesNotice courseId={courseId} />
          <Note>This course is not in your learning list right now, so its classes and recordings are not shown.</Note>
          <Link href={`/courses/${courseId}`} className="inline-flex text-sm font-semibold text-[#facc15] hover:underline">
            See the course details and how to join
          </Link>
        </div>
      </Shell>
    );
  }

  const live = isLiveCourse(course);
  const lessons = lessonCount(course);
  const showTeachers = live || (batches.status === "ready" && batches.data.length > 0);
  const showClasses = live || (classes.status === "ready" && classes.data.length > 0);
  const showRecordings = live || (recordings.status === "ready" && recordings.data.items.length > 0);
  const materialCount = (course.modules || []).reduce((n, m) => n + materialsOf(m).length, 0);

  return (
    <Shell>
      <Header course={course} />
      <div className="mt-10 grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {showTeachers && (
          <div className="lg:col-span-1 lg:order-2 space-y-6">
            <TeacherCard batches={batches} live={live} />
          </div>
        )}
        <div className={`${showTeachers ? "lg:col-span-2" : "lg:col-span-3"} lg:order-1 space-y-6`}>
          {lessons > 0 && !live && <LessonsCard course={course} courseId={courseId} />}
          {!live && <MaterialsCard course={course} />}
          {showClasses && <ClassesCard classes={classes} />}
          {live && <MaterialsCard course={course} />}
          {showRecordings && <RecordingsCard recordings={recordings} onPlay={setPlaying} />}
          {lessons > 0 && live && <LessonsCard course={course} courseId={courseId} />}
          {!showClasses && !showRecordings && lessons === 0 && materialCount === 0 && <Note>There is nothing in this course yet.</Note>}
        </div>
      </div>
      {playing && <RecordingPlayer item={playing} onClose={closePlayer} />}
    </Shell>
  );
}
