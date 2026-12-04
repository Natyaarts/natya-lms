"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import ExamForm from "@/components/exams/ExamForm";
import { cardCls, KIND_ICONS, KindPill } from "@/components/exams/ui";
import { EXAM_KINDS } from "@/lib/exams";
import type { ExamKind } from "@/lib/examsApi";

export default function NewExamPage() {
  const router = useRouter();
  const [kind, setKind] = useState<ExamKind | null>(null);

  return (
    <div className="max-w-3xl mx-auto pb-20 space-y-6">
      <Link href="/admin/exams" className="inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white">
        <ArrowLeft className="w-4 h-4" /> Exams
      </Link>
      <div>
        <h1 className="text-3xl font-bold">New exam</h1>
        <p className="text-sm text-zinc-500 mt-1">
          {kind ? "Students see nothing until you publish it." : "What kind of exam is it?"}
        </p>
      </div>

      {kind === null ? (
        <div className="grid gap-4 sm:grid-cols-2">
          {EXAM_KINDS.map((k) => {
            const Icon = KIND_ICONS[k.value];
            return (
              <button
                key={k.value}
                type="button"
                onClick={() => setKind(k.value)}
                className={`${cardCls} p-5 text-left flex flex-col items-start hover:border-[#facc15]/50 transition-colors`}
              >
                <span className="w-10 h-10 rounded-full bg-[#facc15]/10 text-[#facc15] flex items-center justify-center mb-3">
                  <Icon className="w-5 h-5" aria-hidden="true" />
                </span>
                <span className="block text-base font-bold text-white">{k.label}</span>
                <span className="block text-sm text-zinc-400 mt-1">{k.note}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className={`${cardCls} p-5 sm:p-6 space-y-6`}>
          <KindPill kind={kind} />
          <ExamForm
            kind={kind}
            onSaved={(exam) => router.push(`/admin/exams/${exam.id}`)}
            onCancel={() => setKind(null)}
          />
        </div>
      )}
    </div>
  );
}
