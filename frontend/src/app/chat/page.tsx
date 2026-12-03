"use client";

import { Suspense } from "react";
import ChatWorkspace from "@/components/chat/ChatWorkspace";

export default function ChatPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-black text-white flex items-center justify-center">
          <div className="w-8 h-8 rounded-full border-2 border-[#facc15] border-t-transparent animate-spin" />
        </div>
      }
    >
      <ChatWorkspace />
    </Suspense>
  );
}
