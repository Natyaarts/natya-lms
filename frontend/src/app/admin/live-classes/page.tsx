"use client";

import { useEffect, useMemo, useState, useRef } from "react";
import { 
  Video, 
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Search,
  AlertCircle,
  Plus, 
  X, 
  Repeat, 
  Users as UsersIcon, 
  Calendar as CalendarIcon, 
  List as ListIcon, 
  ExternalLink, 
  Trash2, 
  Play, 
  Film, 
  Upload, 
  RefreshCw, 
  Copy, 
  CheckCircle2, 
  Clock,
  Pencil,
  Square,
  Sparkles,
  Loader2,
  FileText,
  Eye,
  EyeOff,
  MessageSquare,
  Sliders,
  Percent,
  Settings,
  MoreHorizontal,
  AlertTriangle,
  CloudDownload
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import MonthCalendar from "@/components/live-classes/MonthCalendar";
import TimeInput12h, { formatTime12h } from "@/components/live-classes/TimeInput12h";
import HistoricalRecordingsPanel from "@/components/admin/HistoricalRecordingsPanel";
import BatchDetailsModal from "@/components/admin/BatchDetailsModal";
import BatchManageModal, { type BatchTab } from "@/components/admin/BatchManageModal";
import ManualRecordingUpload, { type RecordingClassTarget } from "@/components/admin/ManualRecordingUpload";
import { requestStaffJoinUrl, openPendingTab, navigatePendingTab, closePendingTab } from "@/lib/staffHostJoin";
import { matchesAllWords, searchWords } from "@/lib/textSearch";
import BatchGroupList from "@/components/admin/BatchGroupList";
import { groupBatchesByCourse } from "@/lib/batchGroups";
import { mergeTodayAndUpcoming } from "@/lib/upcomingClasses";
import ClassHistoryFilterBar from "@/components/admin/ClassHistoryFilterBar";
import {
  EMPTY_ADMIN_HISTORY_FILTERS,
  activeFilterCount,
  adminHistoryQuery,
  type AdminHistoryFilters,
} from "@/lib/adminClassHistory";

// Phase 2: full scheduling/management UI for Admin, Teacher and Mentor --
// the backend (LiveClassViewSet/LiveBatchViewSet) already scopes data and
// write access per-role, so this single page serves all three; it just
// adapts which affordances it shows (e.g. an instructor picker only appears
// for Admin, since Teacher/Mentor can only ever act as themselves -- the
// backend enforces that regardless of what this page renders).

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const PROVIDER_LABEL: Record<string, string> = {
  ZOOM: "Zoom", GOOGLE_MEET: "Google Meet", TEAMS: "Teams", OTHER: "Other",
};
const STATUS_STYLE: Record<string, string> = {
  SCHEDULED: "bg-[#facc15]/10 text-[#facc15] border border-[#facc15]/20",
  LIVE: "bg-red-500/15 text-red-400 border border-red-500/30",
  COMPLETED: "bg-zinc-800 text-zinc-300 border border-white/10",
  CANCELLED: "bg-red-500/10 text-red-400 border border-red-500/20",
};

const formatScheduledDate = (isoStr: string) => {
  try {
    const d = new Date(isoStr);
    const datePart = d.toLocaleDateString("en-IN", {
      day: "2-digit",
      month: "short",
      year: "numeric"
    });
    const timePart = d.toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: true
    });
    return { datePart, timePart };
  } catch {
    return { datePart: isoStr, timePart: "" };
  }
};
// Backend weekday convention (TeacherAvailability.Weekday / RecurrenceRule):
// Monday=0 .. Sunday=6 -- NOT JS Date.getDay()'s Sunday=0.
const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const jsDayToBackend = (jsDay: number) => (jsDay + 6) % 7;

function buildPageItems(currentPage: number, totalPages: number): (number | "ellipsis")[] {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const items: (number | "ellipsis")[] = [1];
  if (currentPage > 3) {
    items.push("ellipsis");
  }
  const start = Math.max(2, currentPage - 1);
  const end = Math.min(totalPages - 1, currentPage + 1);
  for (let i = start; i <= end; i++) {
    items.push(i);
  }
  if (currentPage < totalPages - 2) {
    items.push("ellipsis");
  }
  items.push(totalPages);
  return items;
}

function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={onClose}>
      <motion.div
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        onClick={(e) => e.stopPropagation()}
        className={`w-full ${wide ? "max-w-2xl" : "max-w-md"} bg-zinc-900 border border-white/10 rounded-2xl overflow-hidden max-h-[85vh] flex flex-col`}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/5 shrink-0">
          <h3 className="font-bold text-white">{title}</h3>
          <button onClick={onClose} className="text-zinc-500 hover:text-white"><X className="w-4 h-4" /></button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </motion.div>
    </div>
  );
}

const inputCls = "w-full px-3 py-2 bg-zinc-950 border border-white/10 rounded-xl text-white text-sm focus:outline-none focus:border-[#facc15]";
const labelCls = "block text-[10px] font-semibold text-zinc-400 mb-1.5 uppercase tracking-wide";
const btnPrimary = "px-5 py-2 bg-[#facc15] text-black font-bold rounded-xl hover:bg-yellow-500 transition-colors disabled:opacity-50";
const btnGhost = "px-4 py-2 text-zinc-400 hover:text-white text-sm";

export default function LiveClassesPage() {
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [tab, setTab] = useState<"upcoming" | "history" | "cancelled" | "batches" | "settings">("upcoming");

  // ---- Attendance Settings state ----
  const [globalAttendanceConfig, setGlobalAttendanceConfig] = useState<{
    id: number;
    default_min_attendance_percentage: number;
    late_after_minutes?: number;
    finalize_after_minutes?: number;
    updated_at?: string;
    updated_by_name?: string;
  } | null>(null);
  const [globalAttendanceInput, setGlobalAttendanceInput] = useState<number | string>(75);
  const [lateAfterInput, setLateAfterInput] = useState<number | string>(0);
  const [finalizeAfterInput, setFinalizeAfterInput] = useState<number | string>(15);
  const [globalAttendanceLoading, setGlobalAttendanceLoading] = useState(false);
  const [globalAttendanceSaving, setGlobalAttendanceSaving] = useState(false);
  const [globalAttendanceMsg, setGlobalAttendanceMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Per-class threshold editing
  const [view, setView] = useState<"list" | "calendar">("list");
  // History tab source: this LMS's live classes, or recordings imported from the previous LMS
  const [historySource, setHistorySource] = useState<"live" | "historical">("live");
  // Live class history is filtered and paged on the server, so every completed
  // class can be found (not only the latest page).
  const [historyFilters, setHistoryFilters] = useState<AdminHistoryFilters>(EMPTY_ADMIN_HISTORY_FILTERS);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState(20);
  const [historyCount, setHistoryCount] = useState<number | null>(null);
  // Each list request gets a number; an answer that arrives after a newer request is dropped.
  const listSeq = useRef(0);
  const [classes, setClasses] = useState<any[]>([]);
  const [calendarClasses, setCalendarClasses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [banner, setBanner] = useState("");

  const isFullAdmin = !!(currentUser?.is_superuser || currentUser?.is_staff);

  const authedFetch = (path: string, init?: RequestInit) =>
    fetch(`${API}${path}`, { credentials: "include", ...init });

  useEffect(() => {
    try {
      const cachedUser = sessionStorage.getItem("natya_admin_user");
      if (cachedUser) {
        setCurrentUser(JSON.parse(cachedUser));
      }
    } catch {}
    authedFetch("/api/auth/user/").then(async (res) => {
      if (res.ok) {
        const u = await res.json();
        setCurrentUser(u);
        try {
          sessionStorage.setItem("natya_admin_user", JSON.stringify(u));
        } catch {}
      }
    });
  }, []);

  const fetchBatches = async () => {
    try {
      const res = await authedFetch("/api/courses/live-batches/?page_size=200");
      if (res.ok) {
        const data = await res.json();
        setBatches(Array.isArray(data) ? data : data.results || []);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const historyQuery = adminHistoryQuery(historyFilters, historyPage, historyPageSize);

  const fetchClasses = async () => {
    const seq = ++listSeq.current;
    const current = () => seq === listSeq.current;
    setLoading(true);
    setError("");
    if (tab === "batches") {
      await fetchBatches();
      if (current()) setLoading(false);
      return;
    }
    try {
      if (tab === "history") {
        const res = await authedFetch(`/api/courses/live-classes/history/?${historyQuery}`);
        if (!current()) return;
        if (res.ok) {
          const data = await res.json();
          if (!current()) return;
          setClasses(Array.isArray(data) ? data : data.results || []);
          setHistoryCount(Array.isArray(data) ? data.length : Number(data.count) || 0);
        } else if (res.status === 404 && historyPage > 1) {
          // The page no longer exists (fewer classes now): step back.
          setHistoryPage((p) => Math.max(1, p - 1));
        } else {
          const body = await res.json().catch(() => null);
          const first = body && typeof body === "object" ? Object.values(body).flat()[0] : null;
          setError(typeof first === "string" ? first : "Failed to load class history.");
        }
        return;
      }
      if (tab === "upcoming") {
        // One "Today & Upcoming" list: today's classes (incl. ones already held)
        // and all upcoming/live classes.
        const [todayRes, upRes] = await Promise.all([
          authedFetch("/api/courses/live-classes/today/?page_size=100"),
          authedFetch("/api/courses/live-classes/upcoming/?page_size=100"),
        ]);
        if (!current()) return;
        if (!todayRes.ok && !upRes.ok) {
          setError("Failed to load live classes.");
          return;
        }
        const rows = async (r: Response) => {
          if (!r.ok) return [];
          const d = await r.json();
          return Array.isArray(d) ? d : d.results || [];
        };
        const merged = mergeTodayAndUpcoming(await rows(todayRes), await rows(upRes));
        if (current()) setClasses(merged);
        return;
      }
      const path = tab === "cancelled"
        ? "/api/courses/live-classes/?status=CANCELLED&page_size=100"
        : `/api/courses/live-classes/${tab}/?page_size=100`;
      const res = await authedFetch(path);
      if (!current()) return;
      if (res.ok) {
        const data = await res.json();
        if (current()) setClasses(Array.isArray(data) ? data : data.results || []);
      } else {
        setError("Failed to load live classes.");
      }
    } catch (err) {
      if (!current()) return;
      console.error(err);
      setError("Network error loading live classes.");
    } finally {
      if (current()) setLoading(false);
    }
  };

  // ---- Attendance Settings API handlers ----
  const fetchGlobalAttendanceSettings = async () => {
    setGlobalAttendanceLoading(true);
    try {
      const res = await authedFetch("/api/courses/attendance-settings/");
      if (res.ok) {
        const data = await res.json();
        setGlobalAttendanceConfig(data);
        setGlobalAttendanceInput(data.default_min_attendance_percentage);
        setLateAfterInput(data.late_after_minutes ?? 0);
        setFinalizeAfterInput(data.finalize_after_minutes ?? 15);
      }
    } catch (e) {
      console.error("Failed to load attendance settings", e);
    } finally {
      setGlobalAttendanceLoading(false);
    }
  };

  const handleSaveGlobalAttendanceSettings = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const val = Number(globalAttendanceInput);
    if (isNaN(val) || val < 1 || val > 100) {
      setGlobalAttendanceMsg({ type: "error", text: "Percentage must be an integer between 1 and 100." });
      return;
    }
    const late = Number(lateAfterInput || 0);
    if (!Number.isInteger(late) || late < 0 || late > 240) {
      setGlobalAttendanceMsg({ type: "error", text: "Late after must be a whole number of minutes from 0 (off) to 240." });
      return;
    }
    const finalizeAfter = Number(finalizeAfterInput === "" ? 15 : finalizeAfterInput);
    if (!Number.isInteger(finalizeAfter) || finalizeAfter < 0 || finalizeAfter > 1440) {
      setGlobalAttendanceMsg({ type: "error", text: "Finalize after must be a whole number of minutes from 0 to 1440." });
      return;
    }
    setGlobalAttendanceSaving(true);
    setGlobalAttendanceMsg(null);
    try {
      const res = await authedFetch("/api/courses/attendance-settings/", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ default_min_attendance_percentage: val, late_after_minutes: late, finalize_after_minutes: finalizeAfter }),
      });
      if (res.ok) {
        const data = await res.json();
        setGlobalAttendanceConfig(data);
        setGlobalAttendanceInput(data.default_min_attendance_percentage);
        setLateAfterInput(data.late_after_minutes ?? 0);
        setFinalizeAfterInput(data.finalize_after_minutes ?? 15);
        setGlobalAttendanceMsg({ type: "success", text: "Attendance settings saved." });
        setTimeout(() => setGlobalAttendanceMsg(null), 4000);
      } else {
        const err = await res.json().catch(() => ({}));
        setGlobalAttendanceMsg({ type: "error", text: err.detail || err.default_min_attendance_percentage?.[0] || err.late_after_minutes?.[0] || err.finalize_after_minutes?.[0] || "Failed to update global settings." });
      }
    } catch (err: any) {
      setGlobalAttendanceMsg({ type: "error", text: err.message || "Network error while saving." });
    } finally {
      setGlobalAttendanceSaving(false);
    }
  };

  const autoSyncPending = async () => {
    try {
      await authedFetch("/api/courses/live-classes/auto-sync-pending/", {
        method: "POST"
      });
    } catch {
      // Background non-blocking call
    }
  };

  // ---- Pagination & filter state ----
  const [classesPage, setClassesPage] = useState(1);
  const [classesPageSize, setClassesPageSize] = useState(10);
  const [classSearch, setClassSearch] = useState("");
  const [classProviderFilter, setClassProviderFilter] = useState<string>("ALL");

  const [batchesPage, setBatchesPage] = useState(1);
  const [batchesPageSize, setBatchesPageSize] = useState(10);
  const [batchSearch, setBatchSearch] = useState("");
  const [batchMentorFilter, setBatchMentorFilter] = useState<string>("ALL");
  const [batchInstructorFilter, setBatchInstructorFilter] = useState<string>("ALL");
  const [batchTypeFilter, setBatchTypeFilter] = useState<string>("ALL");
  const [detailsBatch, setDetailsBatch] = useState<any | null>(null);

  // The list loads when the tab opens and when Refresh is pressed -- there is
  // no timed auto-reload (it kept redrawing the page every few seconds).
  useEffect(() => {
    setClassesPage(1);
    setClasses([]);
    setHistoryCount(null);
    fetchClasses();
    if (tab === "history") {
      // Ask the server once to fetch any recent Zoom recordings still missing.
      autoSyncPending();
    }
  }, [tab]);

  // History: a filter or page change loads that page from the server.
  useEffect(() => {
    if (tab === "history") fetchClasses();
  }, [historyQuery]); // eslint-disable-line react-hooks/exhaustive-deps

  const updateHistoryFilters = (patch: Partial<AdminHistoryFilters>) => {
    setHistoryFilters((prev) => ({ ...prev, ...patch }));
    setHistoryPage(1);
  };
  useEffect(() => { fetchBatches(); }, []);

  // Calendar view pulls a broader, unfiltered-by-tab window (upcoming +
  // history) so the month grid can show everything at a glance.
  useEffect(() => {
    if (view !== "calendar") return;
    (async () => {
      try {
        const [up, hist] = await Promise.all([
          authedFetch("/api/courses/live-classes/upcoming/?page_size=200"),
          authedFetch("/api/courses/live-classes/history/?page_size=200"),
        ]);
        const upData = up.ok ? await up.json() : { results: [] };
        const histData = hist.ok ? await hist.json() : { results: [] };
        const upList = Array.isArray(upData) ? upData : upData.results || [];
        const histList = Array.isArray(histData) ? histData : histData.results || [];
        const merged = [...upList, ...histList];
        setCalendarClasses(merged);
      } catch (err) {
        console.error(err);
      }
    })();
  }, [view]);

  // ---- Schedule form state ----
  const [showSchedule, setShowSchedule] = useState(false);
  const [courses, setCourses] = useState<any[]>([]);
  const [batches, setBatches] = useState<any[]>([]);
  const [rosterStudents, setRosterStudents] = useState<any[]>([]);
  const [allUsers, setAllUsers] = useState<any[]>([]);
  const [scheduling, setScheduling] = useState(false);
  const [scheduleError, setScheduleError] = useState<any>("");

  const emptyForm = {
    courseId: "",
    batchChoice: "new" as "new" | string,
    batchType: "GROUP",
    maxParticipants: "",
    instructorId: "",
    studentIds: [] as number[],
    title: "",
    description: "",
    date: "",
    time: "",
    durationMinutes: 60,
    provider: "ZOOM",
    meetingUrl: "",
    hostUrl: "",
    recurrenceEnabled: false,
    frequency: "WEEKLY",
    weekdays: [] as number[],
    endDate: "",
    occurrenceCount: "",
  };
  const [form, setForm] = useState(emptyForm);


  // ---- Create / manage batch box (its own component, see BatchManageModal) ----
  const [batchModal, setBatchModal] = useState<{ batch: any | null; tab?: BatchTab } | null>(null);
  const openCreateBatch = () => setBatchModal({ batch: null });
  const openEditBatch = (b: any, tab: BatchTab = "students") => setBatchModal({ batch: b, tab });

  const loadDependencies = async () => {
    try {
      const cRes = await authedFetch("/api/courses/");
      if (cRes.ok) {
        const all = await cRes.json();
        setCourses(Array.isArray(all) ? all : all.results || []);
      }
      const bRes = await authedFetch("/api/courses/live-batches/?page_size=200");
      if (bRes.ok) {
        const bAll = await bRes.json();
        setBatches(Array.isArray(bAll) ? bAll : bAll.results || []);
      }
      if (isFullAdmin) {
        const [tRes, mRes, sRes] = await Promise.all([
          authedFetch("/api/users/admin-users/?role=teachers&page_size=100"),
          authedFetch("/api/users/admin-users/?role=mentors&page_size=100"),
          authedFetch("/api/users/admin-users/?role=students&page_size=100"),
        ]);
        const tData = tRes.ok ? await tRes.json() : [];
        const mData = mRes.ok ? await mRes.json() : [];
        const sData = sRes.ok ? await sRes.json() : [];
        const combined = [
          ...(Array.isArray(tData) ? tData : tData.results || []),
          ...(Array.isArray(mData) ? mData : mData.results || []),
          ...(Array.isArray(sData) ? sData : sData.results || []),
        ];
        const byId = new Map<number, any>();
        for (const u of combined) {
          if (u && typeof u.id === "number") byId.set(u.id, u);
        }
        setAllUsers(Array.from(byId.values()));
      } else {
        if (currentUser) {
          setAllUsers([currentUser]);
        }
        const rRes = await authedFetch("/api/users/me/students/");
        if (rRes.ok) {
          const rData = await rRes.json();
          setRosterStudents(Array.isArray(rData) ? rData : rData.results || []);
        }
      }
    } catch (err) {
      console.error(err);
    }
  };




  const getNextAvailableSlot = () => {
    const d = new Date();
    d.setMinutes(d.getMinutes() + 15);
    const dateStr = d.toISOString().split("T")[0];
    const timeStr = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    return { date: dateStr, time: timeStr };
  };

  const isTimeInPast = useMemo(() => {
    if (!form.date || !form.time) return false;
    const selected = new Date(`${form.date}T${form.time}`).getTime();
    return selected < Date.now();
  }, [form.date, form.time]);

  const openSchedule = async () => {
    const slot = getNextAvailableSlot();
    setForm({ ...emptyForm, date: slot.date, time: slot.time });
    setScheduleError("");
    setShowSchedule(true);
    await loadDependencies();
  };

  const eligibleInstructors = useMemo(
    () => (Array.isArray(allUsers) ? allUsers : []).filter((u) => u && (u.is_teacher || u.is_mentor)),
    [allUsers]
  );
  const eligibleStudents = useMemo(
    () =>
      isFullAdmin
        ? (Array.isArray(allUsers) ? allUsers : []).filter((u) => u && u.is_student)
        : Array.isArray(rosterStudents)
        ? rosterStudents
        : [],
    [allUsers, rosterStudents, isFullAdmin]
  );
  const batchesForCourse = useMemo(
    () => (Array.isArray(batches) ? batches : []).filter((b) => b && String(b.course) === String(form.courseId)),
    [batches, form.courseId]
  );

  const safeBatches = Array.isArray(batches) ? batches : [];

  const uniqueBatchMentors = useMemo(() => {
    const names = new Set<string>();
    for (const b of safeBatches) {
      const m = (b?.mentor_name || b?.mentor_username || "").trim();
      if (m) names.add(m);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [safeBatches]);

  const uniqueBatchInstructors = useMemo(() => {
    const names = new Set<string>();
    for (const b of safeBatches) {
      const inst = (b?.instructor_name || b?.instructor_username || "").trim();
      if (inst) names.add(inst);
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [safeBatches]);

  const filteredBatches = useMemo(() => {
    const words = searchWords(batchSearch);
    return safeBatches.filter((b: any) => {
      if (!b) return false;
      const mentorLabel = (b.mentor_name || b.mentor_username || "").trim();
      const instructorLabel = (b.instructor_name || b.instructor_username || "").trim();

      if (batchTypeFilter !== "ALL" && b.batch_type !== batchTypeFilter) {
        return false;
      }
      if (batchMentorFilter === "ASSIGNED" && !mentorLabel) {
        return false;
      }
      if (batchMentorFilter === "UNASSIGNED" && mentorLabel) {
        return false;
      }
      if (
        batchMentorFilter !== "ALL" &&
        batchMentorFilter !== "ASSIGNED" &&
        batchMentorFilter !== "UNASSIGNED" &&
        mentorLabel !== batchMentorFilter
      ) {
        return false;
      }

      if (batchInstructorFilter === "UNASSIGNED" && instructorLabel) {
        return false;
      }
      if (
        batchInstructorFilter !== "ALL" &&
        batchInstructorFilter !== "UNASSIGNED" &&
        instructorLabel !== batchInstructorFilter
      ) {
        return false;
      }

      // Spacing and punctuation are ignored: "g273", "G 273" and "273 bns" all find "G 273 BNS".
      return matchesAllWords(words, [b.course_title || `Course #${b.course}`, mentorLabel, instructorLabel, String(b.id)]);
    });
  }, [safeBatches, batchSearch, batchMentorFilter, batchInstructorFilter, batchTypeFilter]);

  // One row per course (display only -- batches are never merged): the filtered
  // batches grouped by course, and the pages count courses.
  const batchGroups = useMemo(() => groupBatchesByCourse(filteredBatches), [filteredBatches]);
  // Batches per course before search/filters (rows say when filters hide some of them).
  const totalBatchesByCourse = useMemo(() => {
    const counts = new Map<number, number>();
    for (const b of Array.isArray(batches) ? batches : []) if (b) counts.set(b.course, (counts.get(b.course) || 0) + 1);
    return counts;
  }, [batches]);
  const batchesTotalPages = Math.max(1, Math.ceil(batchGroups.length / batchesPageSize));
  const safeBatchesPage = Math.min(batchesPage, batchesTotalPages);
  const paginatedBatchGroups = useMemo(
    () => batchGroups.slice((safeBatchesPage - 1) * batchesPageSize, safeBatchesPage * batchesPageSize),
    [batchGroups, safeBatchesPage, batchesPageSize]
  );

  const safeClasses = Array.isArray(classes) ? classes : [];

  const filteredClasses = useMemo(() => {
    const words = searchWords(classSearch);
    return safeClasses.filter((lc: any) => {
      if (!lc) return false;
      if (classProviderFilter !== "ALL" && lc.meeting_provider !== classProviderFilter) {
        return false;
      }
      return matchesAllWords(words, [lc.title, lc.course_title, lc.batch_name, lc.instructor_name, lc.batch ? `#${lc.batch}` : ""]);
    });
  }, [safeClasses, classSearch, classProviderFilter]);

  const classesTotalPages = Math.max(1, Math.ceil(filteredClasses.length / classesPageSize));
  const safeClassesPage = Math.min(classesPage, classesTotalPages);
  const paginatedClasses = useMemo(
    () => filteredClasses.slice((safeClassesPage - 1) * classesPageSize, safeClassesPage * classesPageSize),
    [filteredClasses, safeClassesPage, classesPageSize]
  );


  const toggleWeekday = (d: number) => {
    setForm((f) => ({
      ...f,
      weekdays: f.weekdays.includes(d) ? f.weekdays.filter((x) => x !== d) : [...f.weekdays, d],
    }));
  };
  const toggleStudent = (id: number) => {
    setForm((f) => ({
      ...f,
      studentIds: f.studentIds.includes(id) ? f.studentIds.filter((x) => x !== id) : [...f.studentIds, id],
    }));
  };

  const handleSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (scheduling) return;
    setScheduling(true);
    setScheduleError("");
    try {
      let batchId = form.batchChoice !== "new" ? form.batchChoice : null;

      if (!batchId) {
        const batchPayload: any = { course: form.courseId, batch_type: form.batchType };
        if (form.batchType === "GROUP" && form.maxParticipants) batchPayload.max_participants = form.maxParticipants;
        if (isFullAdmin && form.instructorId) batchPayload.instructor = form.instructorId;
        const bRes = await authedFetch("/api/courses/live-batches/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(batchPayload),
        });
        const bData = await bRes.json();
        if (!bRes.ok) { setScheduleError(bData); setScheduling(false); return; }
        batchId = bData.id;

        for (const studentId of form.studentIds) {
          await authedFetch(`/api/courses/live-batches/${batchId}/students/`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ student_id: studentId }),
          });
        }
      }

      const scheduledStart = new Date(`${form.date}T${form.time}`).toISOString();
      let meetingUrl = form.meetingUrl;
      let hostUrl = form.hostUrl;

      const payload: any = {
        title: form.title,
        description: form.description,
        batch: batchId,
        scheduled_start: scheduledStart,
        duration_minutes: form.durationMinutes,
        meeting_provider: form.provider,
        meeting_url: meetingUrl,
        host_url: hostUrl || form.hostUrl || "",
      };
      if (form.recurrenceEnabled && form.frequency !== "ONE_TIME") {
        payload.recurrence = {
          frequency: form.frequency,
          weekdays: form.frequency === "WEEKLY" ? form.weekdays : [],
          end_date: form.endDate || null,
          occurrence_count: form.occurrenceCount ? Number(form.occurrenceCount) : null,
        };
      }

      const res = await authedFetch("/api/courses/live-classes/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) { setScheduleError(data); setScheduling(false); return; }

      setShowSchedule(false);
      setBanner(Array.isArray(data) ? `Scheduled ${data.length} sessions.` : "Class scheduled.");
      fetchClasses();
    } catch (err) {
      console.error(err);
      setScheduleError("Network error.");
    } finally {
      setScheduling(false);
    }
  };

  // ---- Row actions ----
  const [busyId, setBusyId] = useState<number | null>(null);

  // Teachers/mentors don't receive host_url in list/detail responses; they get
  // the host link on demand from POST join/. Never fall back to the
  // participant link for a teacher (Zoom would show "Waiting for host").
  const openStaffJoin = async (lc: { id: number; meeting_url?: string | null }, pendingTab: Window | null) => {
    const isMentorOnly = !!currentUser?.is_mentor && !currentUser?.is_teacher;
    const result = await requestStaffJoinUrl(
      lc.id,
      authedFetch,
      isMentorOnly ? { url: lc.meeting_url, confirm: (msg) => window.confirm(msg) } : undefined
    );
    if (result.ok) {
      navigatePendingTab(pendingTab, result.url);
    } else {
      closePendingTab(pendingTab);
      alert(result.error);
    }
  };

  const enterClassAsStaff = async (lc: { id: number; meeting_url?: string | null }) => {
    const pendingTab = openPendingTab();
    setBusyId(lc.id);
    try {
      await openStaffJoin(lc, pendingTab);
    } finally {
      setBusyId(null);
    }
  };

  const startClass = async (lc: any) => {
    const pendingTab = isFullAdmin ? null : openPendingTab();
    setBusyId(lc.id);
    const res = await authedFetch(`/api/courses/live-classes/${lc.id}/start/`, { method: "POST" });
    const updated = res.ok ? await res.json().catch(() => null) : null;
    if (!isFullAdmin) {
      try {
        await openStaffJoin(lc, pendingTab);
      } finally {
        setBusyId(null);
        fetchClasses();
      }
      return;
    }
    setBusyId(null);
    fetchClasses();
    const hostLink = updated?.host_url || lc.host_url || updated?.meeting_url || lc.meeting_url;
    if (hostLink) {
      window.open(hostLink, "_blank");
    }
  };

  const regenerateZoom = async (lc: any) => {
    setBusyId(lc.id);
    const res = await authedFetch(`/api/courses/live-classes/${lc.id}/generate-zoom/`, { method: "POST" });
    setBusyId(null);
    if (res.ok) {
      const data = await res.json();
      setBanner("Zoom host link generated successfully!");
      fetchClasses();
      const hostLink = data.host_url || data.meeting_url;
      if (hostLink) {
        window.open(hostLink, "_blank");
      }
    } else {
      const err = await res.json().catch(() => ({}));
      alert(err.error || "Failed to generate Zoom meeting.");
    }
  };

  const openScheduleForBatch = (b: any) => {
    const slot = getNextAvailableSlot();
    setForm({
      ...emptyForm,
      courseId: String(b.course),
      batchChoice: String(b.id),
      instructorId: b.instructor ? String(b.instructor) : "",
      date: slot.date,
      time: slot.time,
    });
    setScheduleError("");
    setShowSchedule(true);
    loadDependencies();
  };

  const handleDeleteBatch = async (batchId: number) => {
    if (!confirm("Are you sure you want to delete this batch? All assigned student batch records will be unlinked.")) return;
    try {
      const res = await authedFetch(`/api/courses/live-batches/${batchId}/`, { method: "DELETE" });
      if (res.ok) {
        setBanner("Batch deleted successfully.");
        await fetchBatches();
      } else {
        alert("Failed to delete batch.");
      }
    } catch (err) {
      alert("Error deleting batch.");
    }
  };

  const endClass = async (lc: any) => {
    setBusyId(lc.id);
    const res = await authedFetch(`/api/courses/live-classes/${lc.id}/end/`, { method: "POST" });
    setBusyId(null);
    if (res.ok) {
      const updated = await res.json().catch(() => lc);
      fetchClasses();
      // Automatically prompt teacher to fill post-class report details!
      openReportModal(updated);
    } else {
      fetchClasses();
    }
  };

  const [cancelTarget, setCancelTarget] = useState<any>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelSeries, setCancelSeries] = useState(false);
  const submitCancel = async () => {
    if (!cancelTarget) return;
    setBusyId(cancelTarget.id);
    const path = cancelSeries
      ? `/api/courses/live-classes/${cancelTarget.id}/cancel-series/`
      : `/api/courses/live-classes/${cancelTarget.id}/cancel/`;
    await authedFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: cancelReason }),
    });
    setBusyId(null);
    setCancelTarget(null);
    setCancelReason("");
    setCancelSeries(false);
    fetchClasses();
  };

  const [rescheduleTarget, setRescheduleTarget] = useState<any>(null);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [rescheduleTime, setRescheduleTime] = useState("");
  const [rescheduleError, setRescheduleError] = useState<any>("");
  const submitReschedule = async () => {
    if (!rescheduleTarget) return;
    setRescheduleError("");
    setBusyId(rescheduleTarget.id);
    const newStart = new Date(`${rescheduleDate}T${rescheduleTime}`).toISOString();
    const res = await authedFetch(`/api/courses/live-classes/${rescheduleTarget.id}/reschedule/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scheduled_start: newStart }),
    });
    const data = await res.json();
    setBusyId(null);
    if (!res.ok) { setRescheduleError(data); return; }
    setRescheduleTarget(null);
    fetchClasses();
  };

  const [attendanceTarget, setAttendanceTarget] = useState<any>(null);
  const [attendanceRoster, setAttendanceRoster] = useState<any[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<Record<number, string>>({});
  const [attendanceDurations, setAttendanceDurations] = useState<Record<number, number>>({});
  const [attendanceLiveData, setAttendanceLiveData] = useState<any>(null);
  const [liveAttendanceLoading, setLiveAttendanceLoading] = useState(false);
  const [liveAttendanceError, setLiveAttendanceError] = useState<string | null>(null);
  const [expandedSessions, setExpandedSessions] = useState<Record<number, boolean>>({});
  const [selectedStudentForLink, setSelectedStudentForLink] = useState<Record<number, number>>({});
  const [linkingParticipantId, setLinkingParticipantId] = useState<number | null>(null);
  const [isReconciling, setIsReconciling] = useState(false);
  const [manualDurationEdits, setManualDurationEdits] = useState<Record<number, number>>({});
  const [editingDurationForStudent, setEditingDurationForStudent] = useState<number | null>(null);
  const [isSavingAttendance, setIsSavingAttendance] = useState(false);
  const isPollingRef = useRef(false);

  const fetchLiveAttendance = async (classId: number) => {
    if (isPollingRef.current) return;
    isPollingRef.current = true;
    try {
      const res = await authedFetch(`/api/courses/live-classes/${classId}/attendance/live/`);
      if (res.ok) {
        const data = await res.json();
        setAttendanceLiveData(data);
        setLiveAttendanceError(null);

        // Synchronize default statuses for newly discovered students without destroying manual selections
        setAttendanceRecords((prev) => {
          const next = { ...prev };
          for (const s of data.students || []) {
            if (!next[s.student_id]) {
              next[s.student_id] = s.status;
            }
          }
          return next;
        });

        // Update live Zoom duration without destroying intentional admin manual duration edits
        setAttendanceDurations((prev) => {
          const next = { ...prev };
          for (const s of data.students || []) {
            // If the admin has not explicitly edited this student's duration, keep live Zoom duration fresh
            setManualDurationEdits((mPrev) => {
              if (mPrev[s.student_id] === undefined) {
                next[s.student_id] = s.total_duration_minutes;
              }
              return mPrev;
            });
          }
          return next;
        });
      } else {
        setLiveAttendanceError("Could not refresh live attendance data.");
      }
    } catch {
      setLiveAttendanceError("Network error polling live attendance.");
    } finally {
      isPollingRef.current = false;
      setLiveAttendanceLoading(false);
    }
  };

  useEffect(() => {
    if (!attendanceTarget) {
      setAttendanceLiveData(null);
      setLiveAttendanceError(null);
      setExpandedSessions({});
      setSelectedStudentForLink({});
      setManualDurationEdits({});
      setEditingDurationForStudent(null);
      return;
    }

    setManualDurationEdits({});
    setEditingDurationForStudent(null);
    setLiveAttendanceLoading(true);
    fetchLiveAttendance(attendanceTarget.id);

    const isLiveClass = attendanceTarget.status === "LIVE" || attendanceTarget.status === "SCHEDULED";
    let intervalId: any = null;
    if (isLiveClass) {
      intervalId = setInterval(() => {
        fetchLiveAttendance(attendanceTarget.id);
      }, 5000);
    }

    return () => {
      if (intervalId) clearInterval(intervalId);
    };
  }, [attendanceTarget]);

  const handleLinkUnmatched = async (unmatchedId: number) => {
    const studentId = selectedStudentForLink[unmatchedId];
    if (!studentId || !attendanceTarget) return;
    setLinkingParticipantId(unmatchedId);
    try {
      const res = await authedFetch(`/api/courses/live-classes/${attendanceTarget.id}/attendance/link-unmatched/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unmatched_id: unmatchedId, student_id: studentId }),
      });
      if (res.ok) {
        setBanner("✓ Participant successfully linked!");
        await fetchLiveAttendance(attendanceTarget.id);
      } else {
        const errData = await res.json();
        setBanner(errData.error || "Failed to link participant.");
      }
    } catch {
      setBanner("Network error while linking participant.");
    } finally {
      setLinkingParticipantId(null);
    }
  };

  const handleIgnoreUnmatched = async (unmatchedId: number) => {
    if (!attendanceTarget) return;
    if (!window.confirm("Ignore this Zoom participant? They will not be counted and will leave the review queue.")) return;
    setLinkingParticipantId(unmatchedId);
    try {
      const res = await authedFetch(`/api/courses/live-classes/${attendanceTarget.id}/attendance/ignore-unmatched/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ unmatched_id: unmatchedId }),
      });
      if (res.ok) {
        setBanner("✓ Participant ignored.");
        await fetchLiveAttendance(attendanceTarget.id);
      } else {
        const errData = await res.json().catch(() => ({}));
        setBanner(errData.error || "Failed to ignore participant.");
      }
    } catch {
      setBanner("Network error while ignoring participant.");
    } finally {
      setLinkingParticipantId(null);
    }
  };

  const deleteHistoryClass = async (lc: { id: number; title?: string; scheduled_start?: string }) => {
    if (!currentUser?.is_superuser) return;
    const when = lc.scheduled_start ? new Date(lc.scheduled_start).toLocaleString() : "";
    if (!confirm(
      `Delete the class “${lc.title || "Untitled"}”${when ? ` (${when})` : ""}?

` +
      "Its attendance, class report and recording links will be deleted too. " +
      "The recording file stays in storage. This is saved in the audit log with your name and the time."
    )) return;
    setBusyId(lc.id);
    try {
      const res = await authedFetch(`/api/courses/live-classes/${lc.id}/`, { method: "DELETE" });
      if (res.ok) {
        setClasses((prev) => prev.filter((c) => c.id !== lc.id));
        setBanner("✓ Class deleted. The deletion is recorded in the audit log.");
        // History is paged on the server: reload so the count and the page fill up again.
        if (tab === "history") fetchClasses();
      } else {
        const err = await res.json().catch(() => ({}));
        setBanner(err.detail || "Failed to delete the class.");
      }
    } catch {
      setBanner("Network error while deleting the class.");
    } finally {
      setBusyId(null);
    }
  };

  const handleReconcileZoomReport = async () => {
    if (!attendanceTarget) return;
    setIsReconciling(true);
    try {
      const res = await authedFetch(`/api/courses/live-classes/${attendanceTarget.id}/attendance/reconcile/`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        // The endpoint answers 200 for every outcome; only "success" means
        // the Zoom participant report was actually applied.
        if (data.status === "success" || data.status === "partial") {
          const counts = `${data.reconciled || 0} matched, ${data.unmatched || 0} for review`;
          const finalNote = data.classification?.final
            ? " Attendance finalized."
            : data.status === "partial"
              ? " Some meeting runs' reports aren't ready yet, so nobody was marked absent; it will finish automatically."
              : " The meeting may still be running, so nobody was marked absent yet; it will finish automatically.";
          setBanner(`✓ Zoom report synced (${counts}).${finalNote}`);
          await fetchLiveAttendance(attendanceTarget.id);
        } else if (data.status === "retry_later") {
          setBanner(`ℹ ${data.message || "Zoom is temporarily unavailable. Please try again in a few minutes."}`);
        } else if (data.status === "not_ready") {
          setBanner("ℹ Zoom report not ready yet. Please wait a few minutes after the meeting ends.");
        } else if (data.status === "disabled") {
          setBanner("⚠ Automatic Zoom attendance is turned off on the server (ENABLE_ZOOM_ATTENDANCE_V2), so the Zoom report was not fetched. Mark attendance manually or ask an administrator to enable it.");
        } else if (data.status === "no_meeting_id") {
          setBanner("⚠ This class has no Zoom meeting linked, so there is no Zoom report to sync.");
        } else {
          const detail = typeof data.error === "string" ? data.error.slice(0, 200) : "";
          setBanner(`⚠ Zoom report sync failed${detail ? `: ${detail}` : "."}`);
        }
      } else {
        setBanner(data.error || "Failed to reconcile Zoom report.");
      }
    } catch {
      setBanner("Network error while reconciling Zoom report.");
    } finally {
      setIsReconciling(false);
    }
  };

  const openAttendance = async (lc: any) => {
    setAttendanceTarget(lc);
    setAttendanceRecords({});
    setAttendanceDurations({});
    let roster: any[] = [];
    if (lc.batch) {
      const res = await authedFetch(`/api/courses/live-batches/${lc.batch}/students/?page_size=200`);
      if (res.ok) {
        const data = await res.json();
        roster = (Array.isArray(data) ? data : data.results || []).map((r: { student_name?: string | null; student_username?: string }) => ({
          ...r,
          // Show the real name; the username of migrated accounts is just "legacy_<id>".
          student_username: (r.student_name || "").trim() || r.student_username,
        }));
      }
    }
    const aRes = await authedFetch(`/api/courses/live-classes/${lc.id}/attendance/`);
    if (aRes.ok) {
      const existingData = await aRes.json();
      const existing = Array.isArray(existingData) ? existingData : existingData.results || [];
      const map: Record<number, string> = {};
      const durMap: Record<number, number> = {};
      const rosterIds = new Set(roster.map((r: any) => r.student));
      for (const rec of existing) {
        map[rec.student] = rec.status;
        durMap[rec.student] = rec.duration_minutes ?? 0;
        if (!rosterIds.has(rec.student)) {
          roster.push({
            id: rec.id,
            student: rec.student,
            student_username: rec.student_name || `Student #${rec.student}`,
          });
        }
      }
      for (const s of roster) {
        if (!map[s.student]) {
          map[s.student] = "ABSENT";
          durMap[s.student] = 0;
        }
      }
      setAttendanceRecords(map);
      setAttendanceDurations(durMap);
    }
    setAttendanceRoster(roster);
  };
  const submitAttendance = async () => {
    if (!attendanceTarget) return;
    setIsSavingAttendance(true);
    try {
      const records = attendanceRoster.map((s) => {
        const isManual = manualDurationEdits[s.student] !== undefined;
        const dur = isManual ? manualDurationEdits[s.student] : (attendanceDurations[s.student] || 0);
        return {
          student: s.student,
          status: attendanceRecords[s.student] || "ABSENT",
          duration_minutes: Number(dur),
          is_duration_manual: isManual,
        };
      });
      const res = await authedFetch(`/api/courses/live-classes/${attendanceTarget.id}/attendance/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(records),
      });
      if (res.ok) {
        setBanner("✓ Attendance updated successfully!");
        fetchClasses();
        setAttendanceTarget(null);
      } else {
        const errData = await res.json().catch(() => ({}));
        setBanner(errData.detail || "Failed to update attendance.");
      }
    } catch {
      setBanner("Network error while saving attendance.");
    } finally {
      setIsSavingAttendance(false);
    }
  };

  const [recordingTarget, setRecordingTarget] = useState<any>(null);
  const [recordingUrl, setRecordingUrl] = useState("");
  const [watchTarget, setWatchTarget] = useState<any>(null);
  // "Upload recording" box: { target: null } = choose batch & date; { target: class } = for that class.
  const [recordingUpload, setRecordingUpload] = useState<{ target: RecordingClassTarget | null } | null>(null);
  // History tab: the row's "more actions" menu, positioned fixed so the scrolling table never clips it.
  const [historyMenu, setHistoryMenu] = useState<{ lc: any; top: number; right: number } | null>(null);
  useEffect(() => {
    if (!historyMenu) return;
    const close = () => setHistoryMenu(null);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [historyMenu]);

  const handleSyncZoomRecording = async (lc: any) => {
    setBusyId(lc.id);
    try {
      const res = await authedFetch(`/api/courses/live-classes/${lc.id}/sync-recording/`, {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setBanner("✓ Zoom recording downloaded and saved to AWS S3 successfully!");
        fetchClasses();
      } else {
        alert(data.error || data.detail || `Zoom recording is not ready yet (Status ${res.status}). If the meeting just ended, please wait 1–2 minutes for Zoom to finish encoding.`);
      }
    } catch (e: any) {
      alert(e?.message || "Error connecting to Zoom sync service. Please ensure the meeting has ended in Zoom.");
    } finally {
      setBusyId(null);
    }
  };

  const submitRecording = async () => {
    if (!recordingTarget) return;
    setBusyId(recordingTarget.id);
    await authedFetch(`/api/courses/live-classes/${recordingTarget.id}/recording/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recording_url: recordingUrl }),
    });
    setBusyId(null);
    setRecordingTarget(null);
    setRecordingUrl("");
    fetchClasses();
  };

  // ---- Live Class Report State & Handlers ----
  const [reportTarget, setReportTarget] = useState<any>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportSaving, setReportSaving] = useState(false);
  const [reportToggling, setReportToggling] = useState(false);
  const [reportForm, setReportForm] = useState({
    topics_covered: "",
    student_engagement: "GOOD",
    engagement_notes: "",
    homework_instructions: "",
    areas_of_improvement: "",
    mentor_feedback: "",
    is_visible_to_students: false,
    visible_to_students_toggled_at: null as string | null,
    visible_to_students_toggled_by_name: null as string | null,
    teacher_name: null as string | null,
  });

  const openReportModal = async (lc: any) => {
    setReportTarget(lc);
    setReportLoading(true);
    setReportForm({
      topics_covered: "",
      student_engagement: "GOOD",
      engagement_notes: "",
      homework_instructions: "",
      areas_of_improvement: "",
      mentor_feedback: "",
      is_visible_to_students: false,
      visible_to_students_toggled_at: null,
      visible_to_students_toggled_by_name: null,
      teacher_name: lc.instructor_name || null,
    });
    try {
      const res = await authedFetch(`/api/courses/live-classes/${lc.id}/report/`);
      if (res.ok) {
        const data = await res.json();
        setReportForm({
          topics_covered: data.topics_covered || "",
          student_engagement: data.student_engagement || "GOOD",
          engagement_notes: data.engagement_notes || "",
          homework_instructions: data.homework_instructions || "",
          areas_of_improvement: data.areas_of_improvement || "",
          mentor_feedback: data.mentor_feedback || "",
          is_visible_to_students: !!data.is_visible_to_students,
          visible_to_students_toggled_at: data.visible_to_students_toggled_at || null,
          visible_to_students_toggled_by_name: data.visible_to_students_toggled_by_name || null,
          teacher_name: data.teacher_name || lc.instructor_name || null,
        });
      }
    } catch (e) {
      console.error(e);
    } finally {
      setReportLoading(false);
    }
  };

  const handleSaveReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportTarget) return;
    if (!reportForm.topics_covered.trim()) {
      alert("Please enter the topics covered during this class.");
      return;
    }
    setReportSaving(true);
    try {
      const res = await authedFetch(`/api/courses/live-classes/${reportTarget.id}/report/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topics_covered: reportForm.topics_covered,
          student_engagement: reportForm.student_engagement,
          engagement_notes: reportForm.engagement_notes,
          homework_instructions: reportForm.homework_instructions,
          areas_of_improvement: reportForm.areas_of_improvement,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setReportForm((prev) => ({
          ...prev,
          ...data,
          is_visible_to_students: !!data.is_visible_to_students,
        }));
        setBanner("✓ Class details & student observations submitted successfully! Assigned mentor and admin can now review.");
        fetchClasses();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.detail || err.error || "Failed to submit class report.");
      }
    } catch (e) {
      alert("Error submitting class report.");
    } finally {
      setReportSaving(false);
    }
  };

  const handleToggleVisibility = async (newVal?: boolean) => {
    if (!reportTarget) return;
    setReportToggling(true);
    try {
      const res = await authedFetch(`/api/courses/live-classes/${reportTarget.id}/toggle-report-visibility/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          is_visible_to_students: newVal !== undefined ? newVal : !reportForm.is_visible_to_students,
          mentor_feedback: reportForm.mentor_feedback,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        setReportForm((prev) => ({
          ...prev,
          ...data,
          is_visible_to_students: !!data.is_visible_to_students,
        }));
        setBanner(data.is_visible_to_students ? "✓ Class report is now VISIBLE to batch students!" : "✓ Class report is now HIDDEN from students (Mentor Review only).");
        fetchClasses();
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.detail || err.error || "Failed to update visibility.");
      }
    } catch (e) {
      alert("Error toggling report visibility.");
    } finally {
      setReportToggling(false);
    }
  };

  // Shared by the wide-screen tables and the card layout used below xl.
  const renderClassStatus = (lc: (typeof paginatedClasses)[number]) => (
    <>
                        <div className="inline-flex flex-col items-center gap-1.5">
                          <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 text-[10px] font-bold rounded-md uppercase tracking-wider ${STATUS_STYLE[lc.status] || "bg-zinc-800 text-zinc-400"}`}>
                            {lc.status === "COMPLETED" && <CheckCircle2 className="w-3 h-3 text-emerald-400" />}
                            {lc.status === "LIVE" && <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-ping" />}
                            {lc.status}
                          </span>
                          {lc.is_recording_only ? (
                            <span className="text-[10px] text-zinc-400">Recording only</span>
                          ) : (lc.status === "COMPLETED" || (lc.attendance_total_count && lc.attendance_total_count > 0)) && (
                            <div className="flex flex-col items-center">
                              <button
                                type="button"
                                onClick={() => openAttendance(lc)}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-white/5 hover:bg-white/10 text-zinc-300 border border-white/10 hover:border-white/20 transition-colors shadow-sm"
                                title="Click to view/edit attendance"
                              >
                                <UsersIcon className="w-2.5 h-2.5 text-[#facc15]" />
                                {lc.attendance_present_count ?? 0}/{lc.attendance_total_count || 1} Present
                              </button>
                              {lc.attendance_avg_duration > 0 && (
                                <span className="text-[10px] text-zinc-500 mt-0.5">
                                  Avg {lc.attendance_avg_duration} min
                                </span>
                              )}
                              {lc.unmatched_count > 0 && (
                                <button
                                  type="button"
                                  onClick={() => openAttendance(lc)}
                                  className="mt-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/20 hover:bg-amber-500/20"
                                  title="People who joined on Zoom but could not be matched to a student. Open attendance to link them."
                                >
                                  {lc.unmatched_count} Zoom joiner{lc.unmatched_count > 1 ? "s" : ""} to identify
                                </button>
                              )}
                            </div>
                          )}
                        </div>
    </>
  );

  const renderClassActions = (lc: (typeof paginatedClasses)[number]) => (
    <>
                        <div className="flex items-center justify-end gap-1.5 flex-wrap">
                          {lc.status === "COMPLETED" ? (
                            <>
                              {lc.recording_url ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setWatchTarget(lc)}
                                    className="px-3 py-1.5 rounded-lg bg-[#facc15] hover:bg-yellow-400 text-black font-semibold text-xs flex items-center gap-1.5 transition-all shadow-sm hover:shadow-yellow-500/20"
                                    title="Watch session recording saved on AWS S3"
                                  >
                                    <Play className="w-3 h-3 fill-current" /> Watch Recording
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      navigator.clipboard.writeText(lc.recording_url);
                                      setBanner("✓ Recording URL copied to clipboard!");
                                    }}
                                    className="p-2 rounded-lg bg-zinc-900 border border-white/10 hover:border-white/20 text-zinc-400 hover:text-white text-xs transition-colors"
                                    title="Copy S3 recording link"
                                  >
                                    <Copy className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => { setRecordingTarget(lc); setRecordingUrl(lc.recording_url || ""); }}
                                    className="p-2 rounded-lg bg-zinc-900 border border-white/10 hover:border-white/20 text-zinc-400 hover:text-white text-xs transition-colors"
                                    title="Edit recording link"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              ) : (
                                <>
                                  {lc.meeting_provider === "ZOOM" && (
                                    <div className="flex items-center gap-1.5">
                                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/[0.04] border border-white/10 text-zinc-400 text-[11px] font-medium" title="The Zoom cloud recording is copied here automatically when Zoom finishes processing it">
                                        <Clock className="w-3 h-3" /> Waiting for Zoom
                                      </span>
                                      <button
                                        type="button"
                                        disabled={busyId === lc.id}
                                        onClick={() => handleSyncZoomRecording(lc)}
                                        className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-white/10 hover:border-[#facc15]/30 text-zinc-300 hover:text-white text-[11px] font-medium disabled:opacity-50 flex items-center gap-1 transition-all"
                                        title="Force sync immediately from Zoom to S3"
                                      >
                                        <RefreshCw className={`w-3 h-3 ${busyId === lc.id ? "animate-spin" : ""}`} /> Sync Now
                                      </button>
                                    </div>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setRecordingUpload({ target: lc })}
                                    className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-white/10 hover:border-[#facc15]/40 text-zinc-300 hover:text-white text-xs font-medium flex items-center gap-1.5 transition-colors"
                                    title="Upload this class's recording video (when the Zoom recording is missing)"
                                  >
                                    <Upload className="w-3.5 h-3.5 text-[#facc15]" /> Upload video
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={() => openAttendance(lc)}
                                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-white/10 hover:border-white/20 text-zinc-300 hover:text-white text-xs font-medium flex items-center gap-1.5 transition-all shadow-sm"
                              >
                                <UsersIcon className="w-3.5 h-3.5 text-zinc-400" /> Attendance
                              </button>
                              <button
                                type="button"
                                onClick={() => openReportModal(lc)}
                                className={`px-2.5 py-1.5 rounded-lg border text-xs font-medium flex items-center gap-1.5 transition-all shadow-sm ${
                                  lc.has_report
                                    ? lc.report_visible_to_students
                                      ? "bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border-emerald-500/30"
                                      : "bg-purple-500/10 hover:bg-purple-500/20 text-purple-300 border-purple-500/30"
                                    : "bg-[#facc15]/10 hover:bg-[#facc15]/20 text-[#facc15] border-[#facc15]/30 animate-pulse"
                                }`}
                                title={
                                  lc.has_report
                                    ? lc.report_visible_to_students
                                      ? "Class report is shared with batch students (Click to view/edit)"
                                      : "Class report submitted — pending mentor review & share"
                                    : "Teacher post-class report pending (Click to enter details)"
                                }
                              >
                                {lc.has_report ? (
                                  lc.report_visible_to_students ? (
                                    <>
                                      <FileText className="w-3.5 h-3.5 text-emerald-400" />
                                      <span>Report (Shared)</span>
                                    </>
                                  ) : (
                                    <>
                                      <EyeOff className="w-3.5 h-3.5 text-purple-400" />
                                      <span>Report (Mentor Review)</span>
                                    </>
                                  )
                                ) : (
                                  <>
                                    <FileText className="w-3.5 h-3.5 text-[#facc15]" />
                                    <span>Enter Class Report</span>
                                  </>
                                )}
                              </button>
                            </>
                          ) : lc.status === "LIVE" ? (
                            <>
                              {(lc.host_url || lc.meeting_url) && (isFullAdmin ? (
                                <a
                                  href={lc.host_url || lc.meeting_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-3 py-1.5 rounded-lg bg-[#facc15] hover:bg-yellow-400 text-black font-semibold text-xs flex items-center gap-1.5 shadow-sm"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" /> {lc.host_url ? "Enter as Host" : "Enter Class"}
                                </a>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busyId === lc.id}
                                  onClick={() => enterClassAsStaff(lc)}
                                  className="px-3 py-1.5 rounded-lg bg-[#facc15] hover:bg-yellow-400 text-black font-semibold text-xs flex items-center gap-1.5 shadow-sm disabled:opacity-50"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" /> Enter Class
                                </button>
                              ))}
                              <button
                                disabled={busyId === lc.id}
                                onClick={() => endClass(lc)}
                                className="px-3 py-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-400 border border-red-500/30 text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-all"
                                title="End session and automatically sync cloud recording to AWS S3"
                              >
                                <Square className="w-3 h-3 fill-current" /> End & Auto-Sync S3
                              </button>
                              <button
                                onClick={() => openAttendance(lc)}
                                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-300 text-xs font-medium flex items-center gap-1.5 shadow-sm"
                              >
                                <UsersIcon className="w-3.5 h-3.5 text-zinc-400" /> Attendance
                              </button>
                            </>
                          ) : (
                            <>
                              {isFullAdmin && lc.host_url ? (
                                <a
                                  href={lc.host_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-3 py-1.5 rounded-lg bg-[#facc15] hover:bg-yellow-400 text-black font-semibold text-xs flex items-center gap-1.5 transition-all shadow-sm"
                                  title="Launch meeting directly with host privileges"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" /> Start Host (Zoom)
                                </a>
                              ) : isFullAdmin && lc.meeting_provider === "ZOOM" ? (
                                <button
                                  disabled={busyId === lc.id}
                                  onClick={() => regenerateZoom(lc)}
                                  className="px-3 py-1.5 rounded-lg bg-[#facc15]/20 hover:bg-[#facc15]/30 text-[#facc15] border border-[#facc15]/40 text-xs font-semibold disabled:opacity-50 flex items-center gap-1.5"
                                  title="Generate host link with ZAK token"
                                >
                                  Get Host Link
                                </button>
                              ) : null}
                              {lc.meeting_url && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard.writeText(lc.meeting_url);
                                    setBanner("✓ Student join link copied to clipboard!");
                                  }}
                                  className="p-2 rounded-lg bg-zinc-900 border border-white/10 hover:border-white/20 text-zinc-400 hover:text-white text-xs transition-colors"
                                  title="Copy student join link"
                                >
                                  <Copy className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {lc.status === "SCHEDULED" && (
                                <>
                                  <button 
                                    disabled={busyId === lc.id} 
                                    onClick={() => startClass(lc)} 
                                    className="px-2.5 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/25 text-xs font-medium transition-colors"
                                  >
                                    Start Class
                                  </button>
                                  <button 
                                    onClick={() => { setRescheduleTarget(lc); setRescheduleDate(""); setRescheduleTime(""); }} 
                                    className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-300 text-xs font-medium transition-colors"
                                  >
                                    Reschedule
                                  </button>
                                  <button 
                                    onClick={() => { setCancelTarget(lc); setCancelReason(""); setCancelSeries(false); }} 
                                    className="p-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/20 transition-colors"
                                    title="Cancel session"
                                  >
                                    <X className="w-3.5 h-3.5" />
                                  </button>
                                </>
                              )}
                              <button 
                                onClick={() => openAttendance(lc)} 
                                className="px-2.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-white/10 text-zinc-300 text-xs font-medium flex items-center gap-1.5 shadow-sm"
                              >
                                <UsersIcon className="w-3.5 h-3.5 text-zinc-400" /> Attendance
                              </button>
                            </>
                          )}
                          {tab === "history" && currentUser?.is_superuser && (
                            <button
                              type="button"
                              disabled={busyId === lc.id}
                              onClick={() => deleteHistoryClass(lc)}
                              className="p-2 rounded-lg bg-red-500/10 hover:bg-red-500/20 border border-red-500/30 text-red-400 text-xs disabled:opacity-50 transition-colors"
                              title="Delete this class (super admin only, logged)"
                              aria-label="Delete class"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
    </>
  );

  // ---------------- History tab: one clear row per class ----------------
  const historyDateIsFuture = (lc: any) => !!lc.scheduled_start && new Date(lc.scheduled_start).getTime() > Date.now();

  const renderHistoryClassCell = (lc: any) => (
    <div className="min-w-0">
      <div className="flex items-center gap-1.5 flex-wrap">
        <span className="font-semibold text-white text-sm tracking-tight break-words">{lc.title}</span>
        {lc.recurrence_rule && (
          <span title="Part of a recurring series" className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-white/[0.05] border border-white/10 text-zinc-400 text-[10px] font-medium">
            <Repeat className="w-2.5 h-2.5" /> Series
          </span>
        )}
        {lc.status !== "COMPLETED" && (
          <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold rounded-md uppercase tracking-wide ${STATUS_STYLE[lc.status] || "bg-zinc-800 text-zinc-400"}`}>
            {lc.status === "LIVE" && <span className="w-1.5 h-1.5 rounded-full bg-red-400 animate-ping" />}
            {lc.status}
          </span>
        )}
        {lc.status === "COMPLETED" && historyDateIsFuture(lc) && (
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-amber-500/10 border border-amber-500/25 text-amber-400 text-[10px] font-semibold"
            title="This class is marked completed although its date has not come yet. A recording was probably attached to the wrong class in the series."
          >
            <AlertTriangle className="w-2.5 h-2.5" /> Future date
          </span>
        )}
      </div>
      {(lc.course_title || lc.batch_name) && (
        <p className="text-xs text-zinc-400 mt-0.5 break-words">
          {lc.course_title}{lc.course_title && lc.batch_name ? " · " : ""}{lc.batch_name}
        </p>
      )}
    </div>
  );

  const renderHistoryWhen = (lc: any) => {
    const sched = formatScheduledDate(lc.scheduled_start);
    const provider = lc.is_recording_only ? "Uploaded" : lc.meeting_provider === "ZOOM" ? "Zoom" : (PROVIDER_LABEL[lc.meeting_provider] || lc.meeting_provider);
    return (
      <div className="whitespace-nowrap">
        <div className="text-xs font-medium text-zinc-200">{sched.datePart}</div>
        <div className="text-[11px] text-zinc-500 mt-0.5">
          {sched.timePart} · {lc.duration_minutes} min · {provider}
        </div>
        {lc.conducted_minutes != null && (
          <div className="text-[11px] text-emerald-400 mt-0.5" title="Actual Zoom meeting time">Ran {lc.conducted_minutes} min</div>
        )}
      </div>
    );
  };

  const renderHistoryAttendance = (lc: any) => {
    if (lc.is_recording_only) return <span className="text-[11px] text-zinc-500">Recording only</span>;
    const total = lc.attendance_total_count || 0;
    const present = lc.attendance_present_count ?? 0;
    const pct = total ? Math.round((present * 100) / total) : 0;
    return (
      <div className="w-36">
        <button type="button" onClick={() => openAttendance(lc)} className="group w-full text-left" title="View or edit attendance">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-semibold text-zinc-100">
              {present}<span className="font-normal text-zinc-500"> / {total}</span>
            </span>
            <span className="text-[11px] text-zinc-500 group-hover:text-zinc-300 transition-colors">{total ? `${pct}% present` : "No students"}</span>
          </div>
          <div className="mt-1.5 h-1.5 rounded-full bg-white/[0.06] overflow-hidden">
            <div
              className={`h-full rounded-full ${pct >= 75 ? "bg-emerald-400" : pct >= 40 ? "bg-amber-400" : "bg-red-400"}`}
              style={{ width: `${total ? Math.max(pct, present ? 4 : 0) : 0}%` }}
            />
          </div>
          {lc.attendance_avg_duration > 0 && <div className="mt-1 text-[11px] text-zinc-500">Avg {lc.attendance_avg_duration} min</div>}
        </button>
        {lc.unmatched_count > 0 && (
          <button
            type="button"
            onClick={() => openAttendance(lc)}
            className="mt-1.5 text-[11px] font-medium text-amber-400 hover:text-amber-300"
            title="People who joined on Zoom but could not be matched to a student. Open attendance to link them."
          >
            {lc.unmatched_count} Zoom joiner{lc.unmatched_count > 1 ? "s" : ""} to identify
          </button>
        )}
      </div>
    );
  };

  const renderHistoryRecording = (lc: any) => {
    if (lc.recording_url) {
      return (
        <button
          type="button"
          onClick={() => setWatchTarget(lc)}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/25 text-emerald-400 text-xs font-semibold transition-colors"
          title="Watch the recording"
        >
          <Play className="w-3 h-3 fill-current" /> Watch
        </button>
      );
    }
    if (lc.meeting_provider === "ZOOM" && !lc.is_recording_only) {
      const recent = !!lc.scheduled_start && Date.now() - new Date(lc.scheduled_start).getTime() < 3 * 24 * 60 * 60 * 1000;
      return (
        <div className="flex flex-col items-start gap-1">
          {recent ? (
            <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400" title="The Zoom cloud recording is copied here automatically when Zoom finishes processing it">
              <Clock className="w-3 h-3" /> Waiting for Zoom
            </span>
          ) : (
            <span className="text-[11px] font-medium text-zinc-500" title="No recording was found for this class">No recording</span>
          )}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={busyId === lc.id}
              onClick={() => handleSyncZoomRecording(lc)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#facc15] hover:underline disabled:opacity-50"
              title="Fetch the recording from Zoom now"
            >
              <RefreshCw className={`w-3 h-3 ${busyId === lc.id ? "animate-spin" : ""}`} /> Sync now
            </button>
            <span className="text-zinc-700">·</span>
            <button type="button" onClick={() => setRecordingUpload({ target: lc })} className="text-[11px] font-medium text-zinc-400 hover:text-white">
              Upload video
            </button>
          </div>
        </div>
      );
    }
    return (
      <button
        type="button"
        onClick={() => setRecordingUpload({ target: lc })}
        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-dashed border-white/15 hover:border-[#facc15]/50 text-zinc-400 hover:text-white text-xs font-medium transition-colors"
        title="Upload this class's recording video"
      >
        <Upload className="w-3 h-3" /> Upload video
      </button>
    );
  };

  const renderHistoryReport = (lc: any) => {
    const [label, cls, Icon, tip] = lc.has_report
      ? lc.report_visible_to_students
        ? ["Shared", "bg-emerald-500/10 border-emerald-500/25 text-emerald-400 hover:bg-emerald-500/20", FileText, "Class report is shared with the batch's students (click to view or edit)"]
        : ["In review", "bg-purple-500/10 border-purple-500/25 text-purple-300 hover:bg-purple-500/20", EyeOff, "Report submitted, waiting for the mentor to review and share it"]
      : ["Add report", "bg-transparent border-white/15 text-zinc-300 hover:border-[#facc15]/50 hover:text-white", Plus, "No class report yet (click to add one)"];
    return (
      <button
        type="button"
        onClick={() => openReportModal(lc)}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${cls}`}
        title={tip as string}
      >
        <Icon className="w-3 h-3" /> {label as string}
      </button>
    );
  };

  const renderHistoryMenuButton = (lc: any) => (
    <button
      type="button"
      onClick={(e) => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        setHistoryMenu((cur) => (cur?.lc.id === lc.id ? null : { lc, top: r.bottom + 6, right: window.innerWidth - r.right }));
      }}
      className={`p-1.5 rounded-lg border transition-colors ${historyMenu?.lc.id === lc.id ? "bg-white/10 border-white/20 text-white" : "border-transparent text-zinc-400 hover:text-white hover:bg-white/[0.06]"}`}
      aria-label={`More actions for ${lc.title}`}
      aria-haspopup="menu"
      aria-expanded={historyMenu?.lc.id === lc.id}
    >
      <MoreHorizontal className="w-4 h-4" />
    </button>
  );

  const renderHistoryMenu = () => {
    if (!historyMenu) return null;
    const lc = historyMenu.lc;
    const item = "w-full flex items-center gap-2.5 px-3 py-2 text-left text-xs text-zinc-300 hover:bg-white/[0.06] hover:text-white transition-colors disabled:opacity-50";
    const run = (fn: () => void) => () => { setHistoryMenu(null); fn(); };
    return (
      <>
        <div className="fixed inset-0 z-[60]" onClick={() => setHistoryMenu(null)} aria-hidden="true" />
        <div
          role="menu"
          className="fixed z-[61] w-56 py-1.5 rounded-xl bg-[#18181b] border border-white/10 shadow-2xl shadow-black/50"
          style={{ top: Math.min(historyMenu.top, window.innerHeight - 320), right: historyMenu.right }}
        >
          {lc.recording_url && (
            <>
              <button role="menuitem" className={item} onClick={run(() => setWatchTarget(lc))}><Play className="w-3.5 h-3.5" /> Watch recording</button>
              <button role="menuitem" className={item} onClick={run(() => { navigator.clipboard.writeText(lc.recording_url); setBanner("✓ Recording link copied."); })}><Copy className="w-3.5 h-3.5" /> Copy recording link</button>
              <button role="menuitem" className={item} onClick={run(() => { setRecordingTarget(lc); setRecordingUrl(lc.recording_url || ""); })}><Pencil className="w-3.5 h-3.5" /> Edit recording link</button>
            </>
          )}
          {lc.meeting_provider === "ZOOM" && !lc.is_recording_only && (
            <button role="menuitem" className={item} disabled={busyId === lc.id} onClick={run(() => handleSyncZoomRecording(lc))}><CloudDownload className="w-3.5 h-3.5" /> Sync recording from Zoom</button>
          )}
          <button role="menuitem" className={item} onClick={run(() => setRecordingUpload({ target: lc }))}><Upload className="w-3.5 h-3.5" /> {lc.recording_url ? "Replace with uploaded video" : "Upload video"}</button>
          <div className="my-1 border-t border-white/[0.06]" />
          {!lc.is_recording_only && (
            <button role="menuitem" className={item} onClick={run(() => openAttendance(lc))}><UsersIcon className="w-3.5 h-3.5" /> Attendance</button>
          )}
          <button role="menuitem" className={item} onClick={run(() => openReportModal(lc))}><FileText className="w-3.5 h-3.5" /> Class report</button>
          {currentUser?.is_superuser && (
            <>
              <div className="my-1 border-t border-white/[0.06]" />
              <button role="menuitem" className="w-full flex items-center gap-2.5 px-3 py-2 text-left text-xs text-red-400 hover:bg-red-500/10 hover:text-red-300 transition-colors disabled:opacity-50" disabled={busyId === lc.id} onClick={run(() => deleteHistoryClass(lc))}>
                <Trash2 className="w-3.5 h-3.5" /> Delete class
              </button>
            </>
          )}
        </div>
      </>
    );
  };

  const renderHistoryList = () => (
    <>
      {/* Phones and tablets: cards */}
      <div className="xl:hidden divide-y divide-white/[0.06]">
        {safeClasses.map((lc: any) => (
          <div key={lc.id} className="p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1.5">
                {renderHistoryClassCell(lc)}
                {renderHistoryWhen(lc)}
              </div>
              {renderHistoryMenuButton(lc)}
            </div>
            <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
              {renderHistoryAttendance(lc)}
              {renderHistoryRecording(lc)}
              {renderHistoryReport(lc)}
            </div>
          </div>
        ))}
      </div>
      {/* Wide screens: table */}
      <div className="hidden xl:block overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-white/[0.08] text-zinc-500 text-[11px] font-medium">
              <th className="px-4 py-3 font-medium">Class</th>
              <th className="px-4 py-3 font-medium">Date &amp; time</th>
              <th className="px-4 py-3 font-medium">Attendance</th>
              <th className="px-4 py-3 font-medium">Recording</th>
              <th className="px-4 py-3 font-medium">Class report</th>
              <th className="px-4 py-3 w-12"><span className="sr-only">More actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.06] text-zinc-300">
            {safeClasses.map((lc: any) => (
              <tr key={lc.id} className="hover:bg-white/[0.02] transition-colors align-top">
                <td className="px-4 py-4 max-w-xs">{renderHistoryClassCell(lc)}</td>
                <td className="px-4 py-4">{renderHistoryWhen(lc)}</td>
                <td className="px-4 py-4">{renderHistoryAttendance(lc)}</td>
                <td className="px-4 py-4">{renderHistoryRecording(lc)}</td>
                <td className="px-4 py-4">{renderHistoryReport(lc)}</td>
                <td className="px-4 py-4 text-right">{renderHistoryMenuButton(lc)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );

  const historyTotalPages = Math.max(1, Math.ceil((historyCount || 0) / historyPageSize));

  const renderHistoryPager = () => {
    const total = historyCount || 0;
    const page = Math.min(historyPage, historyTotalPages);
    const first = total ? (page - 1) * historyPageSize + 1 : 0;
    const last = Math.min(page * historyPageSize, total);
    const btn = "rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-white/5";
    return (
      <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-5 py-3.5 border-t border-white/10 bg-[#121216] text-xs text-zinc-400">
        <div className="flex items-center gap-3 flex-wrap">
          <span data-testid="history-range">
            Showing <span className="text-white font-semibold">{first.toLocaleString("en-IN")}</span> to{" "}
            <span className="text-white font-semibold">{last.toLocaleString("en-IN")}</span> of{" "}
            <span className="text-white font-semibold">{total.toLocaleString("en-IN")}</span> classes
          </span>
          <label className="flex items-center gap-1.5">
            <span className="text-zinc-500">Rows:</span>
            <select
              value={historyPageSize}
              onChange={(e) => {
                setHistoryPageSize(Number(e.target.value));
                setHistoryPage(1);
              }}
              className="bg-black border border-white/10 rounded-lg px-2 py-1 text-white text-xs focus:outline-none focus:border-[#facc15]"
            >
              {[10, 20, 50, 100].map((sz) => (
                <option key={sz} value={sz}>{sz} / page</option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex items-center gap-1">
          <button type="button" disabled={page <= 1} onClick={() => setHistoryPage(1)} className={`p-1.5 ${btn}`} title="First page">
            <ChevronsLeft className="w-3.5 h-3.5" />
          </button>
          <button type="button" disabled={page <= 1} onClick={() => setHistoryPage(page - 1)} className={`px-2.5 py-1.5 flex items-center gap-1 font-medium ${btn}`}>
            <ChevronLeft className="w-3.5 h-3.5" /> Prev
          </button>
          {buildPageItems(page, historyTotalPages).map((item, idx) =>
            item === "ellipsis" ? (
              <span key={`e-${idx}`} className="px-2 text-zinc-600 select-none">…</span>
            ) : (
              <button
                type="button"
                key={item}
                onClick={() => setHistoryPage(item)}
                aria-current={item === page ? "page" : undefined}
                className={`min-w-[30px] h-[30px] px-2 rounded-lg font-bold transition-all border ${
                  item === page ? "bg-[#facc15] text-black border-[#facc15] shadow-sm shadow-[#facc15]/20" : "bg-white/5 hover:bg-white/10 text-zinc-300 border-white/5"
                }`}
              >
                {item}
              </button>
            )
          )}
          <button type="button" disabled={page >= historyTotalPages} onClick={() => setHistoryPage(page + 1)} className={`px-2.5 py-1.5 flex items-center gap-1 font-medium ${btn}`}>
            Next <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button type="button" disabled={page >= historyTotalPages} onClick={() => setHistoryPage(historyTotalPages)} className={`p-1.5 ${btn}`} title="Last page">
            <ChevronsRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  // History tab: filters on top; the list keeps showing (dimmed) while a new page loads.
  const renderHistoryPanel = () => {
    const filtered = activeFilterCount(historyFilters) > 0;
    return (
      <>
        <ClassHistoryFilterBar
          value={historyFilters}
          onChange={updateHistoryFilters}
          batches={safeBatches}
          total={historyCount}
          loading={loading}
        />
        {error ? (
          <div className="text-center py-16 text-sm space-y-3">
            <p className="text-red-400">{error}</p>
            <button type="button" onClick={() => fetchClasses()} className="px-3.5 py-1.5 bg-white/10 hover:bg-white/15 text-white rounded-lg text-xs font-semibold transition-colors">
              Try again
            </button>
          </div>
        ) : loading && safeClasses.length === 0 ? (
          <div className="text-center py-20 text-zinc-500 text-sm">Loading classes…</div>
        ) : safeClasses.length === 0 ? (
          <div className="text-center py-16 text-zinc-500 text-xs space-y-3">
            <p>{filtered ? "No completed classes match these filters." : "No completed classes yet."}</p>
            {filtered && (
              <button
                type="button"
                onClick={() => updateHistoryFilters({ ...EMPTY_ADMIN_HISTORY_FILTERS, sort: historyFilters.sort })}
                className="px-3.5 py-1.5 bg-white/10 hover:bg-white/15 text-white rounded-lg font-semibold transition-colors"
              >
                Clear all filters
              </button>
            )}
          </div>
        ) : (
          <>
            <div className={`transition-opacity ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
              {renderHistoryList()}
            </div>
            {renderHistoryPager()}
          </>
        )}
      </>
    );
  };

  const renderBatchActions = (b: any) => (
    <>
                        <div className="flex items-center justify-end gap-2 flex-wrap">
                          <button
                            onClick={() => openEditBatch(b)}
                            className="px-2.5 py-1.5 rounded-lg bg-white/10 text-white text-[10px] font-bold hover:bg-white/15 border border-white/10 transition-colors flex items-center gap-1"
                            title="Manage Batch Mentor & Students"
                          >
                            <UsersIcon className="w-3 h-3" /> Manage Students
                          </button>
                          <button
                            onClick={() => openScheduleForBatch(b)}
                            className="px-2.5 py-1.5 rounded-lg bg-[#facc15] text-black text-[10px] font-bold hover:bg-yellow-400 transition-colors flex items-center gap-1 shadow-sm"
                          >
                            <Plus className="w-3 h-3 stroke-[2.5]" /> Schedule Class
                          </button>
                          <button
                            onClick={() => handleDeleteBatch(b.id)}
                            className="p-1.5 rounded-lg bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500/20 text-[10px] font-bold transition-colors"
                            title="Delete Batch"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
    </>
  );

  return (
    <div className="max-w-6xl mx-auto pb-20">
      {/* Header Bar */}
      <div className="flex items-center justify-between mb-8 flex-wrap gap-4 pb-6 border-b border-white/[0.08]">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-2xl bg-[#facc15]/10 border border-[#facc15]/20 flex items-center justify-center text-[#facc15] shadow-sm">
            <Video className="w-5 h-5 stroke-[2.2]" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-white tracking-tight">Live Classes</h1>
            <p className="text-xs text-zinc-400 mt-0.5">Manage live sessions, track student attendance, and automatically sync recordings to S3</p>
          </div>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <button
            onClick={openCreateBatch}
            disabled={!currentUser} 
            className="px-3.5 py-2 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 hover:text-white font-semibold rounded-xl transition-all flex items-center gap-2 text-xs border border-white/10 hover:border-white/20 disabled:opacity-50 shadow-sm"
          >
            <UsersIcon className="w-3.5 h-3.5 text-[#facc15]" /> 
            <span>Create Batch</span>
          </button>
          <button 
            onClick={openSchedule} 
            disabled={!currentUser} 
            className="px-4 py-2 bg-[#facc15] hover:bg-yellow-400 text-black font-semibold text-xs rounded-xl transition-all flex items-center gap-1.5 shadow-sm hover:shadow-yellow-500/20 disabled:opacity-50"
          >
            <Plus className="w-4 h-4 stroke-[2.5]" /> 
            <span>Schedule Class</span>
          </button>
        </div>
      </div>

      {banner && (
        <div className="mb-5 px-4 py-3 bg-zinc-900/90 border border-[#facc15]/30 rounded-xl text-zinc-200 text-xs font-medium flex items-center justify-between shadow-lg shadow-black/40">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#facc15] shrink-0" />
            <span>{banner}</span>
          </div>
          <button onClick={() => setBanner("")} className="text-zinc-400 hover:text-white p-1 rounded-lg hover:bg-white/5 transition-colors">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Tabs and View Switcher */}
      <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
        <div className="flex gap-1.5 p-1 bg-[#0e0e12] border border-white/10 rounded-xl max-w-full overflow-x-auto shadow-inner">
          {(["upcoming", "history", "cancelled", "batches", ...(isFullAdmin ? (["settings"] as const) : [])] as const).map((t) => (
            <button
              key={t}
              onClick={() => {
                setTab(t);
                if (t === "settings") {
                  fetchGlobalAttendanceSettings();
                }
              }}
              className={`px-4 py-2 rounded-lg text-xs font-semibold transition-all capitalize flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                tab === t 
                  ? "bg-[#facc15] text-black shadow-sm" 
                  : "text-zinc-400 hover:text-white hover:bg-white/5"
              }`}
            >
              {t === "settings" && <Sliders className="w-3.5 h-3.5" />}
              {t === "batches" ? `Batches (${safeBatches.length})` : t === "settings" ? "Attendance Settings" : t === "upcoming" ? "Today & Upcoming" : t}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
        {view === "list" && tab !== "settings" && !(tab === "history" && historySource === "historical") && (
          <button
            type="button"
            onClick={() => {
              fetchClasses();
              if (tab === "history") autoSyncPending();
            }}
            disabled={loading}
            className="px-3 py-2 rounded-xl bg-[#0e0e12] border border-white/10 hover:border-white/20 text-zinc-300 hover:text-white text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-60"
            title="Load the latest classes"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        )}
        <div className="flex gap-1.5 p-1 bg-[#0e0e12] border border-white/10 rounded-xl w-max shadow-inner">
          <button
            onClick={() => setView("list")}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${view === "list" ? "bg-white/10 text-white shadow-sm" : "text-zinc-500 hover:text-zinc-300"}`}
          >
            <ListIcon className="w-3.5 h-3.5" /> List
          </button>
          <button
            onClick={() => setView("calendar")}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${view === "calendar" ? "bg-white/10 text-white shadow-sm" : "text-zinc-500 hover:text-zinc-300"}`}
          >
            <CalendarIcon className="w-3.5 h-3.5" /> Calendar
          </button>
        </div>
        </div>
      </div>

      {tab === "history" && (
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <div className="flex gap-1.5 p-1 bg-[#0e0e12] border border-white/10 rounded-xl w-max" role="tablist" aria-label="History source">
          {([["live", "Live class history"], ["historical", "Historical recordings"]] as const).map(([key, label]) => (
            <button
              key={key}
              role="tab"
              aria-selected={historySource === key}
              onClick={() => setHistorySource(key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${historySource === key ? "bg-white/10 text-white shadow-sm" : "text-zinc-500 hover:text-zinc-300"}`}
            >
              {label}
            </button>
          ))}
        </div>
          <button
            type="button"
            onClick={() => setRecordingUpload({ target: null })}
            className="px-3.5 py-2 rounded-xl bg-[#facc15] hover:bg-yellow-400 text-black text-xs font-bold flex items-center gap-1.5 shadow-sm"
            title="Upload a class video when its Zoom recording is missing"
          >
            <Upload className="w-3.5 h-3.5" /> Upload recording
          </button>
        </div>
      )}

      {tab === "history" && historySource === "historical" ? (
        <div className="bg-[#0e0e12] border border-white/10 rounded-2xl overflow-hidden shadow-xl">
          <HistoricalRecordingsPanel />
        </div>
      ) : view === "calendar" ? (
        <MonthCalendar classes={Array.isArray(calendarClasses) ? calendarClasses : []} />
      ) : (
        <div className="bg-[#0e0e12] border border-white/10 rounded-2xl overflow-hidden shadow-xl">
          {tab === "batches" ? (
            loading ? (
              <div className="text-center py-20 text-zinc-500 text-sm">Loading batches...</div>
            ) : safeBatches.length === 0 ? (
              <div className="text-center py-20 text-zinc-500 text-sm space-y-2">
                <p>No batches created yet.</p>
                <button onClick={openCreateBatch} className="px-4 py-2 bg-[#facc15] text-black font-bold text-xs rounded-xl hover:bg-yellow-400 shadow-sm">
                  + Create Your First Batch
                </button>
              </div>
            ) : (
              <>
              {/* Batches Search & Filter Bar */}
              <div className="p-4 bg-[#121216] border-b border-white/[0.08] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="relative flex-1 max-w-md">
                  <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={batchSearch}
                    onChange={(e) => {
                      setBatchSearch(e.target.value);
                      setBatchesPage(1);
                    }}
                    placeholder="Search batches by course, mentor, or instructor..."
                    className="w-full pl-9 pr-8 py-2 bg-black border border-white/10 rounded-xl text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#facc15]"
                  />
                  {batchSearch && (
                    <button
                      type="button"
                      onClick={() => {
                        setBatchSearch("");
                        setBatchesPage(1);
                      }}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                      title="Clear search"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <select
                    value={batchMentorFilter}
                    onChange={(e) => {
                      setBatchMentorFilter(e.target.value);
                      setBatchesPage(1);
                    }}
                    className="bg-black border border-white/10 rounded-xl px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-[#facc15]"
                  >
                    <option value="ALL">All Mentors</option>
                    <option value="ASSIGNED">Assigned to Mentor</option>
                    <option value="UNASSIGNED">Unassigned Mentor</option>
                    {uniqueBatchMentors.map((m) => (
                      <option key={m} value={m}>
                        Mentor: {m}
                      </option>
                    ))}
                  </select>

                  <select
                    value={batchInstructorFilter}
                    onChange={(e) => {
                      setBatchInstructorFilter(e.target.value);
                      setBatchesPage(1);
                    }}
                    className="bg-black border border-white/10 rounded-xl px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-[#facc15]"
                  >
                    <option value="ALL">All Instructors</option>
                    <option value="UNASSIGNED">Unassigned Instructor</option>
                    {uniqueBatchInstructors.map((inst) => (
                      <option key={inst} value={inst}>
                        Instructor: {inst}
                      </option>
                    ))}
                  </select>

                  <select
                    value={batchTypeFilter}
                    onChange={(e) => {
                      setBatchTypeFilter(e.target.value);
                      setBatchesPage(1);
                    }}
                    className="bg-black border border-white/10 rounded-xl px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-[#facc15]"
                  >
                    <option value="ALL">All Batch Types</option>
                    <option value="GROUP">Group</option>
                    <option value="ONE_TO_ONE">1-on-1</option>
                  </select>

                  {(batchSearch || batchMentorFilter !== "ALL" || batchInstructorFilter !== "ALL" || batchTypeFilter !== "ALL") && (
                    <button
                      type="button"
                      onClick={() => {
                        setBatchSearch("");
                        setBatchMentorFilter("ALL");
                        setBatchInstructorFilter("ALL");
                        setBatchTypeFilter("ALL");
                        setBatchesPage(1);
                      }}
                      className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 hover:text-white border border-white/10 text-xs font-semibold transition-colors flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" /> Reset
                    </button>
                  )}
                </div>
              </div>

              {filteredBatches.length === 0 ? (
                <div className="text-center py-16 text-zinc-500 text-xs space-y-2">
                  <p>No batches match your search or filter criteria.</p>
                  <button
                    type="button"
                    onClick={() => {
                      setBatchSearch("");
                      setBatchMentorFilter("ALL");
                      setBatchInstructorFilter("ALL");
                      setBatchTypeFilter("ALL");
                      setBatchesPage(1);
                    }}
                    className="px-3.5 py-1.5 bg-white/10 hover:bg-white/15 text-white rounded-lg font-semibold transition-colors"
                  >
                    Clear Filters
                  </button>
                </div>
              ) : (
              <>
              {/* Course headings, each with its batches as independent rows; a batch's own students and classes open under it. */}
              <BatchGroupList
                groups={paginatedBatchGroups}
                fetcher={authedFetch}
                refreshToken={batches}
                totalBatchesByCourse={totalBatchesByCourse}
                onOpenBatch={(b) => setDetailsBatch(b)}
                renderBatchActions={renderBatchActions}
                renderClassStatus={renderClassStatus}
                renderClassActions={renderClassActions}
              />
              <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-5 py-3.5 border-t border-white/10 bg-[#121216] text-xs text-zinc-400">
                <div className="flex items-center gap-3 flex-wrap">
                  <span>
                    Showing{" "}
                    <span className="text-white font-semibold">
                      {(safeBatchesPage - 1) * batchesPageSize + 1}
                    </span>{" "}
                    to{" "}
                    <span className="text-white font-semibold">
                      {Math.min(safeBatchesPage * batchesPageSize, batchGroups.length)}
                    </span>{" "}
                    of <span className="text-white font-semibold">{batchGroups.length}</span> {batchGroups.length === 1 ? "course" : "courses"}
                    <span className="text-zinc-500">
                      {" "}({filteredBatches.length} {filteredBatches.length === 1 ? "batch" : "batches"}
                      {filteredBatches.length !== safeBatches.length ? `, filtered from ${safeBatches.length}` : ""})
                    </span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span className="text-zinc-500">Rows:</span>
                    <select
                      value={batchesPageSize}
                      onChange={(e) => {
                        setBatchesPageSize(Number(e.target.value));
                        setBatchesPage(1);
                      }}
                      className="bg-black border border-white/10 rounded-lg px-2 py-1 text-white text-xs focus:outline-none focus:border-[#facc15]"
                    >
                      {[10, 20, 50].map((sz) => (
                        <option key={sz} value={sz}>
                          {sz} / page
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={safeBatchesPage <= 1}
                    onClick={() => setBatchesPage(1)}
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-white/5"
                    title="First Page"
                  >
                    <ChevronsLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={safeBatchesPage <= 1}
                    onClick={() => setBatchesPage(Math.max(1, safeBatchesPage - 1))}
                    className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-white/5 flex items-center gap-1 font-medium"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" /> Prev
                  </button>
                  {buildPageItems(safeBatchesPage, batchesTotalPages).map((item, idx) =>
                    item === "ellipsis" ? (
                      <span key={`e-${idx}`} className="px-2 text-zinc-600 select-none">
                        …
                      </span>
                    ) : (
                      <button
                        type="button"
                        key={item}
                        onClick={() => setBatchesPage(item)}
                        className={`min-w-[30px] h-[30px] px-2 rounded-lg font-bold transition-all border ${
                          item === safeBatchesPage
                            ? "bg-[#facc15] text-black border-[#facc15] shadow-sm shadow-[#facc15]/20"
                            : "bg-white/5 hover:bg-white/10 text-zinc-300 border-white/5"
                        }`}
                      >
                        {item}
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    disabled={safeBatchesPage >= batchesTotalPages}
                    onClick={() => setBatchesPage(Math.min(batchesTotalPages, safeBatchesPage + 1))}
                    className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-white/5 flex items-center gap-1 font-medium"
                  >
                    Next <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={safeBatchesPage >= batchesTotalPages}
                    onClick={() => setBatchesPage(batchesTotalPages)}
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-white/5"
                    title="Last Page"
                  >
                    <ChevronsRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              </>
              )}
              </>
            )
          ) : tab === "settings" && isFullAdmin ? (
            <div className="p-6 space-y-6">
              {/* Header */}
              <div className="flex items-center justify-between pb-4 border-b border-white/10">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Sliders className="w-5 h-5 text-[#facc15]" />
                    Zoom Attendance Percentage Settings
                  </h2>
                  <p className="text-xs text-zinc-400 mt-1">
                    Configure minimum attendance percentage thresholds. Thresholds calculate suggested attendance statuses (PRESENT, LATE, ABSENT) while preserving full administrator manual marking authority.
                  </p>
                </div>
              </div>

              {/* Card 1: Global Policy */}
              <div className="bg-[#141419] border border-white/10 rounded-xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <h3 className="text-sm font-bold text-white flex items-center gap-2">
                      <Percent className="w-4 h-4 text-emerald-400" />
                      Global Default Minimum Attendance Threshold
                    </h3>
                    <p className="text-xs text-zinc-400 mt-1 max-w-xl">
                      Standard threshold applied to all live classes. A student whose aggregated Zoom attendance duration meets or exceeds this percentage of scheduled class duration is suggested as <strong className="text-green-400 font-semibold">PRESENT</strong>.
                    </p>
                    {globalAttendanceConfig?.updated_at && (
                      <p className="text-[11px] text-zinc-500 mt-2 font-mono">
                        Last updated: {new Date(globalAttendanceConfig.updated_at).toLocaleString()} {globalAttendanceConfig.updated_by_name ? `by ${globalAttendanceConfig.updated_by_name}` : ""}
                      </p>
                    )}
                  </div>

                  <form onSubmit={handleSaveGlobalAttendanceSettings} className="flex items-center gap-3">
                    <div className="relative">
                      <input
                        type="number"
                        min="1"
                        max="100"
                        value={globalAttendanceInput}
                        onChange={(e) => setGlobalAttendanceInput(e.target.value)}
                        className="w-24 px-3 py-2 bg-black border border-white/10 rounded-xl text-white font-mono font-bold text-sm text-center focus:outline-none focus:border-[#facc15]"
                        placeholder="75"
                        required
                      />
                      <span className="absolute right-3 top-2.5 text-zinc-500 text-xs font-bold">%</span>
                    </div>
                    <label className="flex items-center gap-2 text-[11px] text-zinc-400" title="0 = off. Students who reach the threshold but first joined more than this many minutes after the class started are marked LATE.">
                      Late after
                      <input
                        type="number"
                        min="0"
                        max="240"
                        value={lateAfterInput}
                        onChange={(e) => setLateAfterInput(e.target.value)}
                        className="w-16 px-2 py-2 bg-black border border-white/10 rounded-xl text-white font-mono font-bold text-sm text-center focus:outline-none focus:border-[#facc15]"
                        aria-label="Late after minutes (0 = off)"
                      />
                      min
                    </label>
                    <label className="flex items-center gap-2 text-[11px] text-zinc-400" title="How long to wait after the Zoom meeting ends before attendance is finalized. Students with no verified Zoom attendance are then marked ABSENT.">
                      Finalize after
                      <input
                        type="number"
                        min="0"
                        max="1440"
                        value={finalizeAfterInput}
                        onChange={(e) => setFinalizeAfterInput(e.target.value)}
                        className="w-16 px-2 py-2 bg-black border border-white/10 rounded-xl text-white font-mono font-bold text-sm text-center focus:outline-none focus:border-[#facc15]"
                        aria-label="Finalize after minutes"
                      />
                      min
                    </label>
                    <button
                      type="submit"
                      disabled={globalAttendanceSaving}
                      className="px-4 py-2 bg-[#facc15] text-black font-bold text-xs rounded-xl hover:bg-yellow-400 transition-colors disabled:opacity-50 flex items-center gap-1.5 shadow-sm"
                    >
                      {globalAttendanceSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                      Save Policy
                    </button>
                  </form>
                </div>

                {globalAttendanceMsg && (
                  <div
                    className={`p-3 rounded-lg text-xs flex items-center gap-2 ${
                      globalAttendanceMsg.type === "success"
                        ? "bg-green-500/10 border border-green-500/20 text-green-300"
                        : "bg-red-500/10 border border-red-500/20 text-red-300"
                    }`}
                  >
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{globalAttendanceMsg.text}</span>
                  </div>
                )}

                {/* Calculation Formula Reference */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-white/5 text-[11px] text-zinc-400">
                  <div className="p-3 bg-black/40 rounded-lg border border-white/5 space-y-1">
                    <span className="font-semibold text-white block">Formula</span>
                    <p className="font-mono text-zinc-300">(Aggregated Zoom Duration / Scheduled Duration) × 100</p>
                  </div>
                  <div className="p-3 bg-black/40 rounded-lg border border-white/5 space-y-1">
                    <span className="font-semibold text-white block">Status Evaluation</span>
                    <p className="text-zinc-300">
                      <span className="text-green-400 font-semibold">≥ Threshold</span>: PRESENT{Number(lateAfterInput) > 0 ? <> (<span className="text-yellow-400 font-semibold">LATE</span> if first joined more than {lateAfterInput} min after the class started)</> : null} · <span className="text-red-400 font-semibold">Below threshold or did not join</span>: ABSENT, set {finalizeAfterInput || 0} min after the meeting ends once the full Zoom report is processed (excused and admin-edited records are never changed)
                    </p>
                  </div>
                  <div className="p-3 bg-black/40 rounded-lg border border-white/5 space-y-1">
                    <span className="font-semibold text-white block">Authority Invariant</span>
                    <p className="text-zinc-300">Suggestions are visual recommendations. Administrator maintains 100% final authority.</p>
                  </div>
                </div>
              </div>

            </div>
          ) : tab === "history" ? (
            renderHistoryPanel()
          ) : loading && safeClasses.length === 0 ? (
            <div className="text-center py-20 text-zinc-500 text-sm">Loading live classes...</div>
          ) : error ? (
            <div className="text-center py-20 text-red-400 text-sm">{error}</div>
          ) : safeClasses.length === 0 ? (
            <div className="text-center py-20 text-zinc-500 text-sm">No {tab} live classes found.</div>
          ) : (
            <>
            {/* Live Classes Search & Filter Bar */}
            <div className="p-4 bg-[#121216] border-b border-white/[0.08] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="relative flex-1 max-w-md">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={classSearch}
                  onChange={(e) => {
                    setClassSearch(e.target.value);
                    setClassesPage(1);
                  }}
                  placeholder={`Search ${tab} classes by title, course, or batch...`}
                  className="w-full pl-9 pr-8 py-2 bg-black border border-white/10 rounded-xl text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#facc15]"
                />
                {classSearch && (
                  <button
                    type="button"
                    onClick={() => {
                      setClassSearch("");
                      setClassesPage(1);
                    }}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                    title="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={classProviderFilter}
                  onChange={(e) => {
                    setClassProviderFilter(e.target.value);
                    setClassesPage(1);
                  }}
                  className="bg-black border border-white/10 rounded-xl px-3 py-2 text-xs text-zinc-200 focus:outline-none focus:border-[#facc15]"
                >
                  <option value="ALL">All Providers</option>
                  <option value="ZOOM">Zoom</option>
                  <option value="GOOGLE_MEET">Google Meet</option>
                  <option value="TEAMS">Microsoft Teams</option>
                  <option value="OTHER">Other</option>
                </select>

                {(classSearch || classProviderFilter !== "ALL") && (
                  <button
                    type="button"
                    onClick={() => {
                      setClassSearch("");
                      setClassProviderFilter("ALL");
                      setClassesPage(1);
                    }}
                    className="px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-zinc-300 hover:text-white border border-white/10 text-xs font-semibold transition-colors flex items-center gap-1"
                  >
                    <X className="w-3.5 h-3.5" /> Reset
                  </button>
                )}
              </div>
            </div>

            {filteredClasses.length === 0 ? (
              <div className="text-center py-16 text-zinc-500 text-xs space-y-2">
                <p>No live classes match your search or filter criteria.</p>
                <button
                  type="button"
                  onClick={() => {
                    setClassSearch("");
                    setClassProviderFilter("ALL");
                    setClassesPage(1);
                  }}
                  className="px-3.5 py-1.5 bg-white/10 hover:bg-white/15 text-white rounded-lg font-semibold transition-colors"
                >
                  Clear Filters
                </button>
              </div>
            ) : (
            <>
            {/* Below lg (tablets) Duration/Provider fold into the Scheduled cell so the
                Actions column keeps its room; the wrapper scrolls instead of clipping. */}
            <div className="xl:hidden divide-y divide-white/[0.06]">
              {paginatedClasses.map((lc) => {
                const sched = formatScheduledDate(lc.scheduled_start);
                return (
                  <div key={lc.id} className="p-4 space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-semibold text-white text-sm tracking-tight break-words">{lc.title}</span>
                          {lc.recurrence_rule && (
                            <span title="Part of a recurring series" className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#facc15]/10 border border-[#facc15]/20 text-[#facc15] text-[10px] font-medium">
                              <Repeat className="w-2.5 h-2.5" /> Series
                            </span>
                          )}
                        </div>
                        {(lc.course_title || lc.batch_name) && (
                          <p className="text-xs text-zinc-400 mt-0.5 break-words">
                            {lc.course_title}{lc.course_title && lc.batch_name ? " · " : ""}{lc.batch_name}
                          </p>
                        )}
                        <p className="text-[11px] text-zinc-500 mt-1 flex items-center gap-1 flex-wrap">
                          <span className="text-zinc-300">{sched.datePart}</span>
                          <span className="font-mono">{sched.timePart}</span>
                          <span className="text-zinc-600">·</span>
                          <Clock className="w-3 h-3" /> {lc.duration_minutes} min {lc.conducted_minutes != null && <span className="text-emerald-400" title="Actual Zoom meeting time">(Zoom {lc.conducted_minutes} min)</span>}
                          <span className="text-zinc-600">·</span>
                          {lc.is_recording_only ? "Uploaded recording" : lc.meeting_provider === "ZOOM" ? "Zoom" : (PROVIDER_LABEL[lc.meeting_provider] || lc.meeting_provider)}
                        </p>
                      </div>
                      <div className="shrink-0">{renderClassStatus(lc)}</div>
                    </div>
                    <div className="[&>div]:justify-start">{renderClassActions(lc)}</div>
                  </div>
                );
              })}
            </div>
            <div className="hidden xl:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-[#141419] border-b border-white/[0.08] text-zinc-400 uppercase tracking-wider text-[11px]">
                  <th className="p-3 lg:p-4 font-semibold">Title & Course</th>
                  <th className="p-3 lg:p-4 font-semibold">Scheduled</th>
                  <th className="p-4 font-semibold hidden 2xl:table-cell">Duration</th>
                  <th className="p-4 font-semibold hidden 2xl:table-cell">Provider</th>
                  <th className="p-3 lg:p-4 font-semibold text-center">Status / Attendance</th>
                  <th className="p-3 lg:p-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06] text-zinc-300">
                {paginatedClasses.map((lc: any) => {
                  const sched = formatScheduledDate(lc.scheduled_start);
                  return (
                    <tr key={lc.id} className="hover:bg-white/[0.02] transition-colors">
                      {/* Title & Course */}
                      <td className="p-3 lg:p-4">
                        <div className="flex items-start gap-3">
                          <div className="w-8 h-8 rounded-lg bg-zinc-900 border border-white/10 hidden sm:flex items-center justify-center text-[#facc15] shrink-0 mt-0.5 shadow-inner">
                            <Video className="w-4 h-4 text-[#facc15]" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold text-white text-sm tracking-tight truncate max-w-40 lg:max-w-xs">{lc.title}</span>
                              {lc.recurrence_rule && (
                                <span title="Part of a recurring series" className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#facc15]/10 border border-[#facc15]/20 text-[#facc15] text-[10px] font-medium">
                                  <Repeat className="w-2.5 h-2.5" /> Series
                                </span>
                              )}
                            </div>
                            {(lc.course_title || lc.batch_name) && (
                              <p className="text-xs text-zinc-400 mt-0.5 truncate max-w-40 lg:max-w-xs">
                                {lc.course_title}{lc.course_title && lc.batch_name ? " · " : ""}{lc.batch_name}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* Scheduled (+ duration/provider on tablet and smaller) */}
                      <td className="p-3 lg:p-4 whitespace-nowrap">
                        <div className="text-xs font-medium text-zinc-200">{sched.datePart}</div>
                        <div className="text-[11px] text-zinc-500 font-mono mt-0.5">{sched.timePart}</div>
                        <div className="2xl:hidden text-[11px] text-zinc-500 mt-1 flex items-center gap-1">
                          <Clock className="w-3 h-3" /> {lc.duration_minutes} min {lc.conducted_minutes != null && <span className="text-emerald-400" title="Actual Zoom meeting time">(Zoom {lc.conducted_minutes} min)</span>}
                          <span className="text-zinc-600">·</span>
                          {lc.is_recording_only ? "Uploaded recording" : lc.meeting_provider === "ZOOM" ? "Zoom" : (PROVIDER_LABEL[lc.meeting_provider] || lc.meeting_provider)}
                        </div>
                      </td>

                      {/* Duration */}
                      <td className="p-4 whitespace-nowrap hidden 2xl:table-cell">
                        <span className="inline-flex items-center gap-1 text-xs text-zinc-300 font-mono bg-zinc-900/60 border border-white/5 rounded-md px-2 py-1">
                          <Clock className="w-3 h-3 text-zinc-500" /> {lc.duration_minutes} min
                        </span>
                        {lc.conducted_minutes != null && (
                          <div className="text-[10px] text-emerald-400 mt-1" title="Actual Zoom meeting time">Zoom: {lc.conducted_minutes} min</div>
                        )}
                      </td>

                      {/* Provider */}
                      <td className="p-4 whitespace-nowrap hidden 2xl:table-cell">
                        {lc.is_recording_only ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#facc15]/10 border border-[#facc15]/20 text-[#facc15] text-xs font-medium" title="Recording uploaded by hand; no live session">
                            <Upload className="w-3 h-3" /> Uploaded
                          </span>
                        ) : lc.meeting_provider === "ZOOM" ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-500/10 border border-blue-500/20 text-blue-400 text-xs font-medium">
                            <Video className="w-3 h-3" /> Zoom
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/5 border border-white/10 text-zinc-300 text-xs font-medium">
                            {PROVIDER_LABEL[lc.meeting_provider] || lc.meeting_provider}
                          </span>
                        )}
                      </td>

                      {/* Status & Attendance */}
                      <td className="p-3 lg:p-4 text-center">
                        {renderClassStatus(lc)}
                      </td>

                      {/* Actions */}
                      <td className="p-3 lg:p-4 min-w-55">
                        {renderClassActions(lc)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
            <div className="flex flex-col sm:flex-row items-center justify-between gap-4 px-5 py-3.5 border-t border-white/10 bg-[#121216] text-xs text-zinc-400">
              <div className="flex items-center gap-3 flex-wrap">
                <span>
                  Showing{" "}
                  <span className="text-white font-semibold">
                    {(safeClassesPage - 1) * classesPageSize + 1}
                  </span>{" "}
                  to{" "}
                  <span className="text-white font-semibold">
                    {Math.min(safeClassesPage * classesPageSize, filteredClasses.length)}
                  </span>{" "}
                  of <span className="text-white font-semibold">{filteredClasses.length}</span> classes
                  {filteredClasses.length !== safeClasses.length && (
                    <span className="text-zinc-500"> (filtered from {safeClasses.length})</span>
                  )}
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="text-zinc-500">Rows:</span>
                  <select
                    value={classesPageSize}
                    onChange={(e) => {
                      setClassesPageSize(Number(e.target.value));
                      setClassesPage(1);
                    }}
                    className="bg-black border border-white/10 rounded-lg px-2 py-1 text-white text-xs focus:outline-none focus:border-[#facc15]"
                  >
                    {[10, 20, 50].map((sz) => (
                      <option key={sz} value={sz}>
                        {sz} / page
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={safeClassesPage <= 1}
                  onClick={() => setClassesPage(1)}
                  className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-white/5"
                  title="First Page"
                >
                  <ChevronsLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={safeClassesPage <= 1}
                  onClick={() => setClassesPage(Math.max(1, safeClassesPage - 1))}
                  className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-white/5 flex items-center gap-1 font-medium"
                >
                  <ChevronLeft className="w-3.5 h-3.5" /> Prev
                </button>
                {buildPageItems(safeClassesPage, classesTotalPages).map((item, idx) =>
                  item === "ellipsis" ? (
                    <span key={`e-${idx}`} className="px-2 text-zinc-600 select-none">
                      …
                    </span>
                  ) : (
                    <button
                      type="button"
                      key={item}
                      onClick={() => setClassesPage(item)}
                      className={`min-w-[30px] h-[30px] px-2 rounded-lg font-bold transition-all border ${
                        item === safeClassesPage
                          ? "bg-[#facc15] text-black border-[#facc15] shadow-sm shadow-[#facc15]/20"
                          : "bg-white/5 hover:bg-white/10 text-zinc-300 border-white/5"
                      }`}
                    >
                      {item}
                    </button>
                  )
                )}
                <button
                  type="button"
                  disabled={safeClassesPage >= classesTotalPages}
                  onClick={() => setClassesPage(Math.min(classesTotalPages, safeClassesPage + 1))}
                  className="px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-white/5 flex items-center gap-1 font-medium"
                >
                  Next <ChevronRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={safeClassesPage >= classesTotalPages}
                  onClick={() => setClassesPage(classesTotalPages)}
                  className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-zinc-300 disabled:opacity-30 disabled:pointer-events-none transition-colors border border-white/5"
                  title="Last Page"
                >
                  <ChevronsRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            </>
            )}
            </>
          )}
        </div>
      )}

      {/* ---------------- Schedule Modal ---------------- */}
      <AnimatePresence>
        {showSchedule && (
          <Modal title="Schedule a Live Class" onClose={() => setShowSchedule(false)} wide>
            <form onSubmit={handleSchedule} className="space-y-4">
              {scheduleError && (
                <div className="px-3 py-2 bg-red-500/10 border border-red-500/20 rounded-xl text-red-400 text-xs">
                  {typeof scheduleError === "string" ? scheduleError : JSON.stringify(scheduleError)}
                </div>
              )}

              <div>
                <label className={labelCls}>Course</label>
                <select required value={form.courseId} onChange={(e) => setForm((f) => ({ ...f, courseId: e.target.value, batchChoice: "new" }))} className={inputCls}>
                  <option value="" disabled>Select a course</option>
                  {courses.map((c: any) => (
                    <option key={c.id} value={c.id}>
                      {c.title}{c.course_type === "LIVE" ? " (Live)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              {form.courseId && (
                <div>
                  <label className={labelCls}>Batch / Session Group</label>
                  <select value={form.batchChoice} onChange={(e) => setForm((f) => ({ ...f, batchChoice: e.target.value }))} className={inputCls}>
                    <option value="new">+ Create a new batch</option>
                    {batchesForCourse.map((b: any) => (
                      <option key={b.id} value={b.id}>{b.batch_type} -- {b.instructor_username} ({b.student_count} students)</option>
                    ))}
                  </select>
                </div>
              )}

              {form.courseId && form.batchChoice === "new" && (
                <div className="bg-black border border-white/10 rounded-xl p-4 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className={labelCls}>Batch Type</label>
                      <select value={form.batchType} onChange={(e) => setForm((f) => ({ ...f, batchType: e.target.value }))} className={inputCls}>
                        <option value="GROUP">Group</option>
                        <option value="ONE_TO_ONE">One-to-One</option>
                      </select>
                    </div>
                    {form.batchType === "GROUP" && (
                      <div>
                        <label className={labelCls}>Max Participants</label>
                        <input type="number" min={1} value={form.maxParticipants} onChange={(e) => setForm((f) => ({ ...f, maxParticipants: e.target.value }))} placeholder="Unlimited" className={inputCls} />
                      </div>
                    )}
                  </div>

                  {isFullAdmin && (
                    <div>
                      <label className={labelCls}>Instructor</label>
                      <select required value={form.instructorId} onChange={(e) => setForm((f) => ({ ...f, instructorId: e.target.value }))} className={inputCls}>
                        <option value="" disabled>Select a teacher or mentor</option>
                        {eligibleInstructors.map((u: any) => (
                          <option key={u.id} value={u.id}>{(u.first_name || u.username)} {u.is_mentor ? "(Mentor)" : "(Teacher)"}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div>
                    <label className={labelCls}>Students</label>
                    <div className="max-h-32 overflow-y-auto space-y-1 bg-zinc-950 border border-white/10 rounded-xl p-2">
                      {eligibleStudents.length === 0 ? (
                        <p className="text-[10px] text-zinc-600 p-2">No students available to assign yet.</p>
                      ) : eligibleStudents.map((s: any) => (
                        <label key={s.id} className="flex items-center gap-2 text-xs text-zinc-300 px-2 py-1 rounded hover:bg-white/5 cursor-pointer">
                          <input type="checkbox" checked={form.studentIds.includes(s.id)} onChange={() => toggleStudent(s.id)} />
                          {(s.first_name || s.username)} <span className="text-zinc-600">({s.email || s.username})</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <div>
                <label className={labelCls}>Session Title</label>
                <input required value={form.title} onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))} placeholder="e.g. Week 3 - Live Practice" className={inputCls} />
              </div>
              <div>
                <label className={labelCls}>Description (optional)</label>
                <textarea value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} className={inputCls} rows={2} />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Date</label>
                  <input required type="date" value={form.date} onChange={(e) => setForm((f) => ({ ...f, date: e.target.value }))} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>Time</label>
                  <TimeInput12h required value={form.time} onChange={(time) => setForm((f) => ({ ...f, time }))} />
                </div>
                <div>
                  <label className={labelCls}>Duration (min)</label>
                  <input required type="number" min={1} value={form.durationMinutes} onChange={(e) => setForm((f) => ({ ...f, durationMinutes: Number(e.target.value) }))} className={inputCls} />
                </div>
              </div>

              {/* Past time alert & auto-switch to PM helper */}
              {isTimeInPast && (
                <div className="p-3 bg-amber-500/10 border border-amber-500/25 rounded-xl text-amber-300 text-xs flex items-center justify-between gap-3">
                  <div>
                    <span className="font-bold">⚠️ Selected time is in the past!</span>
                    <p className="text-[11px] text-amber-400/80 mt-0.5">
                      You picked {formatTime12h(form.time)} on {form.date}.
                    </p>
                  </div>
                  {parseInt(form.time.split(":")[0], 10) < 12 && (
                    <button
                      type="button"
                      onClick={() => {
                        const [h, m] = form.time.split(":");
                        const numH = parseInt(h, 10);
                        const pmH = String(numH + 12).padStart(2, "0");
                        setForm((f) => ({ ...f, time: `${pmH}:${m}` }));
                      }}
                      className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 text-black text-xs font-bold rounded-lg transition-colors shrink-0 shadow-sm"
                    >
                      Switch to {parseInt(form.time.split(":")[0], 10) || 12}:{form.time.split(":")[1]} PM
                    </button>
                  )}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Provider</label>
                  <select value={form.provider} onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value }))} className={inputCls}>
                    {Object.entries(PROVIDER_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Meeting URL</label>
                  <input
                    required={form.provider !== "ZOOM"}
                    type="url"
                    value={form.meetingUrl}
                    onChange={(e) => setForm((f) => ({ ...f, meetingUrl: e.target.value }))}
                    placeholder={form.provider === "ZOOM" ? "Created automatically when you save" : "https://..."}
                    className={inputCls}
                  />
                  {form.provider === "ZOOM" && (
                    <p className="text-[11px] text-white/50 mt-1">
                      The Zoom meeting is created on save, on a host reserved from the Zoom pool.
                    </p>
                  )}
                </div>
              </div>

              <div className="bg-black border border-white/10 rounded-xl p-4 space-y-3">
                <label className="flex items-center gap-2 text-sm font-semibold text-white cursor-pointer">
                  <input type="checkbox" checked={form.recurrenceEnabled} onChange={(e) => setForm((f) => ({ ...f, recurrenceEnabled: e.target.checked, weekdays: form.date ? [jsDayToBackend(new Date(form.date).getDay())] : f.weekdays }))} />
                  <Repeat className="w-3.5 h-3.5 text-[#facc15]" /> Repeat this class
                </label>
                {form.recurrenceEnabled && (
                  <div className="space-y-3">
                    <div>
                      <label className={labelCls}>Frequency</label>
                      <select value={form.frequency} onChange={(e) => setForm((f) => ({ ...f, frequency: e.target.value }))} className={inputCls}>
                        <option value="DAILY">Daily</option>
                        <option value="WEEKLY">Weekly (select weekdays)</option>
                      </select>
                    </div>
                    {form.frequency === "WEEKLY" && (
                      <div className="flex gap-1.5 flex-wrap">
                        {WEEKDAY_LABELS.map((label, idx) => (
                          <button type="button" key={label} onClick={() => toggleWeekday(idx)} className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${form.weekdays.includes(idx) ? "bg-[#facc15] text-black" : "bg-zinc-950 border border-white/10 text-zinc-400"}`}>
                            {label}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className={labelCls}>End Date (optional)</label>
                        <input type="date" value={form.endDate} onChange={(e) => setForm((f) => ({ ...f, endDate: e.target.value }))} className={inputCls} />
                      </div>
                      <div>
                        <label className={labelCls}>Occurrence Count (optional)</label>
                        <input type="number" min={1} max={52} value={form.occurrenceCount} onChange={(e) => setForm((f) => ({ ...f, occurrenceCount: e.target.value }))} placeholder="e.g. 8" className={inputCls} />
                      </div>
                    </div>
                    <p className="text-[10px] text-zinc-600">Provide an end date, an occurrence count, or both (capped at 52 sessions).</p>
                  </div>
                )}
              </div>

              {scheduleError && (
                <div className="p-3 bg-red-500/15 border border-red-500/30 rounded-xl text-red-300 text-xs font-semibold">
                  ⚠️ {typeof scheduleError === "string" ? scheduleError : (
                    scheduleError.scheduled_start?.[0] ||
                    scheduleError.batch?.[0] ||
                    scheduleError.batch ||
                    scheduleError.detail ||
                    scheduleError.non_field_errors?.[0] ||
                    JSON.stringify(scheduleError)
                  )}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={() => setShowSchedule(false)} className={btnGhost}>Cancel</button>
                <button type="submit" disabled={scheduling} className={btnPrimary}>{scheduling ? "Scheduling..." : "Schedule"}</button>
              </div>
            </form>
          </Modal>
        )}
      </AnimatePresence>

      {/* ---------------- Cancel Modal ---------------- */}
      <AnimatePresence>
        {cancelTarget && (
          <Modal title={`Cancel "${cancelTarget.title}"`} onClose={() => setCancelTarget(null)}>
            <div className="space-y-4">
              <div>
                <label className={labelCls}>Reason</label>
                <textarea value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} className={inputCls} rows={3} placeholder="Let attendees know why..." />
              </div>
              {cancelTarget.recurrence_rule && (
                <label className="flex items-center gap-2 text-xs text-zinc-400 cursor-pointer">
                  <input type="checkbox" checked={cancelSeries} onChange={(e) => setCancelSeries(e.target.checked)} />
                  Cancel the entire remaining series, not just this session
                </label>
              )}
              <div className="flex justify-end gap-3">
                <button onClick={() => setCancelTarget(null)} className={btnGhost}>Back</button>
                <button onClick={submitCancel} disabled={busyId === cancelTarget.id} className="px-5 py-2 bg-red-500 text-white font-bold rounded-xl hover:bg-red-600 transition-colors disabled:opacity-50">
                  {cancelSeries ? "Cancel Series" : "Cancel Class"}
                </button>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {/* ---------------- Reschedule Modal ---------------- */}
      <AnimatePresence>
        {rescheduleTarget && (
          <Modal title={`Reschedule "${rescheduleTarget.title}"`} onClose={() => setRescheduleTarget(null)}>
            <div className="space-y-4">
              {rescheduleError && (
                <div className="px-3 py-2 bg-red-500/10 border border-red-500/20 rounded-xl text-red-400 text-xs">
                  {typeof rescheduleError === "string" ? rescheduleError : JSON.stringify(rescheduleError)}
                </div>
              )}
              <div className="grid grid-cols-1 gap-3">
                <div>
                  <label className={labelCls}>New Date</label>
                  <input type="date" value={rescheduleDate} onChange={(e) => setRescheduleDate(e.target.value)} className={inputCls} />
                </div>
                <div>
                  <label className={labelCls}>New Time</label>
                  <TimeInput12h value={rescheduleTime} onChange={setRescheduleTime} />
                </div>
              </div>
              <div className="flex justify-end gap-3">
                <button onClick={() => setRescheduleTarget(null)} className={btnGhost}>Back</button>
                <button onClick={submitReschedule} disabled={!rescheduleDate || !rescheduleTime || busyId === rescheduleTarget.id} className={btnPrimary}>Confirm</button>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {/* ---------------- Attendance Modal ---------------- */}
      <AnimatePresence>
        {attendanceTarget && (
          <Modal title={`Attendance -- ${attendanceTarget.title}`} onClose={() => setAttendanceTarget(null)} wide>
            <div className="space-y-4">
              {/* Header metrics & Live indicator */}
              <div className="flex items-center justify-between pb-3 border-b border-white/5 flex-wrap gap-2">
                <div className="flex items-center gap-3 flex-wrap">
                  {(attendanceTarget.status === "LIVE" || (attendanceLiveData?.currently_connected_count ?? 0) > 0) && (
                    <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-semibold animate-pulse">
                      <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
                      LIVE NOW
                    </span>
                  )}
                  <span className="text-xs text-zinc-300 font-medium">
                    <span className="text-emerald-400 font-bold font-mono">{attendanceLiveData?.currently_connected_count ?? 0}</span> Connected
                  </span>
                  <span className="text-zinc-600">·</span>
                  <span className="text-xs text-zinc-400">
                    {attendanceRoster.length} Enrolled
                  </span>
                  <span className="text-zinc-600">·</span>
                  <span className="text-xs text-zinc-400 flex items-center gap-1">
                    <Clock className="w-3 h-3 text-yellow-400" />
                    Scheduled: {attendanceTarget.duration_minutes || 60} min
                  </span>
                  <span className="text-zinc-600">·</span>
                  {(() => {
                    const c = attendanceLiveData?.conducted;
                    const t = (iso?: string | null) =>
                      iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
                    if (!attendanceLiveData) return null;
                    if (!c) {
                      return (
                        <span
                          className="text-xs text-zinc-500"
                          title="No Zoom meeting start/end event has been received for this class."
                        >
                          Conducted: not available
                        </span>
                      );
                    }
                    return (
                      <span
                        className="text-xs text-zinc-300 flex items-center gap-1"
                        title={c.segments > 1 ? `Meeting was restarted: ${c.segments} separate sessions, times added together.` : "Actual Zoom meeting time"}
                      >
                        <Video className="w-3 h-3 text-emerald-400" />
                        {c.in_progress ? "Running" : "Conducted"}:{" "}
                        <span className="font-semibold text-white">
                          {c.minutes == null ? "end time not received" : `${c.minutes} min`}
                        </span>
                        <span className="text-zinc-500">
                          ({t(c.started_at)}
                          {c.ended_at ? ` – ${t(c.ended_at)}` : c.in_progress ? " – now" : ""})
                        </span>
                        {c.segments > 1 && <span className="text-zinc-500">· {c.segments} sessions</span>}
                      </span>
                    );
                  })()}
                  {liveAttendanceLoading && (
                    <Loader2 className="w-3.5 h-3.5 text-zinc-500 animate-spin" />
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      const all: Record<number, string> = { ...attendanceRecords };
                      for (const ls of attendanceLiveData?.students || []) {
                        if (ls.suggested_status) {
                          all[ls.student_id] = ls.suggested_status;
                        }
                      }
                      setAttendanceRecords(all);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-yellow-500/10 text-yellow-300 border border-yellow-500/20 hover:bg-yellow-500/20 text-[10px] font-bold transition-colors flex items-center gap-1"
                    title="Pre-populate admin selection with suggested statuses based on threshold (requires Save Attendance to commit)"
                  >
                    <Sparkles className="w-3 h-3 text-yellow-400" />
                    Apply Suggestions
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const all: Record<number, string> = {};
                      for (const s of attendanceRoster) {
                        all[s.student] = "PRESENT";
                      }
                      setAttendanceRecords(all);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-green-500/10 text-green-400 border border-green-500/20 hover:bg-green-500/20 text-[10px] font-bold transition-colors"
                  >
                    Mark All Present
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const all: Record<number, string> = {};
                      for (const s of attendanceRoster) {
                        all[s.student] = "ABSENT";
                      }
                      setAttendanceRecords(all);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500/20 text-[10px] font-bold transition-colors"
                  >
                    Mark All Absent
                  </button>
                  {attendanceTarget?.meeting_provider === "ZOOM" && (
                    <button
                      type="button"
                      disabled={isReconciling}
                      onClick={handleReconcileZoomReport}
                      className="px-2.5 py-1 rounded-lg bg-blue-500/10 text-blue-400 border border-blue-500/20 hover:bg-blue-500/20 text-[10px] font-bold transition-colors flex items-center gap-1.5"
                    >
                      {isReconciling ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      Sync Zoom Report
                    </button>
                  )}
                </div>
              </div>

              {/* Automatic Zoom attendance disabled on the server */}
              {attendanceTarget?.meeting_provider === "ZOOM" && attendanceLiveData?.zoom_attendance_enabled === false && (
                <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-200 text-xs">
                  <AlertCircle className="w-4 h-4 shrink-0 text-amber-400 mt-px" />
                  <span>
                    Automatic Zoom attendance is turned off on the server, so join/leave times, durations and the
                    calculated percentages stay at 0. Mark attendance manually below, or ask an administrator to enable{" "}
                    <code className="font-mono text-amber-100">ENABLE_ZOOM_ATTENDANCE_V2</code>.
                  </span>
                </div>
              )}

              {/* Attendance threshold (single global setting) */}
              <div className="flex items-center gap-2 p-3 rounded-xl bg-yellow-500/10 border border-yellow-500/20 text-xs flex-wrap">
                <Sliders className="w-4 h-4 text-yellow-400 shrink-0" />
                <span className="font-semibold text-yellow-300">Minimum Attendance Threshold: </span>
                <span className="font-bold text-white font-mono text-sm">
                  {attendanceLiveData?.effective_threshold ?? globalAttendanceConfig?.default_min_attendance_percentage ?? 75}%
                </span>
                <span className="text-zinc-400 text-[11px]">
                  (global setting{isFullAdmin ? " · change it in Attendance Settings" : ""})
                </span>
              </div>

              {liveAttendanceError && (
                <div className="px-3 py-2 rounded-lg bg-yellow-500/10 border border-yellow-500/20 text-yellow-300 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 text-yellow-400 flex-shrink-0" />
                  <span>{liveAttendanceError}</span>
                </div>
              )}

              {/* Unmatched Zoom Participants Section */}
              {attendanceLiveData?.unmatched_participants && attendanceLiveData.unmatched_participants.length > 0 && (
                <div className="p-3.5 rounded-xl bg-amber-500/5 border border-amber-500/20 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 text-amber-400" />
                      <span className="text-xs font-bold text-amber-300">
                        Unmatched Zoom Attendees ({attendanceLiveData.unmatched_participants.length})
                      </span>
                    </div>
                    <span className="text-[11px] text-zinc-400">
                      Identify and link to enrolled student
                    </span>
                  </div>

                  <div className="space-y-2">
                    {attendanceLiveData.unmatched_participants.map((u: any) => (
                      <div
                        key={u.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-black/60 border border-amber-500/20 rounded-lg p-2.5 text-xs"
                      >
                        <div className="space-y-0.5">
                          <span className="font-semibold text-white block">
                            {u.participant_name || u.zoom_participant_uuid || "Anonymous Attendee"}
                          </span>
                          <div className="text-[11px] text-zinc-400 flex items-center gap-2">
                            <span>Duration: <strong className="text-white">{u.formatted_duration || "0m"}</strong></span>
                            {u.is_active && (
                              <span className="text-emerald-400 font-medium">· Active now</span>
                            )}
                          </div>
                          {u.suggested_student_id && (
                            <div className="flex items-center gap-1 text-[10px] text-amber-300 bg-amber-500/10 border border-amber-500/20 rounded px-2 py-0.5 mt-1">
                              <span>💡 Suggested:</span>
                              <button
                                type="button"
                                onClick={() => setSelectedStudentForLink((prev) => ({ ...prev, [u.id]: u.suggested_student_id }))}
                                className="underline font-bold hover:text-white"
                              >
                                {attendanceRoster.find((s: any) => s.student === u.suggested_student_id)?.student_username || `Student #${u.suggested_student_id}`} ({u.suggested_reason})
                              </button>
                            </div>
                          )}
                        </div>

                        <div className="flex items-center gap-2 flex-wrap">
                          <select
                            value={selectedStudentForLink[u.id] || ""}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setSelectedStudentForLink((prev) => ({ ...prev, [u.id]: val }));
                            }}
                            className="bg-zinc-900 border border-white/10 text-white text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-amber-400"
                          >
                            <option value="">Select enrolled student...</option>
                            {[...attendanceRoster]
                              .sort((a: { student_username?: string }, b: { student_username?: string }) =>
                                String(a.student_username || "").localeCompare(String(b.student_username || ""))
                              )
                              .map((s: { student: number; student_username?: string; student_phone?: string | null }) => {
                                const present = ["PRESENT", "LATE"].includes(attendanceRecords[s.student]);
                                const phone = s.student_phone ? ` · ${s.student_phone}` : "";
                                return (
                                  <option key={s.student} value={s.student}>
                                    {s.student_username || `Student #${s.student}`}{phone}{present ? " (already present)" : ""}
                                  </option>
                                );
                              })}
                          </select>

                          <button
                            type="button"
                            disabled={!selectedStudentForLink[u.id] || linkingParticipantId === u.id}
                            onClick={() => handleLinkUnmatched(u.id)}
                            className="px-3 py-1.5 rounded-lg bg-amber-500 text-black font-bold text-xs hover:bg-amber-400 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                          >
                            {linkingParticipantId === u.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              "Link"
                            )}
                          </button>
                          <button
                            type="button"
                            disabled={linkingParticipantId === u.id}
                            onClick={() => handleIgnoreUnmatched(u.id)}
                            title="Not a student of this class (guest, observer, teacher's device). It won't be counted."
                            className="px-3 py-1.5 rounded-lg bg-zinc-800 text-zinc-300 font-semibold text-xs hover:bg-zinc-700 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed"
                          >
                            Ignore
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Students Roster & Evidence */}
              {attendanceRoster.length === 0 ? (
                <p className="text-zinc-500 text-sm py-4 text-center">No students assigned to this batch.</p>
              ) : (
                <div className="space-y-2.5 max-h-[60vh] overflow-y-auto pr-1">
                  {attendanceRoster.map((s: any) => {
                    const currentStatus = attendanceRecords[s.student] || "ABSENT";
                    const liveStudent = (attendanceLiveData?.students || []).find(
                      (ls: any) => ls.student_id === s.student
                    );
                    const isConnected = liveStudent?.is_currently_connected;
                    const formattedDur = liveStudent?.formatted_duration || `${attendanceDurations[s.student] ?? 0}m`;
                    const hasSessions = liveStudent?.sessions && liveStudent.sessions.length > 0;
                    const isExpanded = !!expandedSessions[s.student];
                    const pct = liveStudent?.attendance_percentage !== undefined ? liveStudent.attendance_percentage : null;
                    const suggested = liveStudent?.suggested_status;

                    return (
                      <div
                        key={s.id || s.student}
                        className="bg-black border border-white/10 rounded-xl p-3.5 hover:border-white/20 transition-colors space-y-2.5"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="text-sm font-medium text-white">{s.student_username}</span>
                              {isConnected ? (
                                <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-[10px] font-semibold flex items-center gap-1">
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
                                  Connected
                                </span>
                              ) : (
                                <span className="text-[10px] text-zinc-500">Disconnected</span>
                              )}
                              {liveStudent?.reconnect_count > 0 && (
                                <span className="text-[10px] bg-zinc-800 text-zinc-400 px-1.5 py-0.5 rounded font-mono">
                                  {liveStudent.reconnect_count} reconnect{liveStudent.reconnect_count > 1 ? "s" : ""}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-zinc-400 mt-0.5 flex items-center gap-2 flex-wrap">
                              <span>Phone: {liveStudent?.phone_number || "N/A"}</span>
                              {liveStudent?.first_joined_at && (
                                <span>· First: {new Date(liveStudent.first_joined_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                              )}
                              {liveStudent?.last_left_at && (
                                <span>· Left: {new Date(liveStudent.last_left_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-3 flex-wrap">
                            {/* Attendance % & Suggested Status Badge */}
                            {pct !== null && (
                              <div className="flex items-center gap-1.5 bg-zinc-900 border border-white/10 rounded-lg px-2.5 py-1 text-xs">
                                <span className="text-[10px] text-zinc-400 uppercase tracking-wider font-semibold">Calculated:</span>
                                <span className="font-mono font-bold text-white text-xs">{pct}%</span>
                                {suggested && (
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                                      suggested === "PRESENT"
                                        ? "bg-green-500/20 text-green-300 border border-green-500/30"
                                        : suggested === "LATE"
                                        ? "bg-yellow-500/20 text-yellow-300 border border-yellow-500/30"
                                        : "bg-red-500/20 text-red-300 border border-red-500/30"
                                    }`}
                                    title={`Suggested status based on minimum threshold (${attendanceLiveData?.effective_threshold ?? 75}%). Administrator maintains final decision.`}
                                  >
                                    Suggested: {suggested}
                                  </span>
                                )}
                                {suggested && currentStatus !== suggested && (
                                  <button
                                    type="button"
                                    onClick={() => setAttendanceRecords((r) => ({ ...r, [s.student]: suggested }))}
                                    className="text-[10px] text-yellow-400 hover:text-white underline font-semibold ml-0.5"
                                    title="Set admin selection to suggested status"
                                  >
                                    Use
                                  </button>
                                )}
                              </div>
                            )}

                            {/* Duration badge / input */}
                            <div className="flex items-center gap-1.5 bg-zinc-900 border border-white/10 rounded-lg px-2.5 py-1" title="Actual Zoom duration / manual override">
                              <Clock className="w-3.5 h-3.5 text-yellow-400" />
                              <span className="text-[10px] text-zinc-400 uppercase tracking-wider font-semibold">Duration:</span>
                              {editingDurationForStudent === s.student ? (
                                <div className="flex items-center gap-1">
                                  <input
                                    type="number"
                                    min="0"
                                    max="360"
                                    value={manualDurationEdits[s.student] !== undefined ? manualDurationEdits[s.student] : (attendanceDurations[s.student] ?? 0)}
                                    onChange={(e) => {
                                      const val = Math.max(0, parseInt(e.target.value) || 0);
                                      setManualDurationEdits((prev) => ({ ...prev, [s.student]: val }));
                                    }}
                                    className="w-14 px-1 py-0.5 bg-black border border-amber-400 text-amber-300 rounded text-xs font-mono text-center focus:outline-none"
                                  />
                                  <span className="text-[10px] text-zinc-400">m</span>
                                  <button
                                    type="button"
                                    onClick={() => setEditingDurationForStudent(null)}
                                    className="px-1.5 py-0.5 bg-amber-500 text-black text-[9px] font-bold rounded hover:bg-amber-400"
                                  >
                                    Done
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1">
                                  <span className="text-xs font-mono font-bold text-white min-w-[32px] text-right">
                                    {manualDurationEdits[s.student] !== undefined ? `${manualDurationEdits[s.student]}m` : formattedDur}
                                  </span>
                                  {(manualDurationEdits[s.student] !== undefined || liveStudent?.is_duration_manual_override) && (
                                    <span className="text-[9px] bg-amber-500/20 text-amber-300 px-1 py-0.2 rounded font-medium">manual</span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setEditingDurationForStudent(s.student)}
                                    className="text-[10px] text-zinc-400 hover:text-amber-400 underline ml-0.5"
                                    title="Edit duration manually"
                                  >
                                    Edit
                                  </button>
                                </div>
                              )}
                            </div>

                            {/* Status Buttons */}
                            <div className="flex gap-1">
                              {["PRESENT", "LATE", "ABSENT", "EXCUSED"].map((st) => (
                                <button
                                  key={st}
                                  type="button"
                                  onClick={() => {
                                    setAttendanceRecords((r) => ({ ...r, [s.student]: st }));
                                  }}
                                  className={`px-2.5 py-1 rounded-lg text-[10px] font-bold transition-colors ${
                                    currentStatus === st
                                      ? st === "PRESENT"
                                        ? "bg-green-500 text-black shadow-sm"
                                        : st === "LATE"
                                        ? "bg-yellow-400 text-black shadow-sm"
                                        : st === "ABSENT"
                                        ? "bg-red-500 text-white shadow-sm"
                                        : "bg-blue-500 text-white shadow-sm"
                                      : "bg-zinc-950 border border-white/10 text-zinc-400 hover:text-white"
                                  }`}
                                >
                                  {st}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Expandable Session Breakdown */}
                        {hasSessions && (
                          <div className="border-t border-white/5 pt-2">
                            <button
                              type="button"
                              onClick={() => {
                                setExpandedSessions((prev) => ({
                                  ...prev,
                                  [s.student]: !prev[s.student],
                                }));
                              }}
                              className="text-[11px] text-zinc-400 hover:text-white flex items-center gap-1 transition-colors"
                            >
                              {isExpanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                              <span>{liveStudent.sessions.length} Connection Session{liveStudent.sessions.length > 1 ? "s" : ""}</span>
                            </button>

                            {isExpanded && (
                              <div className="mt-2 space-y-1.5 pl-2 border-l border-zinc-800">
                                {liveStudent.sessions.map((sess: any, idx: number) => {
                                  const sessMin = Math.round(sess.duration_seconds / 60);
                                  return (
                                    <div
                                      key={sess.id || idx}
                                      className="flex items-center justify-between text-[11px] text-zinc-400 py-0.5"
                                    >
                                      <span>
                                        Session #{idx + 1}:{" "}
                                        {sess.join_time
                                          ? new Date(sess.join_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                                          : "--"}
                                        {" - "}
                                        {sess.is_active
                                          ? <span className="text-emerald-400 font-semibold">Active now</span>
                                          : sess.leave_time
                                          ? new Date(sess.leave_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                                          : "--"}
                                      </span>
                                      <span className="font-mono text-zinc-300">
                                        {sessMin}m ({sess.source})
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex justify-end gap-3 pt-3 border-t border-white/5">
                <button onClick={() => setAttendanceTarget(null)} className={btnGhost}>Close</button>
                {attendanceRoster.length > 0 && (
                  <button
                    onClick={submitAttendance}
                    disabled={isSavingAttendance}
                    className={`${btnPrimary} flex items-center gap-1.5`}
                  >
                    {isSavingAttendance && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {isSavingAttendance ? "Saving..." : "Save Attendance"}
                  </button>
                )}
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {recordingUpload && (
        <ManualRecordingUpload
          fetcher={authedFetch}
          target={recordingUpload.target}
          onClose={() => setRecordingUpload(null)}
          onUploaded={(message) => {
            setBanner(`✓ ${message}`);
            fetchClasses();
          }}
        />
      )}

      {/* ---------------- Recording Modal ---------------- */}
      <AnimatePresence>
        {recordingTarget && (
          <Modal title={`Manage Recording -- ${recordingTarget.title}`} onClose={() => setRecordingTarget(null)} wide>
            <div className="space-y-5">
              {/* Option 1: upload a video file (straight to S3, up to 5 GB) */}
              <div className="p-4 rounded-xl bg-white/5 border border-white/10 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Upload className="w-4 h-4 text-[#facc15]" /> Upload a video file
                  </p>
                  <p className="text-[11px] text-zinc-400 mt-0.5">MP4, MOV, M4V or WebM up to 5 GB. Replaces the current recording.</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const lc = recordingTarget;
                    setRecordingTarget(null);
                    setRecordingUpload({ target: lc });
                  }}
                  className="px-3 py-1.5 rounded-lg bg-[#facc15] hover:bg-yellow-400 text-black text-xs font-bold flex items-center gap-1.5 shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" /> Choose video
                </button>
              </div>

              {/* Option 2: Sync from Zoom Cloud */}
              {recordingTarget.meeting_provider === "ZOOM" && (
                <div className="p-4 rounded-xl bg-zinc-900/80 border border-white/10 flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-bold text-white flex items-center gap-1.5">
                      <RefreshCw className="w-3.5 h-3.5 text-[#facc15]" /> Fetch from Zoom Cloud
                    </p>
                    <p className="text-[11px] text-zinc-400 mt-0.5">Download the cloud recording from Zoom & automatically save it to AWS S3</p>
                  </div>
                  <button
                    disabled={busyId === recordingTarget.id}
                    onClick={() => handleSyncZoomRecording(recordingTarget)}
                    className="px-3 py-1.5 rounded-lg bg-[#facc15] hover:bg-yellow-400 text-black text-xs font-bold disabled:opacity-50 flex items-center gap-1.5 shrink-0 transition-colors shadow-sm"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${busyId === recordingTarget.id ? "animate-spin" : ""}`} /> Sync to S3
                  </button>
                </div>
              )}

              {/* Option 3: Manual URL */}
              <div className="space-y-2">
                <label className={labelCls}>Or Enter Direct S3 / Video URL</label>
                <input
                  type="url"
                  value={recordingUrl}
                  onChange={(e) => setRecordingUrl(e.target.value)}
                  placeholder="https://your-bucket.s3.ap-south-1.amazonaws.com/..."
                  className={inputCls}
                />
              </div>

              <div className="flex justify-end gap-3 pt-2 border-t border-white/5">
                <button onClick={() => setRecordingTarget(null)} className={btnGhost}>Cancel</button>
                <button
                  onClick={submitRecording}
                  disabled={!recordingUrl || busyId === recordingTarget.id}
                  className={btnPrimary}
                >
                  Save URL
                </button>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {renderHistoryMenu()}

      {/* ---------------- Watch Recording Video Player Modal ---------------- */}
      <AnimatePresence>
        {watchTarget && (
          <Modal title={`Session Recording -- ${watchTarget.title}`} onClose={() => setWatchTarget(null)} wide>
            <div className="space-y-4">
              <div className="relative rounded-2xl overflow-hidden bg-black aspect-video border border-white/10 shadow-2xl flex items-center justify-center">
                <video
                  src={watchTarget.recording_url}
                  controls
                  autoPlay
                  className="w-full h-full object-contain"
                >
                  Your browser does not support HTML5 video playback.
                </video>
              </div>
              <div className="flex items-center justify-between p-3.5 rounded-xl bg-white/5 border border-white/10 flex-wrap gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse"></span>
                  <span className="font-bold text-white">AWS S3 Cloud Video</span>
                  <span className="text-zinc-500 font-mono text-[10px] truncate max-w-xs">{watchTarget.recording_url}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(watchTarget.recording_url);
                      alert("Recording S3 URL copied to clipboard!");
                    }}
                    className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white font-medium text-xs flex items-center gap-1.5 transition-colors"
                  >
                    <Copy className="w-3.5 h-3.5" /> Copy S3 Link
                  </button>
                  <a
                    href={watchTarget.recording_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 rounded-lg bg-[#facc15] hover:bg-yellow-400 text-black font-bold text-xs flex items-center gap-1.5 transition-colors"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Open in New Tab
                  </a>
                </div>
              </div>
            </div>
          </Modal>
        )}
      </AnimatePresence>

      {/* ---------------- Batch Details Modal ---------------- */}
      <AnimatePresence>
        {detailsBatch && (
          <BatchDetailsModal
            key={detailsBatch.id}
            batch={detailsBatch}
            currentUser={currentUser}
            onClose={() => setDetailsBatch(null)}
            onChanged={fetchBatches}
            onEditBatch={(b) => {
              setDetailsBatch(null);
              openEditBatch(b, "settings");
            }}
            onScheduleClass={(b) => {
              setDetailsBatch(null);
              openScheduleForBatch(b);
            }}
          />
        )}
      </AnimatePresence>


      {/* ---------------- Create / Manage Batch ---------------- */}
      {batchModal && (
        <BatchManageModal
          key={batchModal.batch?.id ?? "new"}
          batch={batchModal.batch}
          initialTab={batchModal.tab}
          fetcher={authedFetch}
          isFullAdmin={isFullAdmin}
          currentUser={currentUser}
          onClose={() => setBatchModal(null)}
          onSaved={(message) => {
            setBatchModal(null);
            setBanner(message);
            fetchBatches();
          }}
          onChanged={fetchBatches}
        />
      )}

      {/* ---------------- Class Report Modal ---------------- */}
      <AnimatePresence>
        {reportTarget && (
          <Modal
            title={reportTarget.title ? `Class Report: ${reportTarget.title}` : "Class Details & Student Engagement Report"}
            onClose={() => setReportTarget(null)}
            wide
          >
            {reportLoading ? (
              <div className="py-12 flex flex-col items-center justify-center gap-3 text-zinc-400">
                <Loader2 className="w-6 h-6 animate-spin text-[#facc15]" />
                <p className="text-xs">Loading class report...</p>
              </div>
            ) : (
              <div className="space-y-5">
                {/* Status Bar */}
                <div className={`p-4 rounded-xl border flex items-center justify-between flex-wrap gap-3 ${
                  reportForm.is_visible_to_students
                    ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400"
                    : "bg-purple-500/10 border-purple-500/20 text-purple-300"
                }`}>
                  <div className="flex items-center gap-2.5">
                    {reportForm.is_visible_to_students ? (
                      <Eye className="w-5 h-5 text-emerald-400 shrink-0" />
                    ) : (
                      <EyeOff className="w-5 h-5 text-purple-400 shrink-0" />
                    )}
                    <div>
                      <div className="text-xs font-bold uppercase tracking-wider">
                        {reportForm.is_visible_to_students
                          ? "✓ Published to Batch Students"
                          : "🔒 Private: Visible to Mentor & Admin Only"}
                      </div>
                      <div className="text-[11px] text-zinc-400 mt-0.5">
                        {reportForm.is_visible_to_students
                          ? `Shared by ${reportForm.visible_to_students_toggled_by_name || "Mentor"} — visible to students in this batch.`
                          : "Students cannot see this report until the assigned batch mentor reviews and shares it."}
                      </div>
                    </div>
                  </div>

                  {/* Mentor Visibility Toggle Button */}
                  {(isFullAdmin || (reportTarget.batch_mentor_id && reportTarget.batch_mentor_id === currentUser?.id)) && (
                    <button
                      type="button"
                      disabled={reportToggling}
                      onClick={() => handleToggleVisibility(!reportForm.is_visible_to_students)}
                      className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm ${
                        reportForm.is_visible_to_students
                          ? "bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border border-white/10"
                          : "bg-emerald-500 hover:bg-emerald-400 text-black shadow-emerald-500/20"
                      }`}
                    >
                      {reportToggling ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : reportForm.is_visible_to_students ? (
                        <>
                          <EyeOff className="w-3.5 h-3.5" /> Unshare with Students
                        </>
                      ) : (
                        <>
                          <Eye className="w-3.5 h-3.5" /> Share with Students
                        </>
                      )}
                    </button>
                  )}
                </div>

                {/* Batch & Instructor Context Pill */}
                <div className="flex items-center gap-3 p-3 bg-zinc-950/60 rounded-xl border border-white/5 text-xs text-zinc-400 flex-wrap">
                  {reportTarget.batch_name && (
                    <div><span className="text-zinc-500">Batch:</span> <span className="text-zinc-200 font-medium">{reportTarget.batch_name}</span></div>
                  )}
                  {reportTarget.course_title && (
                    <div><span className="text-zinc-500">Course:</span> <span className="text-zinc-200 font-medium">{reportTarget.course_title}</span></div>
                  )}
                  {reportTarget.instructor_name && (
                    <div><span className="text-zinc-500">Instructor:</span> <span className="text-zinc-200 font-medium">{reportTarget.instructor_name}</span></div>
                  )}
                  {reportTarget.batch_mentor_name && (
                    <div><span className="text-zinc-500">Mentor:</span> <span className="text-[#facc15] font-medium">{reportTarget.batch_mentor_name}</span></div>
                  )}
                </div>

                {/* Teacher Entry Form */}
                <form onSubmit={handleSaveReport} className="space-y-4">
                  <div>
                    <label className={labelCls}>
                      Topics & Techniques Covered *
                    </label>
                    <textarea
                      required
                      rows={3}
                      value={reportForm.topics_covered}
                      onChange={(e) => setReportForm(f => ({ ...f, topics_covered: e.target.value }))}
                      placeholder="e.g. Completed Alarippu sequence in Tisra Ekam thalam. Practiced Aramandi variations and Adavu footwork speeds 1-3."
                      className={inputCls}
                    />
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div>
                      <label className={labelCls}>Student Engagement Level</label>
                      <select
                        value={reportForm.student_engagement}
                        onChange={(e) => setReportForm(f => ({ ...f, student_engagement: e.target.value }))}
                        className={inputCls}
                      >
                        <option value="EXCELLENT">🌟 Excellent - Highly Active & Responsive</option>
                        <option value="GOOD">👍 Good - Attentive & Participative</option>
                        <option value="AVERAGE">👌 Average - Moderate Participation</option>
                        <option value="NEEDS_IMPROVEMENT">⚠️ Needs Improvement - Low Focus / Practice Required</option>
                      </select>
                    </div>

                    <div>
                      <label className={labelCls}>Areas of Improvement</label>
                      <input
                        type="text"
                        value={reportForm.areas_of_improvement}
                        onChange={(e) => setReportForm(f => ({ ...f, areas_of_improvement: e.target.value }))}
                        placeholder="e.g. Knee depth in Aramandi posture, hand mudra firmness."
                        className={inputCls}
                      />
                    </div>
                  </div>

                  <div>
                    <label className={labelCls}>Student Engagement & Observations</label>
                    <textarea
                      rows={2}
                      value={reportForm.engagement_notes}
                      onChange={(e) => setReportForm(f => ({ ...f, engagement_notes: e.target.value }))}
                      placeholder="e.g. Students responded well to the rhythmic clapping exercises. 2 students had questions about transition tempo."
                      className={inputCls}
                    />
                  </div>

                  <div>
                    <label className={labelCls}>Homework / Practice Instructions</label>
                    <textarea
                      rows={2}
                      value={reportForm.homework_instructions}
                      onChange={(e) => setReportForm(f => ({ ...f, homework_instructions: e.target.value }))}
                      placeholder="e.g. Practice Tattu Adavu steps 1-4 with metronome set to 60bpm and 80bpm for 15 minutes daily before next class."
                      className={inputCls}
                    />
                  </div>

                  {/* Mentor Review Notes Section (Editable by Mentor/Admin) */}
                  {(isFullAdmin || (reportTarget.batch_mentor_id && reportTarget.batch_mentor_id === currentUser?.id)) && (
                    <div className="pt-2 border-t border-white/10">
                      <label className="block text-[10px] font-semibold text-[#facc15] mb-1.5 uppercase tracking-wide flex items-center gap-1.5">
                        <MessageSquare className="w-3.5 h-3.5" /> Mentor Feedback & Remarks
                      </label>
                      <textarea
                        rows={2}
                        value={reportForm.mentor_feedback}
                        onChange={(e) => setReportForm(f => ({ ...f, mentor_feedback: e.target.value }))}
                        placeholder="e.g. Reviewed teacher notes. Excellent progress on Adavus. Approved for student visibility."
                        className="w-full px-3 py-2 bg-zinc-950 border border-[#facc15]/30 rounded-xl text-white text-sm focus:outline-none focus:border-[#facc15]"
                      />
                    </div>
                  )}

                  <div className="flex gap-2 pt-3 border-t border-white/5">
                    <button
                      type="button"
                      onClick={() => setReportTarget(null)}
                      className="px-4 py-2.5 bg-white/5 hover:bg-white/10 text-zinc-300 font-semibold rounded-xl transition-all text-xs"
                    >
                      Close
                    </button>
                    <button
                      type="submit"
                      disabled={reportSaving}
                      className="flex-1 py-2.5 bg-[#facc15] text-black font-bold rounded-xl hover:bg-yellow-500 transition-all text-xs disabled:opacity-50 flex items-center justify-center gap-2"
                    >
                      {reportSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
                      <span>{reportSaving ? "Saving..." : "Save Class Report"}</span>
                    </button>
                  </div>
                </form>
              </div>
            )}
          </Modal>
        )}
      </AnimatePresence>
    </div>
  );
}
