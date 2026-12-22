"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { Printer } from "lucide-react";
import CertificateRenderer, { CertificateTemplateData, DEFAULT_TEMPLATE } from "@/components/CertificateRenderer";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

interface Certificate {
  id: number;
  course_id: number;
  verification_id: string;
  learner_name_snapshot: string;
  course_title_snapshot: string;
  issued_at: string;
}

export default function CertificatePage() {
  const { courseId } = useParams();
  const [certificate, setCertificate] = useState<Certificate | null>(null);
  const [template, setTemplate] = useState<CertificateTemplateData>(DEFAULT_TEMPLATE);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      try {
        // 1. Fetch certificate
        const res = await fetch(`${API_BASE}/api/courses/certificates/course/${courseId}/`, {
          credentials: "include",
        });

        if (res.ok) {
          const certData = await res.json();
          setCertificate(certData);

          // 2. The design for this course (or the default design)
          try {
            const tRes = await fetch(`${API_BASE}/api/courses/certificate-template/?course_id=${courseId}`, {
              credentials: "include",
            });
            if (tRes.ok) {
              const tData = await tRes.json();
              setTemplate({ ...DEFAULT_TEMPLATE, ...tData });
            }
          } catch (e) {
            console.error("Using default certificate template", e);
          }
        } else if (res.status === 404) {
          const body = await res.json().catch(() => ({}));
          setError(
            body.error ||
              "This course is not yet complete -- finish every lesson and pass every required assessment to earn your certificate."
          );
        } else if (res.status === 403) {
          // 403 is either "not logged in" or "withheld by the academy" (code: certificate_inactive).
          const body = await res.json().catch(() => ({}));
          setError(
            body.code === "certificate_inactive" && body.error
              ? body.error
              : "Please log in to view your certificate."
          );
        } else if (res.status === 401) {
          setError("Please log in to view your certificate.");
        } else {
          setError("Something went wrong loading your certificate.");
        }
      } catch {
        setError("Could not connect to the server. Please try again.");
      } finally {
        setLoading(false);
      }
    };
    if (courseId) load();
  }, [courseId]);

  if (loading) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center">
        <div className="h-64 w-full max-w-2xl bg-zinc-900 animate-pulse rounded-3xl mx-6" />
      </div>
    );
  }

  if (error || !certificate) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center px-6">
        <div className="bg-zinc-900 border border-white/10 rounded-3xl p-8 text-center max-w-md">
          <p className="text-zinc-300 mb-4">{error}</p>
          <Link href="/dashboard" className="text-[#facc15] hover:text-white transition-colors text-sm font-semibold">
            Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-black text-white font-sans px-4 sm:px-6 pt-32 pb-12 print:bg-white print:p-0">
      <style>{`
        @media print {
          @page { size: A4 landscape; margin: 0; }
          body { background: white !important; margin: 0 !important; padding: 0 !important; }
          body * { visibility: hidden !important; }
          .certificate-print-area, .certificate-print-area * { visibility: visible !important; }
          .certificate-print-area { position: fixed !important; left: 0; top: 0; width: 1122px !important; margin: 0 !important; }
          .no-print { display: none !important; }
        }
      `}</style>

      {/* Top Action Bar */}
      <div className="max-w-5xl mx-auto no-print flex items-center justify-between mb-6">
        <Link href="/dashboard" className="text-sm text-zinc-400 hover:text-white transition-colors font-medium">
          &larr; Back to Dashboard
        </Link>
        <button
          onClick={() => window.print()}
          className="px-6 py-2.5 rounded-full bg-[#facc15] text-black text-sm font-bold hover:scale-[1.02] transition-transform shadow-lg shadow-[#facc15]/20 flex items-center gap-2"
        >
          <Printer className="w-4 h-4" />
          <span>Print / Save as PDF</span>
        </button>
      </div>

      {/* Dynamic Certificate Canvas */}
      <div className="max-w-5xl mx-auto certificate-print-area shadow-2xl">
        <CertificateRenderer
          template={template}
          learnerName={certificate.learner_name_snapshot}
          courseTitle={certificate.course_title_snapshot}
          issuedAt={certificate.issued_at}
          verificationId={certificate.verification_id}
          isPrintMode={false}
        />
      </div>

      {/* Verification Link */}
      <div className="max-w-5xl mx-auto no-print mt-6 text-center">
        <Link
          href={`/verify/${certificate.verification_id}`}
          className="text-xs text-zinc-500 hover:text-[#facc15] transition-colors"
        >
          Anyone can check this certificate at /verify/{certificate.verification_id}
        </Link>
      </div>
    </div>
  );
}
