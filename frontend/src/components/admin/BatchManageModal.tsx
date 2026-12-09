"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { Check, Loader2, Plus, Search, Undo2, UserMinus, X } from "lucide-react";
import { matchesAllWords, searchWords } from "@/lib/textSearch";
import { fetchAllPages } from "@/lib/batchGroups";
import { substituteOptions, substitutePayload, teacherName } from "@/lib/batchSubstitutes";

/**
 * Create / manage a live batch: its students, its teachers and mentor, and its
 * settings, on three tabs. All form state lives here, so ticking a student or
 * typing a search only redraws this box (not the whole Live Classes page), and
 * the box opens at once while its lists load side by side.
 */

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;
export type BatchTab = "students" | "staff" | "settings";

export interface ManagedBatch {
  id: number;
  course?: number | null;
  course_title?: string | null;
  batch_type?: string | null;
  max_participants?: number | null;
  instructor?: number | null;
  instructor_name?: string | null;
  mentor?: number | null;
  mentor_name?: string | null;
  substitute_teachers?: number[] | null;
}

export interface Person {
  id: number;
  username?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
  phone_number?: string | null;
  is_teacher?: boolean;
  is_mentor?: boolean;
  is_staff?: boolean;
  is_superuser?: boolean;
}

interface CourseOption {
  id: number;
  title: string;
  course_type?: string;
}

interface Deps {
  courses: CourseOption[];
  staff: Person[];
  roster: Person[];
}

interface BatchStudentRow {
  student: number;
  student_name?: string | null;
  student_username?: string | null;
  student_phone?: string | null;
  student_email?: string | null;
}

// Courses and teachers rarely change while the page is open: reuse them for a
// few minutes so the box doesn't wait for them again on every open.
const CACHE_MS = 5 * 60_000;
let depsCache: { at: number; isFullAdmin: boolean; deps: Deps } | null = null;
export function clearBatchManageCache() {
  depsCache = null;
}

const MIN_SEARCH = 2;

export function personName(p: Person): string {
  const full = `${p.first_name || ""} ${p.last_name || ""}`.trim();
  return full || p.username || `Student #${p.id}`;
}

function personDetail(p: Person): string {
  return [p.phone_number, p.email || (p.username ? `@${p.username}` : "")].filter(Boolean).join(" · ");
}

function matchesQuery(p: Person, q: string): boolean {
  return matchesAllWords(searchWords(q), [personName(p), p.username, p.phone_number, p.email]);
}

async function loadDeps(fetcher: Fetcher, isFullAdmin: boolean, currentUser: Person | null): Promise<Deps> {
  const get = <T,>(path: string) => fetchAllPages<T>((p) => fetcher(p), path);
  if (isFullAdmin) {
    const [courses, teachers, mentors] = await Promise.all([
      get<CourseOption>("/api/courses/"),
      get<Person>("/api/users/admin-users/?role=teachers&page_size=100"),
      get<Person>("/api/users/admin-users/?role=mentors&page_size=100"),
    ]);
    const staff = new Map<number, Person>();
    for (const u of [...teachers, ...mentors]) if (u && typeof u.id === "number") staff.set(u.id, { ...staff.get(u.id), ...u });
    return { courses, staff: Array.from(staff.values()), roster: [] };
  }
  const [courses, roster] = await Promise.all([get<CourseOption>("/api/courses/"), get<Person>("/api/users/me/students/")]);
  return { courses, staff: currentUser ? [currentUser] : [], roster };
}

const labelCls = "block text-[11px] font-semibold text-zinc-400 mb-1.5 uppercase tracking-wide";
const inputCls =
  "w-full px-3 py-2 bg-zinc-950 border border-white/10 rounded-xl text-white text-sm focus:outline-none focus:border-[#facc15]";

export default function BatchManageModal({
  batch,
  initialTab,
  fetcher,
  isFullAdmin,
  currentUser,
  onClose,
  onSaved,
  onChanged,
}: {
  /** null: create a new batch. */
  batch: ManagedBatch | null;
  initialTab?: BatchTab;
  fetcher: Fetcher;
  isFullAdmin: boolean;
  currentUser: Person | null;
  onClose: () => void;
  /** Everything saved: the page shows `message`, reloads its batches and closes the box. */
  onSaved: (message: string) => void;
  /** Saved in part (the box stays open with the problem shown): the page reloads its batches. */
  onChanged?: () => void;
}) {
  const titleId = useId();
  const [batchId, setBatchId] = useState<number | null>(batch?.id ?? null);
  const isEdit = batchId != null;
  const [tab, setTab] = useState<BatchTab>(initialTab ?? (batch ? "students" : "settings"));

  const startForm = useMemo(
    () => ({
      courseId: batch?.course ? String(batch.course) : "",
      batchType: (batch?.batch_type === "ONE_TO_ONE" ? "ONE_TO_ONE" : "GROUP") as "GROUP" | "ONE_TO_ONE",
      maxParticipants: batch ? (batch.max_participants ? String(batch.max_participants) : "") : "20",
      instructorId: batch?.instructor ? String(batch.instructor) : currentUser?.id ? String(currentUser.id) : "",
      mentorId: batch?.mentor ? String(batch.mentor) : currentUser?.is_mentor && currentUser?.id ? String(currentUser.id) : "",
      substituteIds: (batch?.substitute_teachers || []).map(Number).filter((n) => Number.isFinite(n)),
    }),
    [batch, currentUser],
  );
  const [savedForm, setSavedForm] = useState(startForm);
  const [form, setForm] = useState(startForm);

  // ---- Lists the tabs need, loaded side by side (cached for a few minutes) ----
  const [deps, setDeps] = useState<Deps | null>(() =>
    depsCache && depsCache.isFullAdmin === isFullAdmin && Date.now() - depsCache.at < CACHE_MS ? depsCache.deps : null,
  );
  const [depsError, setDepsError] = useState(false);
  const [depsRetry, setDepsRetry] = useState(0);
  // Cached lists show at once; a fresh copy is still loaded in the background.
  useEffect(() => {
    let cancelled = false;
    loadDeps(fetcher, isFullAdmin, currentUser)
      .then((d) => {
        depsCache = { at: Date.now(), isFullAdmin, deps: d };
        if (!cancelled) {
          setDeps(d);
          setDepsError(false);
        }
      })
      .catch(() => {
        if (!cancelled) setDepsError(true);
      });
    return () => {
      cancelled = true;
    };
    // Loaded once per open (or on Retry); the fetcher is re-created by the page on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isFullAdmin, depsRetry]);

  // ---- The batch's current students ----
  const [initialIds, setInitialIds] = useState<number[] | null>(batch ? null : []);
  const [selected, setSelected] = useState<number[]>([]);
  const [people, setPeople] = useState<Record<number, Person>>({});
  const [studentsError, setStudentsError] = useState(false);
  const [studentsRetry, setStudentsRetry] = useState(0);
  const remember = (list: Person[]) =>
    setPeople((prev) => {
      const next = { ...prev };
      for (const p of list) if (p && typeof p.id === "number") next[p.id] = { ...next[p.id], ...p };
      return next;
    });

  const fetchBatchStudents = async (id: number): Promise<Person[]> => {
    const rows = await fetchAllPages<BatchStudentRow>((p) => fetcher(p), `/api/courses/live-batches/${id}/students/?page_size=100`);
    return rows
      .filter((r) => Number.isFinite(Number(r?.student)))
      .map((r) => ({
        id: Number(r.student),
        first_name: (r.student_name || "").trim(),
        username: r.student_username || "",
        phone_number: r.student_phone || "",
        email: r.student_email || "",
      }));
  };
  const showBatchStudents = (list: Person[]) => {
    remember(list);
    const ids = list.map((p) => p.id);
    setInitialIds(ids);
    setSelected(ids);
  };

  useEffect(() => {
    if (!batch) return;
    let cancelled = false;
    fetchBatchStudents(batch.id)
      .then((list) => {
        if (cancelled) return;
        showBatchStudents(list);
        setStudentsError(false);
      })
      .catch(() => {
        if (!cancelled) setStudentsError(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batch?.id, studentsRetry]);

  // ---- Finding students to add ----
  const [query, setQuery] = useState("");
  const q = query.trim();
  const [found, setFound] = useState<{ q: string; rows: Person[]; failed: boolean } | null>(null);
  useEffect(() => {
    if (!isFullAdmin || q.length < MIN_SEARCH) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetcher(`/api/users/admin-users/?role=students&search=${encodeURIComponent(q)}&page_size=50`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const rows: Person[] = Array.isArray(data) ? data : data.results || [];
        if (!cancelled) {
          remember(rows);
          setFound({ q, rows, failed: false });
        }
      } catch {
        if (!cancelled) setFound({ q, rows: [], failed: true });
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, isFullAdmin]);

  const searchResults: Person[] | null = isFullAdmin
    ? q.length >= MIN_SEARCH && found?.q === q
      ? found.rows
      : null
    : (deps?.roster || []).filter((p) => matchesQuery(p, q.toLowerCase()));
  const searching = isFullAdmin && q.length >= MIN_SEARCH && found?.q !== q;
  const searchFailed = isFullAdmin && found?.q === q && found.failed;

  // ---- Changes ----
  const initial = initialIds || [];
  const selectedSet = new Set(selected);
  const initialSet = new Set(initial);
  const toAdd = selected.filter((id) => !initialSet.has(id));
  const toRemove = initial.filter((id) => !selectedSet.has(id));
  const settingsChanged = JSON.stringify(form) !== JSON.stringify(savedForm);
  const hasChanges = !isEdit || settingsChanged || toAdd.length > 0 || toRemove.length > 0;

  const add = (ids: number[]) => setSelected((prev) => Array.from(new Set([...prev, ...ids])));
  const remove = (id: number) => setSelected((prev) => prev.filter((x) => x !== id));

  const staff = deps?.staff || [];
  const instructors = staff.filter((u) => u.is_teacher || u.is_mentor);
  const mentors = staff.filter((u) => u.is_mentor || u.is_superuser || u.is_staff);
  const substitutes = substitutePayload(form.substituteIds, form.instructorId);
  const [subQuery, setSubQuery] = useState("");

  // ---- Save ----
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const close = () => {
    if (!saving) onClose();
  };

  const save = async () => {
    if (saving) return;
    setError("");
    if (!form.courseId) {
      setTab("settings");
      setError("Choose the batch's course.");
      return;
    }
    if (isFullAdmin && !form.instructorId) {
      setTab("staff");
      setError("Choose the batch's teacher.");
      return;
    }
    setSaving(true);
    try {
      let id = batchId;
      if (!isEdit || settingsChanged) {
        const payload: Record<string, unknown> = { course: form.courseId, batch_type: form.batchType };
        if (form.batchType === "GROUP" && form.maxParticipants) payload.max_participants = Number(form.maxParticipants);
        else if (form.batchType === "ONE_TO_ONE") payload.max_participants = null;
        if (isFullAdmin) {
          payload.instructor = form.instructorId;
          payload.substitute_teachers = substitutePayload(form.substituteIds, form.instructorId);
        }
        if (form.mentorId) payload.mentor = form.mentorId;
        else if (isEdit) payload.mentor = null;
        const res = await fetcher(isEdit ? `/api/courses/live-batches/${batchId}/` : "/api/courses/live-batches/", {
          method: isEdit ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(readError(data, "Couldn't save the batch."));
          return;
        }
        id = id ?? Number(data.id);
        setBatchId(id);
        setSavedForm(form);
      }

      const failed: string[] = [];
      for (const sId of toAdd) {
        const res = await fetcher(`/api/courses/live-batches/${id}/students/`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ student_id: sId }),
        });
        if (!res.ok) failed.push(`${who(sId)}: ${readError(await res.json().catch(() => ({})), "couldn't be added")}`);
      }
      for (const sId of toRemove) {
        const res = await fetcher(`/api/courses/live-batches/${id}/students/${sId}/`, { method: "DELETE" });
        if (!res.ok) failed.push(`${who(sId)}: ${readError(await res.json().catch(() => ({})), "couldn't be removed")}`);
      }

      if (failed.length === 0) {
        onSaved(isEdit ? "Batch saved." : "Batch created.");
        return;
      }
      // Show what actually happened: reload the batch's students from the server.
      onChanged?.();
      try {
        showBatchStudents(await fetchBatchStudents(id as number));
      } catch {
        /* keep the current view */
      }
      setTab("students");
      setError(`Saved, but some student changes failed:\n${failed.join("\n")}`);
    } catch {
      setError("Network error while saving. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const personOf = (id: number): Person => people[id] || deps?.roster.find((r) => r.id === id) || { id };
  const who = (id: number) => personName(personOf(id));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !hasChanges) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasChanges, onClose]);

  // ---- Header facts ----
  // Course box: type part of the name or a number ("273", "g273 bns") to narrow the list.
  const [courseQuery, setCourseQuery] = useState("");
  const courseWords = searchWords(courseQuery);
  const matchingCourses = (deps?.courses || []).filter((c) => matchesAllWords(courseWords, [c.title, String(c.id)]));

  const courseTitle =
    deps?.courses.find((c) => String(c.id) === form.courseId)?.title || (batch?.course_title ?? "");
  const teacher = staff.find((u) => String(u.id) === form.instructorId);
  const teacherLabel = teacher ? teacherName(teacher) : batch?.instructor_name || "";
  const typeLabel = form.batchType === "ONE_TO_ONE" ? "1-on-1" : "Group";

  const tabs: { key: BatchTab; label: string }[] = [
    { key: "students", label: `Students (${selected.length})` },
    { key: "staff", label: isFullAdmin ? "Teachers & mentor" : "Mentor" },
    { key: "settings", label: "Batch settings" },
  ];

  const listed = [...initial, ...toAdd];

  return (
    <div
      className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-4"
      onClick={() => {
        if (!hasChanges) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl bg-zinc-900 border border-white/10 rounded-2xl overflow-hidden h-[min(88vh,760px)] flex flex-col"
      >
        {/* Header */}
        <div className="px-5 pt-4 pb-3 border-b border-white/5 shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 id={titleId} className="font-bold text-white text-lg">
                {isEdit ? `Batch #${batchId}` : "Create batch"}
              </h3>
              {(courseTitle || teacherLabel) && (
                <p className="text-sm text-zinc-400 truncate">
                  {[courseTitle, typeLabel, teacherLabel].filter(Boolean).join(" · ")}
                </p>
              )}
            </div>
            <button type="button" onClick={close} aria-label="Close" className="p-1 text-zinc-500 hover:text-white">
              <X className="w-5 h-5" />
            </button>
          </div>
          <div role="tablist" className="mt-3 flex gap-1 p-1 bg-zinc-950 border border-white/10 rounded-xl w-full sm:w-fit overflow-x-auto">
            {tabs.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                className={`px-2.5 sm:px-3.5 py-1.5 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap transition-colors ${
                  tab === t.key ? "bg-[#facc15] text-black" : "text-zinc-400 hover:text-white"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {error && (
            <div role="alert" className="px-3 py-2 bg-red-500/10 border border-red-500/20 rounded-xl text-red-300 text-sm whitespace-pre-line">
              {error}
            </div>
          )}
          {depsError && (
            <div className="px-3 py-2 bg-amber-500/10 border border-amber-500/20 rounded-xl text-amber-300 text-sm flex items-center justify-between gap-3">
              Couldn&apos;t load courses and teachers.
              <button type="button" onClick={() => setDepsRetry((n) => n + 1)} className="font-bold underline">
                Retry
              </button>
            </div>
          )}

          {tab === "students" && (
            <>
              <section aria-label="Students in this batch">
                <h4 className={labelCls}>In this batch ({selected.length})</h4>
                {initialIds === null ? (
                  studentsError ? (
                    <p className="text-sm text-amber-300">
                      Couldn&apos;t load this batch&apos;s students.{" "}
                      <button type="button" onClick={() => setStudentsRetry((n) => n + 1)} className="font-bold underline">
                        Retry
                      </button>
                    </p>
                  ) : (
                    <p className="text-sm text-zinc-400 flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" /> Loading students…
                    </p>
                  )
                ) : listed.length === 0 ? (
                  <p className="text-sm text-zinc-500 px-3 py-4 bg-zinc-950 border border-dashed border-white/10 rounded-xl text-center">
                    No students in this batch yet. Find them below to add them.
                  </p>
                ) : (
                  <ul className="divide-y divide-white/5 bg-zinc-950 border border-white/10 rounded-xl">
                    {listed.map((id) => {
                      const p = personOf(id);
                      const isNew = !initialSet.has(id);
                      const removing = !selectedSet.has(id);
                      return (
                        <li key={id} data-testid={`batch-student-${id}`} className={`flex items-center gap-3 px-3 py-2.5 ${isNew ? "bg-emerald-500/[0.06]" : ""}`}>
                          <div className="min-w-0 flex-1">
                            <p className={`text-sm font-medium truncate ${removing ? "text-zinc-500 line-through" : "text-white"}`}>
                              {personName(p)}
                              {isNew && <span className="ml-2 text-[10px] font-bold uppercase text-emerald-300 no-underline">New</span>}
                            </p>
                            {personDetail(p) && <p className="text-xs text-zinc-500 truncate">{personDetail(p)}</p>}
                          </div>
                          {removing ? (
                            <>
                              <span className="text-[11px] font-semibold text-red-300">Will be removed</span>
                              <button
                                type="button"
                                onClick={() => add([id])}
                                aria-label={`Keep ${personName(p)}`}
                                className="px-2.5 py-1.5 rounded-lg border border-white/10 text-zinc-300 hover:text-white text-xs font-semibold flex items-center gap-1"
                              >
                                <Undo2 className="w-3.5 h-3.5" /> Undo
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => remove(id)}
                              aria-label={`Remove ${personName(p)}`}
                              className="px-2.5 py-1.5 rounded-lg border border-white/10 text-zinc-300 hover:text-red-300 hover:border-red-500/30 text-xs font-semibold flex items-center gap-1"
                            >
                              <UserMinus className="w-3.5 h-3.5" /> Remove
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {form.batchType === "ONE_TO_ONE" && selected.length > 1 && (
                  <p className="mt-2 text-xs text-amber-300">This is a 1-on-1 batch: it normally has one student.</p>
                )}
              </section>

              <section aria-label="Add students">
                <h4 className={labelCls}>Add students</h4>
                <div className="relative">
                  <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                  <input
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search students by name, phone or email"
                    aria-label="Search students"
                    className={`${inputCls} pl-9`}
                  />
                </div>
                <div className="mt-2">
                  {isFullAdmin && q.length < MIN_SEARCH ? (
                    <p className="text-xs text-zinc-500 px-1">Type at least {MIN_SEARCH} letters or digits to find a student.</p>
                  ) : searching ? (
                    <p className="text-sm text-zinc-400 flex items-center gap-2 px-1">
                      <Loader2 className="w-4 h-4 animate-spin" /> Searching…
                    </p>
                  ) : searchFailed ? (
                    <p className="text-sm text-amber-300 px-1">Search failed. Change the search to try again.</p>
                  ) : !searchResults || searchResults.length === 0 ? (
                    <p className="text-sm text-zinc-500 px-1">No students found.</p>
                  ) : (
                    <>
                      {searchResults.filter((p) => !selectedSet.has(p.id)).length > 1 && (
                        <div className="flex justify-end mb-1.5">
                          <button
                            type="button"
                            onClick={() => add(searchResults.map((p) => p.id))}
                            className="text-xs font-semibold text-[#facc15] hover:underline"
                          >
                            Add all {searchResults.filter((p) => !selectedSet.has(p.id)).length}
                          </button>
                        </div>
                      )}
                      <ul aria-label="Search results" className="divide-y divide-white/5 bg-zinc-950 border border-white/10 rounded-xl">
                        {searchResults.map((p) => {
                          const inBatch = selectedSet.has(p.id);
                          return (
                            <li key={p.id} className="flex items-center gap-3 px-3 py-2.5">
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium text-white truncate">{personName(p)}</p>
                                {personDetail(p) && <p className="text-xs text-zinc-500 truncate">{personDetail(p)}</p>}
                              </div>
                              {inBatch ? (
                                <span className="text-xs font-semibold text-emerald-300 flex items-center gap-1">
                                  <Check className="w-3.5 h-3.5" /> In batch
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => add([p.id])}
                                  aria-label={`Add ${personName(p)}`}
                                  className="px-2.5 py-1.5 rounded-lg bg-[#facc15] text-black text-xs font-bold hover:bg-yellow-400 flex items-center gap-1"
                                >
                                  <Plus className="w-3.5 h-3.5" /> Add
                                </button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )}
                </div>
              </section>
            </>
          )}

          {tab === "staff" && (
            <>
              {isFullAdmin && (
                <div>
                  <label className={labelCls} htmlFor={`${titleId}-teacher`}>
                    Teacher *
                  </label>
                  <select
                    id={`${titleId}-teacher`}
                    value={form.instructorId}
                    onChange={(e) => setForm((f) => ({ ...f, instructorId: e.target.value }))}
                    className={inputCls}
                  >
                    <option value="" disabled>
                      {deps ? "Choose a teacher" : "Loading teachers…"}
                    </option>
                    {form.instructorId && !teacher && <option value={form.instructorId}>{batch?.instructor_name || `Teacher #${form.instructorId}`}</option>}
                    {instructors.map((u) => (
                      <option key={u.id} value={u.id}>
                        {teacherName(u)} {u.is_mentor && !u.is_teacher ? "(Mentor)" : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {isFullAdmin && (
                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className={`${labelCls} mb-0`}>Substitute teachers ({substitutes.length})</span>
                    {substitutes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setForm((f) => ({ ...f, substituteIds: [] }))}
                        className="text-xs text-zinc-400 hover:text-white font-semibold"
                      >
                        Clear all
                      </button>
                    )}
                  </div>
                  {substitutes.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 mb-2">
                      {substitutes.map((id) => {
                        const t = instructors.find((u) => u.id === id);
                        return (
                          <span key={id} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-lg bg-[#facc15]/10 border border-[#facc15]/30 text-xs text-white">
                            {t ? teacherName(t) : `Teacher #${id}`}
                            <button
                              type="button"
                              aria-label={`Remove substitute ${t ? teacherName(t) : id}`}
                              onClick={() => setForm((f) => ({ ...f, substituteIds: f.substituteIds.filter((x) => x !== id) }))}
                              className="p-0.5 rounded hover:bg-white/10 text-zinc-400 hover:text-white"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}
                  <div className="relative mb-2">
                    <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                    <input
                      type="search"
                      value={subQuery}
                      onChange={(e) => setSubQuery(e.target.value)}
                      placeholder="Search teachers"
                      aria-label="Search teachers"
                      className={`${inputCls} pl-9`}
                    />
                  </div>
                  <div className="max-h-56 overflow-y-auto bg-zinc-950 border border-white/10 rounded-xl divide-y divide-white/5">
                    {!deps ? (
                      <p className="text-sm text-zinc-400 p-3 flex items-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" /> Loading teachers…
                      </p>
                    ) : (
                      (() => {
                        const options = substituteOptions(instructors, form.instructorId, subQuery, form.substituteIds);
                        if (options.length === 0) return <p className="text-sm text-zinc-500 p-3">No matching teachers.</p>;
                        return options.map((u) => {
                          const on = form.substituteIds.includes(u.id);
                          return (
                            <label key={u.id} className={`flex items-center gap-3 px-3 py-2 text-sm cursor-pointer ${on ? "bg-[#facc15]/10" : "hover:bg-white/5"}`}>
                              <input
                                type="checkbox"
                                checked={on}
                                onChange={() =>
                                  setForm((f) => ({
                                    ...f,
                                    substituteIds: on ? f.substituteIds.filter((x) => x !== u.id) : [...f.substituteIds, u.id],
                                  }))
                                }
                                className="rounded border-zinc-700"
                              />
                              <span className="font-medium text-white">{teacherName(u)}</span>
                              {u.username && <span className="text-xs text-zinc-500 truncate">@{u.username}</span>}
                            </label>
                          );
                        });
                      })()
                    )}
                  </div>
                  <p className="text-xs text-zinc-500 mt-1.5">
                    Substitutes can see this batch and its students, schedule and start its classes, mark attendance and write class reports.
                  </p>
                </div>
              )}

              <div>
                <label className={labelCls} htmlFor={`${titleId}-mentor`}>
                  Mentor
                </label>
                <select
                  id={`${titleId}-mentor`}
                  value={form.mentorId}
                  onChange={(e) => setForm((f) => ({ ...f, mentorId: e.target.value }))}
                  className={inputCls}
                >
                  <option value="">No mentor</option>
                  {form.mentorId && !mentors.some((u) => String(u.id) === form.mentorId) && (
                    <option value={form.mentorId}>{batch?.mentor_name || `Mentor #${form.mentorId}`}</option>
                  )}
                  {mentors.map((u) => (
                    <option key={u.id} value={u.id}>
                      {teacherName(u)}
                    </option>
                  ))}
                </select>
                <p className="text-xs text-zinc-500 mt-1.5">The mentor reviews the teacher&apos;s report after each class and decides when students see it.</p>
              </div>
            </>
          )}

          {tab === "settings" && (
            <>
              <div>
                <label className={labelCls} htmlFor={`${titleId}-course`}>
                  Course *
                </label>
                <div className="relative mb-2">
                  <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-2.5" />
                  <input
                    type="search"
                    value={courseQuery}
                    onChange={(e) => {
                      const value = e.target.value;
                      setCourseQuery(value);
                      // Creating a batch: when the search leaves exactly one course, pick it.
                      if (!isEdit) {
                        const words = searchWords(value);
                        const hits = (deps?.courses || []).filter((c) => matchesAllWords(words, [c.title, String(c.id)]));
                        if (words.length && hits.length === 1) setForm((f) => ({ ...f, courseId: String(hits[0].id) }));
                      }
                    }}
                    placeholder="Search course by name or number (e.g. 273)"
                    aria-label="Search courses"
                    className={`${inputCls} pl-9`}
                  />
                </div>
                {courseWords.length > 0 && (
                  <p className="text-xs text-zinc-400 mb-1.5" aria-live="polite">
                    {matchingCourses.length === 0
                      ? "No course matches this search."
                      : `${matchingCourses.length} ${matchingCourses.length === 1 ? "course matches" : "courses match"}. Pick one below.`}
                  </p>
                )}
                <select
                  id={`${titleId}-course`}
                  value={form.courseId}
                  onChange={(e) => setForm((f) => ({ ...f, courseId: e.target.value }))}
                  className={inputCls}
                >
                  <option value="" disabled>
                    {deps ? (courseWords.length ? "Choose from the matching courses" : "Choose a course") : "Loading courses…"}
                  </option>
                  {form.courseId && !matchingCourses.some((c) => String(c.id) === form.courseId) && (
                    <option value={form.courseId}>
                      {deps?.courses.find((c) => String(c.id) === form.courseId)?.title || batch?.course_title || `Course #${form.courseId}`}
                    </option>
                  )}
                  {matchingCourses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title}
                      {c.course_type === "LIVE" ? " (Live)" : ""}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls} htmlFor={`${titleId}-type`}>
                    Batch type
                  </label>
                  <select
                    id={`${titleId}-type`}
                    value={form.batchType}
                    onChange={(e) => setForm((f) => ({ ...f, batchType: e.target.value === "ONE_TO_ONE" ? "ONE_TO_ONE" : "GROUP" }))}
                    className={inputCls}
                  >
                    <option value="GROUP">Group</option>
                    <option value="ONE_TO_ONE">1-on-1</option>
                  </select>
                </div>
                {form.batchType === "GROUP" && (
                  <div>
                    <label className={labelCls} htmlFor={`${titleId}-max`}>
                      Max students
                    </label>
                    <input
                      id={`${titleId}-max`}
                      type="number"
                      min={1}
                      value={form.maxParticipants}
                      onChange={(e) => setForm((f) => ({ ...f, maxParticipants: e.target.value }))}
                      placeholder="e.g. 20"
                      className={inputCls}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-white/5 shrink-0 flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="text-sm text-zinc-400 basis-full sm:basis-auto sm:flex-1 min-w-0 truncate" aria-live="polite">
            {!isEdit
              ? "New batch"
              : !hasChanges
              ? "No changes yet"
              : [
                  toAdd.length ? `${toAdd.length} to add` : "",
                  toRemove.length ? `${toRemove.length} to remove` : "",
                  settingsChanged ? "settings changed" : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
          </p>
          <button type="button" onClick={close} className="ml-auto px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 text-sm font-semibold">
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving || !hasChanges || (isEdit && initialIds === null)}
            className="px-5 py-2 rounded-xl bg-[#facc15] text-black text-sm font-bold hover:bg-yellow-400 disabled:opacity-40 flex items-center gap-2"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {saving ? "Saving…" : isEdit ? "Save changes" : "Create batch"}
          </button>
        </div>
      </div>
    </div>
  );
}

function readError(data: unknown, fallback: string): string {
  if (!data) return fallback;
  if (typeof data === "string") return data;
  if (typeof data === "object") {
    const d = data as Record<string, unknown>;
    if (typeof d.detail === "string") return d.detail;
    if (typeof d.error === "string") return d.error;
    const first = Object.entries(d)[0];
    if (first) {
      const [field, value] = first;
      const msg = Array.isArray(value) ? value.join(" ") : String(value);
      return field === "non_field_errors" ? msg : `${field}: ${msg}`;
    }
  }
  return fallback;
}
