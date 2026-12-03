import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ChatWorkspace from "./ChatWorkspace";
import * as chatApi from "@/lib/chatApi";

const auth = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/context/AuthContext", () => ({ useAuth: () => auth.value }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/chatApi", async (original) => ({
  ...(await original<typeof chatApi>()),
  fetchConversations: vi.fn(),
  fetchMessages: vi.fn(),
  fetchChatGroups: vi.fn(),
  fetchDirectChatRecipients: vi.fn(),
  createDirectConversation: vi.fn(),
  openClassGroup: vi.fn(),
  sendMessageWithProgress: vi.fn(),
  markConversationRead: vi.fn(),
}));
const api = vi.mocked(chatApi);

const asha = { id: 11, username: "+910000000001", first_name: "Asha", last_name: "R", email: "" };
const banu = { id: 12, username: "+910000000002", first_name: "Banu", last_name: "", email: "" };
const base = { title: "", created_at: "", updated_at: "", participants: [], unread_count: 0 };
const ashaChat = { ...base, id: "d1", conversation_type: "DIRECT" as const, other_participant: { ...asha, is_student: true } };
const classChat = { ...base, id: "g1", conversation_type: "BATCH_GROUP" as const, title: "G 183 CMS", batch: 5 };
const groups = [
  { batch_id: 5, course_id: 1, course_title: "G 183 CMS", label: "G 183 CMS", is_group: true, student_count: 2, student_ids: [11, 12], conversation_id: null },
  { batch_id: 6, course_id: 2, course_title: "DIPLOMA CM 10", label: "DIPLOMA CM 10", is_group: true, student_count: 1, student_ids: [12], conversation_id: null },
  { batch_id: 7, course_id: 3, course_title: "Aaren Individual", label: "Aaren Individual", is_group: false, student_count: 1, student_ids: [11], conversation_id: null },
];
const message = (id: number, sender: object, extra: object = {}) =>
  ({ id, conversation: "g1", sender, content: "Hello", message_type: "TEXT", has_attachment: false, is_deleted: false, created_at: "2026-12-03T10:00:00Z", ...extra }) as chatApi.Message;

function signIn(user: object | null) {
  auth.value = {
    user,
    isAuthenticated: !!user,
    loading: false,
    refreshUser: vi.fn().mockResolvedValue(undefined),
  };
}

const teacher = { id: 1, username: "athira", is_teacher: true };

describe("ChatWorkspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    signIn(teacher);
    api.fetchConversations.mockResolvedValue([ashaChat]);
    api.fetchMessages.mockResolvedValue({ results: [], next_before: null, has_more: false });
    api.fetchChatGroups.mockResolvedValue(groups);
    api.fetchDirectChatRecipients.mockResolvedValue([asha, banu]);
    api.openClassGroup.mockResolvedValue(classChat);
    api.createDirectConversation.mockResolvedValue({ ...ashaChat, id: "d2", other_participant: banu });
    api.markConversationRead.mockResolvedValue(undefined);
  });

  it("lets a teacher open the group of an assigned class and attach a file", async () => {
    api.sendMessageWithProgress.mockResolvedValue(
      message(9, teacher, { content: "", has_attachment: true, attachment_name: "notes.pdf", message_type: "FILE" }),
    );
    const { container } = render(<ChatWorkspace embedded />);
    fireEvent.click(await screen.findByRole("tab", { name: "Class Groups" }));
    expect(await screen.findByText("DIPLOMA CM 10")).toBeTruthy();
    // A one-to-one class has no group.
    expect(screen.queryByText("Aaren Individual")).toBeNull();

    fireEvent.click(screen.getByText("G 183 CMS"));
    await waitFor(() => expect(api.openClassGroup).toHaveBeenCalledWith(5));
    expect(await screen.findByText("Class group • 2 students")).toBeTruthy();

    expect(screen.getByTitle("Attach file (Max 50 MB)")).toBeTruthy();
    const file = new File(["%PDF-1.4"], "notes.pdf", { type: "application/pdf" });
    fireEvent.change(container.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [file] } });
    fireEvent.click(screen.getByTitle("Send message"));
    await waitFor(() =>
      expect(api.sendMessageWithProgress).toHaveBeenCalledWith("g1", "", file, expect.any(Function)),
    );
    expect(await screen.findByTitle("Download attachment")).toBeTruthy();
  });

  it("lets a teacher message one student, reusing a chat that already exists", async () => {
    render(<ChatWorkspace embedded />);
    fireEvent.click(await screen.findByRole("tab", { name: "Students" }));
    expect(await screen.findByText("Banu")).toBeTruthy();
    expect(screen.getByText("Aaren Individual, G 183 CMS")).toBeTruthy();

    fireEvent.click(screen.getByText("Asha R"));
    await waitFor(() => expect(api.fetchMessages).toHaveBeenCalledWith("d1"));
    expect(api.createDirectConversation).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Banu"));
    await waitFor(() => expect(api.createDirectConversation).toHaveBeenCalledWith(12));
  });

  it("narrows students by course and by name", async () => {
    render(<ChatWorkspace embedded />);
    fireEvent.click(await screen.findByRole("tab", { name: "Students" }));
    await screen.findByText("Banu");
    fireEvent.change(screen.getByLabelText("Show students of one course"), { target: { value: "2" } });
    expect(screen.queryByText("Asha R")).toBeNull();
    expect(screen.getByText("Banu")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Search students..."), { target: { value: "zzz" } });
    expect(screen.getByText("No student matches your search.")).toBeTruthy();
  });

  it("starts a teacher without chats on the class list", async () => {
    api.fetchConversations.mockResolvedValue([]);
    render(<ChatWorkspace embedded />);
    expect(await screen.findByText("DIPLOMA CM 10")).toBeTruthy();
  });

  it("shows who wrote in a group by full name", async () => {
    api.fetchConversations.mockResolvedValue([classChat]);
    api.fetchMessages.mockResolvedValue({ results: [message(1, asha)], next_before: null, has_more: false });
    render(<ChatWorkspace embedded />);
    fireEvent.click(await screen.findByText("G 183 CMS"));
    expect(await screen.findByText("Asha R")).toBeTruthy();
  });

  it("says why a group could not be opened", async () => {
    api.openClassGroup.mockRejectedValue(new Error("You are not assigned to this live batch."));
    render(<ChatWorkspace embedded />);
    fireEvent.click(await screen.findByRole("tab", { name: "Class Groups" }));
    fireEvent.click(await screen.findByText("G 183 CMS"));
    expect(within(await screen.findByRole("alert")).getByText("You are not assigned to this live batch.")).toBeTruthy();
  });

  it("checks the sign-in again inside the staff portal before asking to sign in", async () => {
    signIn(null);
    render(<ChatWorkspace embedded />);
    expect(screen.queryByText(/sign in/i)).toBeNull();
    expect(await screen.findByText("Please sign in again to use Chat.")).toBeTruthy();
    expect(auth.value.refreshUser).toHaveBeenCalledTimes(1);
  });

  it("keeps the student screen as it was", async () => {
    signIn({ id: 11, username: "+910000000001", is_student: true });
    api.fetchConversations.mockResolvedValue([]);
    render(<ChatWorkspace />);
    expect(await screen.findByText("No conversations yet")).toBeTruthy();
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.getByPlaceholderText("Search conversations...")).toBeTruthy();
    expect(screen.getByTitle("Start a new chat")).toBeTruthy();
    expect(screen.getByText("Mentors & Course Discussions")).toBeTruthy();
    expect(api.fetchChatGroups).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTitle("Start a new chat"));
    expect(await screen.findByText("Start Conversation")).toBeTruthy();
    expect(auth.value.refreshUser).not.toHaveBeenCalled();
  });

  it("loads earlier messages with the cursor the server sends", async () => {
    api.fetchMessages.mockResolvedValueOnce({ results: [message(50, asha)], next_before: 50, has_more: true });
    api.fetchMessages.mockResolvedValue({ results: [message(20, asha, { content: "Older" })], next_before: null, has_more: false });
    render(<ChatWorkspace embedded />);
    fireEvent.click(await screen.findByText("Asha R"));
    fireEvent.click(await screen.findByText("↑ Load earlier messages"));
    await waitFor(() => expect(api.fetchMessages).toHaveBeenLastCalledWith("d1", 50));
    expect(await screen.findByText("Older")).toBeTruthy();
  });
});
