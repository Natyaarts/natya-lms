"use client";

import { useEffect, useState } from "react";
import { fetchUnreadCount } from "@/lib/chatApi";

/** Number of unread messages, shown next to Chat in the teacher menu. */
export default function ChatUnreadPill() {
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    let active = true;
    const check = async () => {
      const count = await fetchUnreadCount();
      if (active) setUnread(count);
    };
    check();
    const timer = setInterval(check, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  if (unread <= 0) return null;
  return (
    <span
      className="ml-auto min-w-[20px] px-1.5 py-0.5 bg-[#facc15] text-black text-[10px] font-bold rounded-full text-center"
      aria-label={`${unread} unread messages`}
    >
      {unread > 99 ? "99+" : unread}
    </span>
  );
}
