import { describe, it, expect } from "vitest";
import type { AdminConversation, AdminMessage, AdminUser } from "@/lib/adminChatApi";
import {
  conversationMeta,
  conversationName,
  listTime,
  roleOf,
  sideOf,
  threadItems,
  withOlder,
} from "@/lib/adminChat";

// Synthetic data only.
const person = (id: number, name: string, flags: Partial<AdminUser> = {}): AdminUser => {
  const [first, ...rest] = name.split(" ");
  return {
    id,
    username: first.toLowerCase(),
    first_name: first,
    last_name: rest.join(" "),
    full_name: name,
    email: `${first.toLowerCase()}@example.com`,
    role: "STUDENT",
    is_teacher: false,
    is_mentor: false,
    is_student: false,
    is_staff: false,
    is_superuser: false,
    ...flags,
  };
};
const STUDENT = person(1, "Ananya Sharma", { is_student: true });
const MENTOR_WITH_ADMIN = person(2, "Guru Prasad", { is_mentor: true, is_staff: true, role: "ADMIN" });
const TEACHER = person(3, "Meera Nair", { is_teacher: true, role: "TEACHER" });

const conv = (type: AdminConversation["conversation_type"], users: AdminUser[], extra: Partial<AdminConversation> = {}): AdminConversation => ({
  id: `c-${type}`,
  conversation_type: type,
  conversation_type_display: type,
  title: "",
  course: null,
  course_title: null,
  batch: null,
  batch_name: null,
  last_message_at: null,
  last_message_preview: "",
  message_count: 0,
  created_at: "2026-12-01T05:00:00Z",
  updated_at: "2026-12-01T05:00:00Z",
  participants: users.map((user, i) => ({ id: i + 1, user, is_admin: false, is_muted: false, joined_at: "2026-12-01T05:00:00Z" })),
  ...extra,
});

const msg = (id: number, sender: AdminUser, at: Date, extra: Partial<AdminMessage> = {}): AdminMessage => ({
  id,
  conversation: "c",
  sender,
  content: `message ${id}`,
  message_type: "TEXT",
  has_attachment: false,
  is_deleted: false,
  created_at: at.toISOString(),
  ...extra,
});

describe("admin chat display helpers", () => {
  it("names the role someone has in class before admin access", () => {
    expect(roleOf(MENTOR_WITH_ADMIN)).toBe("Mentor");
    expect(roleOf(TEACHER)).toBe("Teacher");
    expect(roleOf(person(4, "Both Roles", { is_teacher: true, is_mentor: true }))).toBe("Teacher & mentor");
    expect(roleOf(person(5, "Office Admin", { is_staff: true, role: "ADMIN" }))).toBe("Admin");
    expect(roleOf(STUDENT)).toBe("Student");
  });

  it("names a 1-to-1 chat after its people (student first) and a group after its title", () => {
    const direct = conv("DIRECT", [MENTOR_WITH_ADMIN, STUDENT], { title: "" });
    expect(conversationName(direct)).toBe("Ananya Sharma & Guru Prasad");
    expect(conversationMeta(direct)).toBe("1-to-1 · Student ↔ Mentor");
    expect(conversationName(conv("DIRECT", [STUDENT, MENTOR_WITH_ADMIN, TEACHER]))).toBe("Ananya Sharma & Guru Prasad +1");

    const group = conv("BATCH_GROUP", [TEACHER, STUDENT, MENTOR_WITH_ADMIN], { title: "G 140 CMS", batch: 182, batch_name: "Group Batch" });
    expect(conversationName(group)).toBe("G 140 CMS");
    expect(conversationMeta(group)).toBe("Class group · Group Batch #182 · 3 members");
    expect(conversationName(conv("BATCH_GROUP", [], { batch: 182 }))).toBe("Batch #182");
  });

  it("shows list times like a messenger", () => {
    const now = new Date(2026, 11, 15, 18, 0);
    expect(listTime(new Date(2026, 11, 15, 9, 5).toISOString(), now)).toMatch(/9:05\s?am/i);
    expect(listTime(new Date(2026, 11, 14, 22, 0).toISOString(), now)).toBe("Yesterday");
    expect(listTime(new Date(2026, 11, 11, 10, 0).toISOString(), now)).toMatch(/^Fri/);
    expect(listTime(new Date(2026, 11, 7, 10, 0).toISOString(), now)).toBe("7 Dec");
    expect(listTime(new Date(2025, 11, 7, 10, 0).toISOString(), now)).toBe("7 Dec 2025");
    expect(listTime(null, now)).toBe("");
  });

  it("groups messages by day and shows the sender once per run", () => {
    const now = new Date(2026, 11, 15, 18, 0);
    const items = threadItems(
      [
        msg(1, STUDENT, new Date(2026, 11, 14, 20, 0)),
        msg(2, STUDENT, new Date(2026, 11, 15, 10, 0)),
        msg(3, STUDENT, new Date(2026, 11, 15, 10, 5)),
        msg(4, STUDENT, new Date(2026, 11, 15, 10, 20)),
        msg(5, MENTOR_WITH_ADMIN, new Date(2026, 11, 15, 10, 21)),
      ],
      now,
    );
    expect(items.map((i) => (i.kind === "day" ? i.label : `${i.message.id}:${i.showSender ? "name" : "-"}`))).toEqual([
      "Yesterday",
      "1:name",
      "Today",
      "2:name",
      "3:-",
      "4:name",
      "5:name",
    ]);
  });

  it("adds an older page in front, oldest first, without repeats", () => {
    const at = new Date(2026, 11, 15, 10, 0);
    const current = [msg(3, STUDENT, at), msg(4, STUDENT, at)];
    expect(withOlder(current, [msg(3, STUDENT, at), msg(2, STUDENT, at), msg(1, STUDENT, at)]).map((m) => m.id)).toEqual([1, 2, 3, 4]);
  });

  it("puts the student on the left in 1-to-1 chats and staff on the right in groups", () => {
    const at = new Date(2026, 11, 15, 10, 0);
    const direct = conv("DIRECT", [MENTOR_WITH_ADMIN, STUDENT]);
    expect(sideOf(direct, msg(1, STUDENT, at))).toBe("left");
    expect(sideOf(direct, msg(2, MENTOR_WITH_ADMIN, at))).toBe("right");
    const group = conv("BATCH_GROUP", [TEACHER, STUDENT]);
    expect(sideOf(group, msg(3, TEACHER, at))).toBe("right");
    expect(sideOf(group, msg(4, STUDENT, at))).toBe("left");
  });
});
