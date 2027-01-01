"use client";

import { useEffect, useState, useRef } from "react";
import Link from "next/link";
import Image from "next/image";
import { Video, Calendar as CalendarIcon, List as ListIcon, ExternalLink, PlayCircle, CheckCircle2, Play, Film, X, Copy, Clock, FileText, Star, BookOpen, Sparkles, Loader2, MessageSquare } from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import MonthCalendar from "@/components/live-classes/MonthCalendar";
import { mergeTodayAndUpcoming } from "@/lib/upcomingClasses";
import { requestStaffJoinUrl, openPendingTab, navigatePendingTab, closePendingTab } from "@/lib/staffHostJoin";
import HistoricalRecordingsPanel from "@/components/admin/HistoricalRecordingsPanel";
import { hasRecording, recordingAccessErrorMessage, recordingAccessPath } from "@/lib/liveRecordingAccess";
import RequireSignIn from "@/components/auth/RequireSignIn";
import { attendanceStatusLabel, attendanceStatusTone, isAttendedStatus, normalizeAttendanceStatus, type AttendanceTone } from "@/lib/attendanceStatus";

const ATTENDANCE_TONE_STYLE: Record<AttendanceTone, string> = {
  success: "bg-green-500/10 text-green-400 border border-green-500/20",
  warning: "bg-yellow-500/10 text-yellow-400 border border-yellow-500/20",
  danger: "bg-red-500/10 text-red-400 border border-red-500/20",
  info: "bg-blue-500/10 text-blue-400 border border-blue-500/20",
  neutral: "bg-zinc-800 text-zinc-300 border border-white/10",
};

// Phase 2: student-facing live classes -- upcoming/today/completed/
// cancelled, a join button, and per-session attendance/recording access.
// Reuses the same role-scoped LiveClassViewSet API as the admin page; the
// backend already restricts a student to only classes they're assigned to.

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const PROVIDER_LABEL: Record<string, string> = { ZOOM: "Zoom", GOOGLE_MEET: "Google Meet", TEAMS: "Teams", OTHER: "Other" };
const STATUS_STYLE: Record<string, string> = {
  SCHEDULED: "bg-zinc-700/50 text-zinc-300 border border-white/10",
  LIVE: "bg-green-500/10 text-green-400 border border-green-500/20",
  COMPLETED: "bg-blue-500/10 text-blue-400 border border-blue-500/20",
  CANCELLED: "bg-red-500/10 text-red-400 border border-red-500/20",
};

// For students the server reports a class as LIVE once it opens for joining
// (also when the teacher started it directly in Zoom), and as SCHEDULED with
// no meeting link before that.
const STATUS_LABEL: Record<string, string> = {
  SCHEDULED: "UPCOMING",
  LIVE: "LIVE NOW",
};

export default function StudentLiveClassesPage() {
  return (
    <RequireSignIn>
      <LiveClasses />
    </RequireSignIn>
  );
}

function LiveClasses() {
  const [tab, setTab] = useState<"upcoming" | "completed" | "cancelled">("upcoming");
  const [view, setView] = useState<"list" | "calendar">("list");
  // History tab: this LMS's past classes, or recordings imported from the previous LMS.
  const [historySource, setHistorySource] = useState<"live" | "earlier">("live");
  const [classes, setClasses] = useState<any[]>([]);
  const [calendarClasses, setCalendarClasses] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attendanceById, setAttendanceById] = useState<Record<number, { status: string; duration_minutes: number }>>({});
  const [watchTarget, setWatchTarget] = useState<any>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isTeacher, setIsTeacher] = useState(false);
  const [recordingLoadingId, setRecordingLoadingId] = useState<number | null>(null);
  const activeHeartbeats = useRef<Record<number, NodeJS.Timeout>>({});

  const [reportTarget, setReportTarget] = useState<any>(null);
  const [reportData, setReportData] = useState<any>(null);
  const [reportLoading, setReportLoading] = useState(false);

  const openReportModal = async (lc: any) => {
    setReportTarget(lc);
    if (lc.report) {
      setReportData(lc.report);
      return;
    }
    setReportLoading(true);
    setReportData(null);
    try {
      const res = await authedFetch(`/api/courses/live-classes/${lc.id}/report/`);
      if (res.ok) {
        setReportData(await res.json());
      } else {
        setReportData(null);
      }
    } catch (e) {
      console.error(e);
      setReportData(null);
    } finally {
      setReportLoading(false);
    }
  };

  const authedFetch = (path: string, init?: RequestInit) =>
    fetch(`${API}${path}`, { credentials: "include", ...init });

  // While the server still sends recording_url (HIDE_STUDENT_RECORDING_URLS off),
  // everyone plays it exactly as before. When the link is hidden from students, the
  // server checks recording permission separately and returns a short-lived link.
  const openRecording = async (lc: { id: number; recording_url?: string | null } & Record<string, unknown>) => {
    if (lc.recording_url) {
      setWatchTarget(lc);
      return;
    }
    setRecordingLoadingId(lc.id);
    try {
      const res = await authedFetch(recordingAccessPath(lc.id));
      const data = await res.json().catch(() => null);
      if (res.ok && data?.url) {
        setWatchTarget({ ...lc, recording_url: data.url });
        return;
      }
      alert(recordingAccessErrorMessage(res.status));
    } catch {
      alert(recordingAccessErrorMessage(0));
    } finally {
      setRecordingLoadingId(null);
    }
  };

  const fetchClasses = async () => {
    setLoading(true);
    setError("");
    try {
      // "Today & Upcoming" is one tab: today's classes (so a class held
      // earlier today stays reachable) plus every upcoming/live class,
      // merged without duplicates, earliest first.
      if (tab === "upcoming") {
        const asList = async (res: Response) => {
          if (!res.ok) return [];
          const data = await res.json();
          return Array.isArray(data) ? data : data.results || [];
        };
        const [todayRes, upRes] = await Promise.all([
          authedFetch("/api/courses/live-classes/today/?page_size=100"),
          authedFetch("/api/courses/live-classes/upcoming/?page_size=100"),
        ]);
        if (!todayRes.ok && !upRes.ok) {
          setError("Failed to load your live classes.");
          return;
        }
        setClasses(mergeTodayAndUpcoming(await asList(todayRes), await asList(upRes)));
        return;
      }

      const path =
        tab === "completed"
          ? "/api/courses/live-classes/history/?page_size=100"
          : "/api/courses/live-classes/?status=CANCELLED&page_size=100";

      const res = await authedFetch(path);
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data) ? data : data.results || [];
        setClasses(list);
        if (tab === "completed") {
          list.forEach(async (lc: any) => {
            if (lc.is_recording_only) return; // an uploaded recording, not a live session: no attendance
            try {
              const aRes = await authedFetch(`/api/courses/live-classes/${lc.id}/attendance/`);
              if (aRes.ok) {
                const records = await aRes.json();
                if (records[0]) {
                  setAttendanceById((prev) => ({
                    ...prev,
                    [lc.id]: {
                      status: records[0].status,
                      duration_minutes: records[0].duration_minutes ?? 0,
                    },
                  }));
                }
              }
            } catch (e) {
              // ignore
            }
          });
        }
      } else {
        setError("Failed to load your live classes.");
      }
    } catch (err) {
      console.error(err);
      setError("Network error.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    authedFetch("/api/auth/user/")
      .then((res) => (res.ok ? res.json() : null))
      .then((u) => {
        if (u) {
          const admin = Boolean(u.is_superuser || u.is_staff);
          setIsAdmin(admin);
          setIsTeacher(!admin && Boolean(u.is_teacher));
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    fetchClasses();
    const interval = setInterval(fetchClasses, 30000);
    return () => clearInterval(interval);
  }, [tab]);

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
        setCalendarClasses([...(upData.results || upData), ...(histData.results || histData)]);
      } catch (err) {
        console.error(err);
      }
    })();
  }, [view]);

  const canJoin = (lc: any) => {
    if (lc.status === "LIVE") return true;
    if (lc.status !== "SCHEDULED") return false;
    const start = new Date(lc.scheduled_start).getTime();
    return Date.now() >= start - 10 * 60 * 1000; // joinable 10 min before start
  };

  const handleJoinClass = async (lc: any) => {
    // Teachers: host link only, via join/. Never fall back to the participant
    // link (Zoom would leave them on "Waiting for the host").
    if (isTeacher) {
      const pendingTab = openPendingTab();
      const result = await requestStaffJoinUrl(lc.id, authedFetch);
      if (result.ok) {
        navigatePendingTab(pendingTab, result.url);
      } else {
        closePendingTab(pendingTab);
        alert(result.error);
      }
      return;
    }
    try {
      const res = await authedFetch(`/api/courses/live-classes/${lc.id}/join/`, {
        method: "POST",
      });
      if (res.ok) {
        const data = await res.json();
        if (!activeHeartbeats.current[lc.id]) {
          activeHeartbeats.current[lc.id] = setInterval(async () => {
            try {
              await authedFetch(`/api/courses/live-classes/${lc.id}/heartbeat/`, {
                method: "POST",
              });
            } catch (err) {
              console.error("Heartbeat error", err);
            }
          }, 60000);
        }
        const targetUrl = data.meeting_url || lc.host_url || lc.meeting_url;
        if (targetUrl) {
          window.open(targetUrl, "_blank", "noopener,noreferrer");
          return;
        }
      }
    } catch (e) {
      console.error("Join tracking error", e);
    }
    const fallbackUrl = lc.host_url || lc.meeting_url;
    if (fallbackUrl) {
      window.open(fallbackUrl, "_blank", "noopener,noreferrer");
    }
  };

  useEffect(() => {
    return () => {
      Object.values(activeHeartbeats.current).forEach(clearInterval);
    };
  }, []);

  return (
    <div className="min-h-screen bg-black text-white font-sans pb-24">
      <div className="pt-32 px-6 max-w-5xl mx-auto">
        <div className="flex items-center gap-3 mb-8">
          <div className="w-10 h-10 rounded-full bg-[#facc15]/10 flex items-center justify-center text-[#facc15]">
            <Video className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-3xl font-bold">Live Classes</h1>
            <p className="text-xs text-zinc-400 mt-0.5">Attend scheduled sessions and watch recordings of past classes</p>
          </div>
        </div>

        <div className="flex items-center justify-between mb-6 flex-wrap gap-3">
          <div className="w-full sm:w-auto overflow-x-auto scrollbar-none pb-1">
            <div className="flex gap-1.5 sm:gap-2 p-1 bg-zinc-950 border border-white/5 rounded-xl w-max">
              {(["upcoming", "completed", "cancelled"] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={`px-3.5 sm:px-5 py-2 sm:py-2.5 rounded-lg text-xs sm:text-sm font-semibold transition-all capitalize shrink-0 ${
                    tab === t ? "bg-[#facc15] text-black shadow-sm" : "text-zinc-400 hover:text-white"
                  }`}
                >
                  {t === "upcoming" ? "Today & Upcoming" : t === "completed" ? "History / Past" : t}
                </button>
              ))}
            </div>
          </div>
          <div className="flex gap-2 p-1 bg-zinc-950 border border-white/5 rounded-xl w-max">
            <button onClick={() => setView("list")} className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${view === "list" ? "bg-white/10 text-white" : "text-zinc-500 hover:text-white"}`}>
              <ListIcon className="w-3.5 h-3.5" /> List
            </button>
            <button onClick={() => setView("calendar")} className={`px-3 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${view === "calendar" ? "bg-white/10 text-white" : "text-zinc-500 hover:text-white"}`}>
              <CalendarIcon className="w-3.5 h-3.5" /> Calendar
            </button>
          </div>
        </div>

        {tab === "completed" && view === "list" && (
          <div className="flex gap-1.5 p-1 mb-4 bg-zinc-950 border border-white/5 rounded-xl w-max" role="tablist" aria-label="Recording source">
            {([["live", "Past classes"], ["earlier", "Earlier recordings"]] as const).map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={historySource === key}
                onClick={() => setHistorySource(key)}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all ${
                  historySource === key ? "bg-white/10 text-white" : "text-zinc-500 hover:text-white"
                }`}
              >
                {key === "earlier" && <Film className="w-3.5 h-3.5" />} {label}
              </button>
            ))}
          </div>
        )}

        {view === "calendar" ? (
          <MonthCalendar classes={calendarClasses} />
        ) : tab === "completed" && historySource === "earlier" ? (
          <div className="bg-[#0a0a0a] border border-white/10 rounded-2xl overflow-hidden">
            <HistoricalRecordingsPanel />
          </div>
        ) : loading ? (
          <div className="text-center py-20 text-zinc-500 text-sm">Loading...</div>
        ) : error ? (
          <div className="text-center py-20 text-red-400 text-sm">{error}</div>
        ) : classes.length === 0 ? (
          <div className="text-center py-20 bg-[#0a0a0a] border border-white/10 rounded-3xl text-zinc-400 text-sm">
            {tab === "upcoming" ? "No classes today or coming up." : tab === "completed" ? "No past live classes." : "No cancelled live classes."}
          </div>
        ) : (
          <div className="space-y-3">
            {classes.map((lc: any) => (
              <div key={lc.id} className="bg-[#0a0a0a] border border-white/10 rounded-2xl p-5 flex items-center justify-between flex-wrap gap-4 hover:border-white/20 transition-colors">
                <div>
                  <div className="flex items-center gap-2 mb-1 flex-wrap">
                    <h3 className="font-bold text-white text-base">{lc.title}</h3>
                    <span className={`px-2 py-0.5 text-[10px] font-bold rounded ${STATUS_STYLE[lc.status] || ""}`}>{STATUS_LABEL[lc.status] || lc.status}</span>
                    {tab === "completed" && attendanceById[lc.id] && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`px-2 py-0.5 text-[10px] font-bold rounded flex items-center gap-1 ${ATTENDANCE_TONE_STYLE[attendanceStatusTone(attendanceById[lc.id].status)]}`}
                          title={normalizeAttendanceStatus(attendanceById[lc.id].status) === "NOT_VERIFIED" ? "Your attendance for this class has not been verified yet. This is not an absence." : undefined}
                        >
                          <CheckCircle2 className="w-3 h-3" /> Attendance: {attendanceStatusLabel(attendanceById[lc.id].status)}
                        </span>
                        {isAttendedStatus(attendanceById[lc.id].status) && (
                          <span className="px-2 py-0.5 text-[10px] font-medium rounded bg-zinc-800 text-zinc-300 border border-white/10 flex items-center gap-1">
                            <Clock className="w-3 h-3 text-yellow-400" />
                            Attended: {attendanceById[lc.id].duration_minutes || 0} min
                          </span>
                        )}
                      </div>
                    )}
                    {hasRecording(lc) && (
                      <span className="px-2 py-0.5 text-[10px] font-bold rounded bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                        <Film className="w-3 h-3" /> Recording Available
                      </span>
                    )}
                    {(lc.report_visible_to_students || lc.report) && (
                      <span className="px-2 py-0.5 text-[10px] font-bold rounded bg-[#facc15]/15 text-[#facc15] border border-[#facc15]/30 flex items-center gap-1">
                        <FileText className="w-3 h-3" /> Class Notes & Practice Guide
                      </span>
                    )}
                  </div>
                  {(lc.course_title || lc.batch_name) && (
                    <p className="text-xs text-zinc-300 font-medium mb-1">
                      {lc.course_title}{lc.course_title && lc.batch_name ? " · " : ""}{lc.batch_name}
                    </p>
                  )}
                  <p className="text-zinc-400 text-xs">
                    {new Date(lc.scheduled_start).toLocaleString()} &middot; {lc.duration_minutes} min &middot; {PROVIDER_LABEL[lc.meeting_provider] || lc.meeting_provider}
                  </p>
                  {lc.status === "CANCELLED" && lc.cancellation_reason && (
                    <p className="text-red-400/80 text-xs mt-1">Reason: {lc.cancellation_reason}</p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  {(lc.status === "LIVE" || lc.status === "SCHEDULED") && (lc.host_url || lc.meeting_url) && (
                    <button
                      type="button"
                      disabled={!canJoin(lc)}
                      onClick={() => handleJoinClass(lc)}
                      className={`px-4 py-2 rounded-xl text-sm font-bold flex items-center gap-2 transition-colors ${
                        canJoin(lc) ? "bg-[#facc15] text-black hover:bg-yellow-400 shadow-sm cursor-pointer" : "bg-zinc-800 text-zinc-500 cursor-not-allowed"
                      }`}
                    >
                      <PlayCircle className="w-4 h-4" /> {lc.status === "LIVE" ? (isAdmin && lc.host_url ? "Start as Host" : "Join Now") : (isAdmin && lc.host_url ? "Start Class" : "Join")}
                    </button>
                  )}
                  {lc.status === "SCHEDULED" && !lc.host_url && !lc.meeting_url && (
                    <span className="px-4 py-2 rounded-xl text-sm font-bold flex items-center gap-2 bg-zinc-800 text-zinc-300 border border-white/10">
                      <Clock className="w-4 h-4" /> Upcoming
                    </span>
                  )}
                  {lc.status === "COMPLETED" && (lc.report_visible_to_students || lc.report) && (
                    <button
                      type="button"
                      onClick={() => openReportModal(lc)}
                      className="px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 bg-[#facc15]/10 hover:bg-[#facc15]/20 text-[#facc15] border border-[#facc15]/30 transition-all shadow-sm"
                    >
                      <FileText className="w-4 h-4" /> View Notes & Feedback
                    </button>
                  )}
                  {lc.status === "COMPLETED" && hasRecording(lc) && (
                    <button
                      type="button"
                      onClick={() => openRecording(lc)}
                      disabled={recordingLoadingId === lc.id}
                      className="px-4 py-2 rounded-xl text-sm font-bold flex items-center gap-2 bg-emerald-500 text-black hover:bg-emerald-400 transition-colors shadow-sm disabled:opacity-60"
                    >
                      {recordingLoadingId === lc.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Play className="w-4 h-4 fill-current" />
                      )}{" "}
                      Watch Recording
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* ---------------- Watch Recording Video Player Modal ---------------- */}
      <AnimatePresence>
        {watchTarget && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex justify-center p-4 overflow-y-auto" onClick={() => setWatchTarget(null)}>
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              onClick={(e) => e.stopPropagation()}
              className="my-auto w-full max-w-3xl bg-zinc-900 border border-white/10 rounded-2xl overflow-hidden shadow-2xl flex flex-col"
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-white/5 shrink-0">
                <h3 className="font-bold text-white text-base truncate pr-4">
                  Session Recording -- {watchTarget.title}
                </h3>
                <button onClick={() => setWatchTarget(null)} className="p-1 rounded-lg hover:bg-white/5 text-zinc-400 hover:text-white">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <div className="p-5 space-y-4">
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
                    <span className="font-bold text-white">Class Video Recording</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(watchTarget.recording_url);
                        alert("Recording URL copied to clipboard!");
                      }}
                      className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white font-medium text-xs flex items-center gap-1.5 transition-colors"
                    >
                      <Copy className="w-3.5 h-3.5" /> Copy Link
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
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ---------------- Student Class Notes & Feedback Modal ---------------- */}
      <AnimatePresence>
        {reportTarget && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex justify-center p-4 overflow-y-auto" onClick={() => setReportTarget(null)}>
            <motion.div
              initial={{ opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96 }}
              onClick={(e) => e.stopPropagation()}
              className="my-auto w-full max-w-2xl bg-zinc-900 border border-white/10 rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[85vh]"
            >
              <div className="flex items-center justify-between px-5 py-4 border-b border-white/5 shrink-0 bg-[#121216]">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-xl bg-[#facc15]/10 border border-[#facc15]/20 flex items-center justify-center text-[#facc15]">
                    <FileText className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="font-bold text-white text-sm">
                      Class Notes & Practice Guide
                    </h3>
                    <p className="text-[11px] text-zinc-400">
                      {reportTarget.title} &middot; {new Date(reportTarget.scheduled_start).toLocaleDateString()}
                    </p>
                  </div>
                </div>
                <button onClick={() => setReportTarget(null)} className="p-1 rounded-lg hover:bg-white/5 text-zinc-400 hover:text-white">
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="p-5 overflow-y-auto space-y-4 text-xs">
                {reportLoading ? (
                  <div className="py-12 flex flex-col items-center justify-center gap-2.5 text-zinc-400">
                    <Loader2 className="w-6 h-6 animate-spin text-[#facc15]" />
                    <p>Loading class notes...</p>
                  </div>
                ) : !reportData ? (
                  <div className="py-10 text-center text-zinc-400">
                    <p>No published notes available for this session yet.</p>
                  </div>
                ) : (
                  <>
                    {/* Header Context Banner */}
                    <div className="p-3.5 rounded-xl bg-[#facc15]/5 border border-[#facc15]/20 flex items-center justify-between flex-wrap gap-2 text-[11px]">
                      <div className="flex items-center gap-2 text-zinc-300">
                        <span>Instructor: <strong className="text-white">{reportData.teacher_name || reportTarget.instructor_name || "Assigned Teacher"}</strong></span>
                        <span>&middot;</span>
                        <span>Reviewed by: <strong className="text-[#facc15]">{reportData.visible_to_students_toggled_by_name || "Batch Mentor"}</strong></span>
                      </div>
                      {reportData.engagement_display && (
                        <span className="px-2.5 py-0.5 rounded-md bg-[#facc15]/20 text-[#facc15] font-semibold flex items-center gap-1">
                          <Star className="w-3 h-3 fill-current" /> {reportData.engagement_display}
                        </span>
                      )}
                    </div>

                    {/* Topics Covered */}
                    <div className="p-4 rounded-xl bg-zinc-950 border border-white/5 space-y-1.5">
                      <div className="flex items-center gap-2 text-zinc-400 font-semibold uppercase tracking-wider text-[10px]">
                        <BookOpen className="w-3.5 h-3.5 text-[#facc15]" /> Topics Covered
                      </div>
                      <p className="text-zinc-200 text-xs leading-relaxed whitespace-pre-line font-medium">
                        {reportData.topics_covered}
                      </p>
                    </div>

                    {/* Homework / Practice Instructions */}
                    {reportData.homework_instructions && (
                      <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 space-y-1.5">
                        <div className="flex items-center gap-2 text-amber-400 font-semibold uppercase tracking-wider text-[10px]">
                          <Sparkles className="w-3.5 h-3.5 text-amber-400" /> Homework & Practice Instructions
                        </div>
                        <p className="text-zinc-200 text-xs leading-relaxed whitespace-pre-line font-medium">
                          {reportData.homework_instructions}
                        </p>
                      </div>
                    )}

                    {/* Areas for Improvement */}
                    {reportData.areas_of_improvement && (
                      <div className="p-4 rounded-xl bg-zinc-950 border border-white/5 space-y-1.5">
                        <div className="flex items-center gap-2 text-zinc-400 font-semibold uppercase tracking-wider text-[10px]">
                          <Star className="w-3.5 h-3.5 text-yellow-400" /> Technique Focus & Areas for Improvement
                        </div>
                        <p className="text-zinc-300 text-xs leading-relaxed whitespace-pre-line">
                          {reportData.areas_of_improvement}
                        </p>
                      </div>
                    )}

                    {/* Student Engagement & Session Observations */}
                    {reportData.engagement_notes && (
                      <div className="p-4 rounded-xl bg-zinc-950 border border-white/5 space-y-1.5">
                        <div className="flex items-center gap-2 text-zinc-400 font-semibold uppercase tracking-wider text-[10px]">
                          <MessageSquare className="w-3.5 h-3.5 text-zinc-400" /> Teacher's Session Observations
                        </div>
                        <p className="text-zinc-300 text-xs leading-relaxed whitespace-pre-line">
                          {reportData.engagement_notes}
                        </p>
                      </div>
                    )}

                    {/* Mentor Feedback & Review */}
                    {reportData.mentor_feedback && (
                      <div className="p-4 rounded-xl bg-purple-500/10 border border-purple-500/20 space-y-1.5">
                        <div className="flex items-center gap-2 text-purple-300 font-semibold uppercase tracking-wider text-[10px]">
                          <MessageSquare className="w-3.5 h-3.5 text-purple-400" /> Mentor Feedback
                        </div>
                        <p className="text-purple-100 text-xs leading-relaxed whitespace-pre-line italic">
                          "{reportData.mentor_feedback}"
                        </p>
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="p-4 bg-[#121216] border-t border-white/5 flex justify-end">
                <button
                  type="button"
                  onClick={() => setReportTarget(null)}
                  className="px-4 py-2 bg-[#facc15] text-black font-bold text-xs rounded-xl hover:bg-yellow-400 transition-colors shadow-sm"
                >
                  Done
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
