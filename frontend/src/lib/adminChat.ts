// Display helpers for the admin chat page (names, roles, times, day groups).
import type { AdminConversation, AdminMessage, AdminUser } from "@/lib/adminChatApi";

type Person = Partial<AdminUser> | null | undefined;

export type ChatType = AdminConversation["conversation_type"];

export const CHAT_TYPE_OPTIONS: { value: "ALL" | ChatType; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "DIRECT", label: "1-to-1" },
  { value: "BATCH_GROUP", label: "Class groups" },
  { value: "COURSE_GROUP", label: "Course groups" },
  { value: "SUPPORT", label: "Support" },
];

const TYPE_LABEL: Record<ChatType, string> = {
  DIRECT: "1-to-1",
  BATCH_GROUP: "Class group",
  COURSE_GROUP: "Course group",
  SUPPORT: "Support",
};

export const typeLabel = (t: ChatType | string) => TYPE_LABEL[t as ChatType] || t;

export const nameOf = (u: Person) =>
  (u?.full_name || `${u?.first_name || ""} ${u?.last_name || ""}`.trim() || u?.username || "Unknown").trim();

export const initialsOf = (u: Person) => {
  const parts = nameOf(u).split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || "?") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
};

/**
 * What the person is in class: teacher or mentor wins over admin access
 * (several mentors also have admin rights and used to show as "Admin").
 */
export function roleOf(u: Person): "Teacher & mentor" | "Teacher" | "Mentor" | "Admin" | "Student" {
  if (u?.is_teacher && u?.is_mentor) return "Teacher & mentor";
  if (u?.is_teacher || u?.role === "TEACHER") return "Teacher";
  if (u?.is_mentor || u?.role === "MENTOR") return "Mentor";
  if (u?.is_staff || u?.is_superuser || u?.role === "ADMIN") return "Admin";
  return "Student";
}

export const isStaff = (u: Person) => roleOf(u) !== "Student";

/** Students first, then staff; keeps the API order otherwise. */
export function peopleOf(conv: AdminConversation) {
  const all = (conv.participants || []).map((p) => p.user).filter(Boolean);
  return [...all.filter((u) => !isStaff(u)), ...all.filter((u) => isStaff(u))];
}

/** A readable name for the list and the header. */
export function conversationName(conv: AdminConversation) {
  if (conv.conversation_type === "DIRECT") {
    const names = peopleOf(conv).map(nameOf);
    if (names.length === 0) return conv.title || "1-to-1 chat";
    return names.slice(0, 2).join(" & ") + (names.length > 2 ? ` +${names.length - 2}` : "");
  }
  return conv.title || conv.course_title || (conv.batch ? `Batch #${conv.batch}` : typeLabel(conv.conversation_type));
}

export const batchText = (conv: AdminConversation) =>
  conv.batch ? `${conv.batch_name || "Batch"} #${conv.batch}` : "";

/** One short line under the name: kind of chat and who is in it. */
export function conversationMeta(conv: AdminConversation) {
  const members = conv.participants?.length || 0;
  if (conv.conversation_type === "DIRECT") {
    const roles = peopleOf(conv).map(roleOf);
    return roles.length ? `1-to-1 · ${roles.slice(0, 2).join(" ↔ ")}` : "1-to-1";
  }
  return [typeLabel(conv.conversation_type), batchText(conv), `${members} member${members === 1 ? "" : "s"}`]
    .filter(Boolean)
    .join(" · ");
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

const time = (d: Date) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });

/** List time: "2:14 pm" today, "Mon" this week, "7 Dec" this year, else "7 Dec 2025". */
export function listTime(iso?: string | null, now = new Date()) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (sameDay(d, now)) return time(d);
  const days = (new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() -
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86_400_000;
  if (days === 1) return "Yesterday";
  if (days > 1 && days < 7) return d.toLocaleDateString("en-IN", { weekday: "short" });
  return d.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Day heading in a chat: "Today", "Yesterday" or "Mon, 7 Dec 2026". */
export function dayLabel(iso: string, now = new Date()) {
  const d = new Date(iso);
  if (sameDay(d, now)) return "Today";
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "Yesterday";
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

export const messageTime = (iso: string) => time(new Date(iso));

export type ThreadItem =
  | { kind: "day"; key: string; label: string }
  | { kind: "message"; key: string; message: AdminMessage; showSender: boolean };

/**
 * Messages (oldest first) with a heading for each day; the sender's name is
 * shown on the first message of a run (same person, same day, within 10 minutes).
 */
export function threadItems(messages: AdminMessage[], now = new Date()): ThreadItem[] {
  const items: ThreadItem[] = [];
  let lastDay = "";
  let prev: AdminMessage | null = null;
  for (const m of messages) {
    const d = new Date(m.created_at);
    const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (day !== lastDay) {
      items.push({ kind: "day", key: `day-${day}`, label: dayLabel(m.created_at, now) });
      lastDay = day;
      prev = null;
    }
    const runContinues =
      !!prev &&
      prev.message_type !== "SYSTEM" &&
      prev.sender?.id === m.sender?.id &&
      d.getTime() - new Date(prev.created_at).getTime() < 10 * 60_000;
    items.push({ kind: "message", key: `m-${m.id}`, message: m, showSender: !runContinues });
    prev = m;
  }
  return items;
}

/** Adds older messages (a newest-first page) in front, oldest first, without duplicates. */
export function withOlder(current: AdminMessage[], newestFirstPage: AdminMessage[]) {
  const seen = new Set(current.map((m) => m.id));
  const older = [...newestFirstPage].reverse().filter((m) => !seen.has(m.id));
  return [...older, ...current];
}

/**
 * Which side a message sits on. 1-to-1: the first person (the student, if
 * any) on the left, the other on the right. Groups: teachers, mentors and
 * admins on the right, students on the left.
 */
export function sideOf(conv: AdminConversation, m: AdminMessage): "left" | "right" {
  if (conv.conversation_type === "DIRECT") {
    const first = peopleOf(conv)[0];
    return first && m.sender?.id === first.id ? "left" : "right";
  }
  return isStaff(m.sender) ? "right" : "left";
}
