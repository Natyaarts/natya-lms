import { describe, expect, it } from "vitest";
import type { ChatGroup, Conversation, UserMinimal } from "./chatApi";
import {
  conversationDisplay,
  courseOptions,
  findDirectConversation,
  findGroupConversation,
  personName,
  personRole,
  studentCourses,
  visibleGroups,
  visiblePeople,
} from "./chatDirectory";

const person = (id: number, first: string, extra: Partial<UserMinimal> = {}): UserMinimal => ({
  id,
  username: `user${id}`,
  first_name: first,
  last_name: "",
  email: "",
  ...extra,
});

const group = (batch_id: number, label: string, extra: Partial<ChatGroup> = {}): ChatGroup => ({
  batch_id,
  course_id: batch_id,
  course_title: label,
  label,
  is_group: true,
  student_count: 2,
  student_ids: [1, 2],
  conversation_id: null,
  ...extra,
});

const conversation = (id: string, extra: Partial<Conversation> = {}): Conversation => ({
  id,
  conversation_type: "DIRECT",
  title: "",
  created_at: "",
  updated_at: "",
  participants: [],
  unread_count: 0,
  ...extra,
});

describe("chat directory", () => {
  it("names people and says who they are", () => {
    expect(personName(person(1, "Asha", { last_name: "R" }))).toBe("Asha R");
    expect(personName(person(2, ""))).toBe("user2");
    expect(personRole(person(1, "A", { role: "MENTOR" }))).toBe("MENTOR");
    expect(personRole(person(1, "A", { is_teacher: true, is_mentor: true }))).toBe("TEACHER");
    expect(personRole(person(1, "A", { is_mentor: true }))).toBe("MENTOR");
    expect(personRole(person(1, "A", { is_student: true }))).toBe("STUDENT");
    expect(personRole(person(1, "A"))).toBe("STAFF");
  });

  it("shows a person's chat by name and a class group by its title", () => {
    expect(conversationDisplay(conversation("a", { other_participant: person(1, "asha", { is_student: true }) }))).toEqual({
      name: "asha",
      role: "STUDENT",
      initial: "A",
    });
    expect(conversationDisplay(conversation("b", { conversation_type: "BATCH_GROUP", title: "G 183 CMS" }))).toEqual({
      name: "G 183 CMS",
      role: "CLASS GROUP",
      initial: "G",
    });
    expect(conversationDisplay(conversation("c", { conversation_type: "BATCH_GROUP" })).name).toBe("Class group");
  });

  it("lists only classes with a group chat and searches them", () => {
    const groups = [group(1, "G 183 CMS"), group(2, "DIPLOMA CM 10"), group(3, "Aaren Individual", { is_group: false })];
    expect(visibleGroups(groups, "").map((g) => g.batch_id)).toEqual([1, 2]);
    expect(visibleGroups(groups, " diploma ").map((g) => g.batch_id)).toEqual([2]);
  });

  it("offers each course once, with all its students", () => {
    const groups = [
      group(1, "G 183 CMS", { course_id: 7 }),
      group(2, "G 183 CMS", { course_id: 7, student_ids: [2, 3] }),
      group(3, "Aaren Individual", { course_id: 5, is_group: false, student_ids: [9] }),
    ];
    expect(courseOptions(groups)).toEqual([
      { courseId: 5, title: "Aaren Individual", studentIds: [9] },
      { courseId: 7, title: "G 183 CMS", studentIds: [1, 2, 3] },
    ]);
  });

  it("knows which courses a student is in", () => {
    const of = studentCourses([
      group(1, "G 183 CMS", { student_ids: [1, 2] }),
      group(2, "Aaren Individual", { is_group: false, student_ids: [2] }),
    ]);
    expect(of.get(1)).toEqual(["G 183 CMS"]);
    expect(of.get(2)).toEqual(["Aaren Individual", "G 183 CMS"]);
    expect(of.get(3)).toBeUndefined();
  });

  it("narrows students by course and by search", () => {
    const people = [person(1, "Asha"), person(2, "Banu"), person(3, "Chitra")];
    expect(visiblePeople(people, "", null)).toHaveLength(3);
    expect(visiblePeople(people, "", [2, 3]).map((p) => p.id)).toEqual([2, 3]);
    expect(visiblePeople(people, "chi", [2, 3]).map((p) => p.id)).toEqual([3]);
    expect(visiblePeople(people, "user2", null).map((p) => p.id)).toEqual([2]);
  });

  it("finds the chat that already exists", () => {
    const chats = [
      conversation("d1", { other_participant: person(1, "Asha") }),
      conversation("g1", { conversation_type: "BATCH_GROUP", batch: 4 }),
    ];
    expect(findDirectConversation(chats, 1)?.id).toBe("d1");
    expect(findDirectConversation(chats, 2)).toBeUndefined();
    expect(findGroupConversation(chats, group(4, "x"))?.id).toBe("g1");
    expect(findGroupConversation(chats, group(5, "x", { conversation_id: "g1" }))?.id).toBe("g1");
    expect(findGroupConversation(chats, group(5, "x"))).toBeUndefined();
  });
});
