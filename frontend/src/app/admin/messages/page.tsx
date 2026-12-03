"use client";

import { Suspense } from "react";
import ChatWorkspace from "@/components/chat/ChatWorkspace";

/** Chat for teachers and mentors, inside the staff portal. */
export default function TeacherMessagesPage() {
  return (
    <Suspense
      fallback={
        <div className="py-24 flex items-center justify-center">
          <div className="w-8 h-8 rounded-full border-2 border-[#facc15] border-t-transparent animate-spin" />
        </div>
      }
    >
      <ChatWorkspace embedded />
    </Suspense>
  );
}
