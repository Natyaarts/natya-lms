"use client";

import { BookOpen, Headset, Users } from "lucide-react";
import type { AdminConversation, AdminUser } from "@/lib/adminChatApi";
import { initialsOf, isStaff, peopleOf, roleOf } from "@/lib/adminChat";

type Person = Partial<AdminUser> | null | undefined;

const ROLE_TAG: Record<ReturnType<typeof roleOf>, string> = {
  "Teacher & mentor": "bg-indigo-500/10 text-indigo-300 border-indigo-500/20",
  Teacher: "bg-indigo-500/10 text-indigo-300 border-indigo-500/20",
  Mentor: "bg-teal-500/10 text-teal-300 border-teal-500/20",
  Admin: "bg-amber-500/10 text-amber-300 border-amber-500/20",
  Student: "bg-white/5 text-zinc-400 border-white/10",
};

export function RoleTag({ user }: { user: Person }) {
  const role = roleOf(user);
  return (
    <span className={`inline-flex items-center px-1.5 py-px rounded-md border text-[10px] font-semibold whitespace-nowrap ${ROLE_TAG[role]}`}>
      {role}
    </span>
  );
}

/** Yellow for teachers, mentors and admins; grey for students. */
const toneOf = (user: Person) => (isStaff(user) ? "bg-[#facc15]/15 text-[#facc15]" : "bg-zinc-700/60 text-zinc-200");

export function PersonAvatar({ user }: { user: Person }) {
  return (
    <span
      aria-hidden="true"
      className={`w-8 h-8 text-[11px] ${toneOf(user)} rounded-full flex items-center justify-center font-bold shrink-0 select-none`}
    >
      {initialsOf(user)}
    </span>
  );
}

/**
 * 1-to-1: one circle split in two, each half with one person's initial
 * (student left, teacher or mentor right). Groups: an icon tile per kind of group.
 */
export function ChatAvatar({ conv }: { conv: AdminConversation }) {
  const box = "w-10 h-10";
  if (conv.conversation_type === "DIRECT") {
    const [a, b] = peopleOf(conv);
    if (!b) {
      return (
        <span aria-hidden="true" className={`${box} ${toneOf(a)} rounded-full flex items-center justify-center text-xs font-bold shrink-0 select-none`}>
          {initialsOf(a)}
        </span>
      );
    }
    return (
      <span aria-hidden="true" className={`${box} rounded-full overflow-hidden flex shrink-0 select-none text-[13px] font-bold`}>
        <span className={`flex-1 flex items-center justify-center ${toneOf(a)}`}>{initialsOf(a)[0]}</span>
        <span className={`flex-1 flex items-center justify-center border-l-2 border-zinc-900 ${toneOf(b)}`}>{initialsOf(b)[0]}</span>
      </span>
    );
  }
  // Plain line icons on a neutral tile: people for a class group, a book for a course group, a headset for support.
  const Icon = conv.conversation_type === "BATCH_GROUP" ? Users : conv.conversation_type === "COURSE_GROUP" ? BookOpen : Headset;
  return (
    <span aria-hidden="true" className={`${box} rounded-xl border border-white/10 bg-zinc-800 text-zinc-300 flex items-center justify-center shrink-0`}>
      <Icon className="w-[18px] h-[18px]" />
    </span>
  );
}
