"use client";

import { useEffect, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Award,
  Palette,
  FileText,
} from "lucide-react";
import CertificateDesigner from "@/components/admin/CertificateDesigner";
import CertificateIssuingSwitch from "@/components/admin/CertificateIssuingSwitch";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const PAGE_SIZE = 10;

function getCsrfToken() {
  if (typeof document === "undefined") return "";
  const match = document.cookie.match(/csrftoken=([^;]+)/);
  return match ? match[1] : "";
}

interface CertStudentRef {
  id: number;
  username: string;
}

interface Certificate {
  id: number;
  course_id: number;
  verification_id: string;
  learner_name_snapshot: string;
  course_title_snapshot: string;
  issued_at: string;
  student: CertStudentRef;
  is_active: boolean;
  status_changed_at: string | null;
}

interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export default function AdminCertificatesPage() {
  const [activeTab, setActiveTab] = useState<"designer" | "issued">("designer");

  // Issued Certificates State
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [issuedLoading, setIssuedLoading] = useState(true);
  const [issuedError, setIssuedError] = useState("");
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [studentIdFilter, setStudentIdFilter] = useState("");
  const [courseIdFilter, setCourseIdFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | "true" | "false">("");
  const [togglingId, setTogglingId] = useState<number | null>(null);

  // Fetch Issued Certificates
  const fetchCertificates = async () => {
    setIssuedLoading(true);
    setIssuedError("");
    try {
      const params = new URLSearchParams({ page: page.toString() });
      if (studentIdFilter) params.set("student_id", studentIdFilter);
      if (courseIdFilter) params.set("course_id", courseIdFilter);
      if (statusFilter) params.set("is_active", statusFilter);

      const res = await fetch(`${API_BASE}/api/courses/admin/certificates/?${params.toString()}`, {
        credentials: "include",
      });
      if (res.ok) {
        const data: PaginatedResponse<Certificate> = await res.json();
        setCertificates(data.results || []);
        setTotalCount(data.count || 0);
      } else {
        setIssuedError("Failed to fetch issued certificates.");
      }
    } catch {
      setIssuedError("Network error fetching issued certificates.");
    } finally {
      setIssuedLoading(false);
    }
  };

  useEffect(() => {
    fetchCertificates();
  }, []);

  useEffect(() => {
    if (activeTab === "issued") {
      fetchCertificates();
    }
  }, [page, activeTab]);

  // Turn one issued certificate on or off. Inactive = hidden from the student
  // and reported as not valid on the public verification page.
  const handleToggleActive = async (c: Certificate) => {
    const next = !c.is_active;
    if (
      !next &&
      !confirm(
        `Deactivate the certificate for ${c.learner_name_snapshot} (${c.course_title_snapshot})?

` +
          "The student will no longer see or download it, and its verification link will show it as not valid. " +
          "You can turn it back on at any time."
      )
    ) {
      return;
    }
    setTogglingId(c.id);
    setIssuedError("");
    try {
      const res = await fetch(`${API_BASE}/api/courses/admin/certificates/${c.id}/status/`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-CSRFToken": getCsrfToken(),
        },
        credentials: "include",
        body: JSON.stringify({ is_active: next }),
      });
      if (res.ok) {
        const updated: Certificate = await res.json();
        setCertificates((prev) => prev.map((x) => (x.id === c.id ? { ...x, ...updated } : x)));
      } else {
        const body = await res.json().catch(() => ({}));
        setIssuedError(body.error || body.detail || "Could not update the certificate status.");
      }
    } catch {
      setIssuedError("Network error updating the certificate status.");
    } finally {
      setTogglingId(null);
    }
  };

  const handleFilterSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchCertificates();
  };

  const totalPages = Math.ceil(totalCount / PAGE_SIZE) || 1;

  return (
    <div className="max-w-7xl mx-auto pb-20 font-sans text-white px-4 sm:px-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
        <div>
          <h1 className="text-3xl font-extrabold flex items-center gap-3">
            <span className="p-2 rounded-xl bg-[#facc15]/10 text-[#facc15]">
              <Award className="w-7 h-7" />
            </span>
            Certificates
          </h1>
          <p className="text-zinc-400 text-sm mt-1">
            Design the certificate students receive when they complete a course, and manage issued certificates.
          </p>
        </div>

        {/* Tab Toggle Switch */}
        <div className="flex bg-zinc-900 border border-white/10 p-1 rounded-2xl shrink-0">
          <button
            onClick={() => setActiveTab("designer")}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 ${
              activeTab === "designer"
                ? "bg-[#facc15] text-black shadow-lg shadow-[#facc15]/10"
                : "text-zinc-400 hover:text-white"
            }`}
          >
            <Palette className="w-4 h-4" />
            Design
          </button>
          <button
            onClick={() => setActiveTab("issued")}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 ${
              activeTab === "issued"
                ? "bg-[#facc15] text-black shadow-lg shadow-[#facc15]/10"
                : "text-zinc-400 hover:text-white"
            }`}
          >
            <FileText className="w-4 h-4" />
            Issued certificates ({totalCount})
          </button>
        </div>
      </div>

      <CertificateIssuingSwitch />

      {/* ========================================================================= */}
      {/* TAB 1: CERTIFICATE DESIGNER (WYSIWYG STUDIO) */}
      {/* ========================================================================= */}
      {activeTab === "designer" && <CertificateDesigner />}

      {/* ========================================================================= */}
      {/* TAB 2: ISSUED CERTIFICATES AUDIT LIST */}
      {/* ========================================================================= */}
      {activeTab === "issued" && (
        <div className="space-y-6">
          {issuedError && (
            <div className="bg-red-500/10 border border-red-500/20 text-red-400 p-4 rounded-xl text-sm">
              {issuedError}
            </div>
          )}

          {/* Filters Row */}
          <form onSubmit={handleFilterSubmit} className="flex flex-col md:flex-row gap-4">
            <input
              type="number"
              placeholder="Filter by student ID..."
              value={studentIdFilter}
              onChange={(e) => setStudentIdFilter(e.target.value)}
              className="w-full md:w-56 bg-zinc-900 border border-white/5 rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-[#facc15] placeholder:text-zinc-500"
            />
            <input
              type="number"
              placeholder="Filter by course ID..."
              value={courseIdFilter}
              onChange={(e) => setCourseIdFilter(e.target.value)}
              className="w-full md:w-56 bg-zinc-900 border border-white/5 rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-[#facc15] placeholder:text-zinc-500"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as "" | "true" | "false")}
              aria-label="Filter by certificate status"
              className="w-full md:w-44 bg-zinc-900 border border-white/5 rounded-xl px-4 py-3 text-sm text-white focus:outline-none focus:border-[#facc15]"
            >
              <option value="">All statuses</option>
              <option value="true">Active only</option>
              <option value="false">Inactive only</option>
            </select>
            <button
              type="submit"
              className="px-5 py-3 bg-zinc-900 border border-white/10 hover:bg-zinc-800 text-sm font-semibold rounded-xl transition-all"
            >
              Apply Filters
            </button>
          </form>

          {/* Table */}
          <div className="bg-zinc-900 border border-white/10 rounded-2xl overflow-hidden shadow-2xl">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-white/5 border-b border-white/10 text-zinc-400 uppercase tracking-wider">
                    <th className="p-4 font-semibold">Learner Name</th>
                    <th className="p-4 font-semibold">Student Username</th>
                    <th className="p-4 font-semibold">Course Title</th>
                    <th className="p-4 font-semibold">Verification ID</th>
                    <th className="p-4 font-semibold">Issued At</th>
                    <th className="p-4 font-semibold">Status</th>
                    <th className="p-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5 text-zinc-300">
                  {issuedLoading ? (
                    <tr>
                      <td colSpan={7} className="p-16 text-center text-zinc-500">
                        <div className="flex flex-col items-center justify-center gap-3">
                          <div className="w-6 h-6 border-2 border-[#facc15] border-t-transparent rounded-full animate-spin" />
                          <span className="text-sm">Loading certificates...</span>
                        </div>
                      </td>
                    </tr>
                  ) : certificates.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-16 text-center text-zinc-500 text-sm">
                        No certificates found. When issuing is on, students get a certificate when they complete
                        all required lessons and assessments.
                      </td>
                    </tr>
                  ) : (
                    certificates.map((c) => (
                      <tr key={c.id} className={`hover:bg-white/5 transition-colors ${c.is_active ? "" : "opacity-70"}`}>
                        <td className="p-4 font-bold text-white text-sm">{c.learner_name_snapshot}</td>
                        <td className="p-4 text-zinc-400">{c.student.username}</td>
                        <td className="p-4 text-zinc-400 max-w-xs truncate">{c.course_title_snapshot}</td>
                        <td className="p-4 font-mono text-xs text-[#facc15] select-all">{c.verification_id}</td>
                        <td className="p-4 text-zinc-400">{new Date(c.issued_at).toLocaleString()}</td>
                        <td className="p-4">
                          <div className="flex items-center gap-2 whitespace-nowrap">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={c.is_active}
                              aria-label={`${c.is_active ? "Deactivate" : "Activate"} certificate for ${c.learner_name_snapshot}`}
                              title={c.is_active ? "Active - click to deactivate" : "Inactive - click to activate"}
                              disabled={togglingId === c.id}
                              onClick={() => handleToggleActive(c)}
                              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 disabled:cursor-wait focus:outline-none focus-visible:ring-2 focus-visible:ring-[#facc15] ${
                                c.is_active ? "bg-green-500 border-green-500" : "bg-zinc-700 border-white/10"
                              }`}
                            >
                              <span
                                className={`inline-block h-4 w-4 rounded-full bg-[#ffffff] shadow transition-transform ${
                                  c.is_active ? "translate-x-6" : "translate-x-1"
                                }`}
                              />
                            </button>
                            <span className={`text-xs font-semibold ${c.is_active ? "text-green-400" : "text-zinc-500"}`}>
                              {togglingId === c.id ? "Saving..." : c.is_active ? "Active" : "Inactive"}
                            </span>
                          </div>
                        </td>
                        <td className="p-4 text-right">
                          <a
                            href={`/verify/${c.verification_id}`}
                            target="_blank"
                            rel="noreferrer"
                            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-[#facc15] font-semibold text-xs border border-white/5 transition-colors"
                          >
                            Verify & View ↗
                          </a>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Pagination Footer */}
          {!issuedLoading && totalPages > 1 && (
            <div className="flex items-center justify-between mt-6">
              <div className="text-xs text-zinc-500">
                Showing Page <span className="font-semibold text-white">{page}</span> of{" "}
                <span className="font-semibold text-white">{totalPages}</span> ({totalCount} total entries)
              </div>
              <div className="flex gap-2">
                <button
                  disabled={page === 1}
                  onClick={() => setPage(page - 1)}
                  className="p-2 bg-zinc-900 border border-white/10 hover:bg-zinc-800 disabled:opacity-30 rounded-xl text-zinc-400 hover:text-white transition-all inline-flex items-center"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  disabled={page === totalPages}
                  onClick={() => setPage(page + 1)}
                  className="p-2 bg-zinc-900 border border-white/10 hover:bg-zinc-800 disabled:opacity-30 rounded-xl text-zinc-400 hover:text-white transition-all inline-flex items-center"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
