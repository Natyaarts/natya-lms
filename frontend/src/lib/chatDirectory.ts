import type { ChatGroup, Conversation, UserMinimal } from "./chatApi";

/** Longest list drawn at once; the search box finds the rest. */
export const MAX_VISIBLE_PEOPLE = 100;

type Person = Pick<UserMinimal, "first_name" | "last_name" | "username"> & Partial<UserMinimal>;

export function personName(p: Person): string {
  return [p.first_name, p.last_name].filter(Boolean).join(" ").trim() || p.username || "User";
}

export function personRole(p: Person): string {
  if (p.role) return p.role;
  if (p.is_mentor && !p.is_teacher) return "MENTOR";
  if (p.is_teacher) return "TEACHER";
  if (p.is_student) return "STUDENT";
  return "STAFF";
}

export function isGroupChat(c: Conversation): boolean {
  return c.conversation_type === "BATCH_GROUP" || c.conversation_type === "COURSE_GROUP";
}

/** Name, tag and avatar letter of a conversation row. */
export function conversationDisplay(c: Conversation): { name: string; role: string; initial: string } {
  if (c.other_participant) {
    const name = personName(c.other_participant);
    return { name, role: personRole(c.other_participant), initial: name[0].toUpperCase() };
  }
  const name = c.title || (isGroupChat(c) ? "Class group" : "Conversation");
  return { name, role: isGroupChat(c) ? "CLASS GROUP" : "GROUP", initial: name[0].toUpperCase() };
}

function matches(text: string, query: string): boolean {
  return text.toLowerCase().includes(query.trim().toLowerCase());
}

/** The teacher's classes that have a group chat, matching the search. */
export function visibleGroups(groups: ChatGroup[], query: string): ChatGroup[] {
  return groups.filter((g) => g.is_group && matches(g.label, query));
}

/** Courses to narrow the student list by: each course once, with all its students. */
export function courseOptions(groups: ChatGroup[]): { courseId: number; title: string; studentIds: number[] }[] {
  const byCourse = new Map<number, { courseId: number; title: string; ids: Set<number> }>();
  for (const g of groups) {
    const entry = byCourse.get(g.course_id) ?? { courseId: g.course_id, title: g.course_title, ids: new Set<number>() };
    g.student_ids.forEach((id) => entry.ids.add(id));
    byCourse.set(g.course_id, entry);
  }
  return Array.from(byCourse.values())
    .map(({ courseId, title, ids }) => ({ courseId, title, studentIds: Array.from(ids) }))
    .sort((a, b) => a.title.localeCompare(b.title));
}

/** Course titles of each student, to tell apart students with the same name. */
export function studentCourses(groups: ChatGroup[]): Map<number, string[]> {
  const byStudent = new Map<number, string[]>();
  for (const course of courseOptions(groups)) {
    for (const id of course.studentIds) byStudent.set(id, [...(byStudent.get(id) ?? []), course.title]);
  }
  return byStudent;
}

/** People the user may message, narrowed by course (null = everyone) and search. */
export function visiblePeople(people: UserMinimal[], query: string, studentIds: number[] | null): UserMinimal[] {
  const allowed = studentIds ? new Set(studentIds) : null;
  return people.filter(
    (p) => (!allowed || allowed.has(p.id)) && matches(`${personName(p)} ${p.username || ""}`, query),
  );
}

export function findDirectConversation(conversations: Conversation[], personId: number): Conversation | undefined {
  return conversations.find((c) => c.conversation_type === "DIRECT" && c.other_participant?.id === personId);
}

export function findGroupConversation(conversations: Conversation[], group: ChatGroup): Conversation | undefined {
  return conversations.find(
    (c) =>
      c.conversation_type === "BATCH_GROUP" &&
      (group.conversation_id ? String(c.id) === group.conversation_id : c.batch === group.batch_id),
  );
}
