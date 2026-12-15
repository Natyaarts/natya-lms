import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import AdminChatPage from "./page";
import * as adminChatApi from "@/lib/adminChatApi";
import type { AdminConversation, AdminMessage, AdminUser, PaginatedResponse } from "@/lib/adminChatApi";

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
    phone_number: `+91000000000${id}`,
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
// A mentor who also has admin access: shown as "Mentor".
const MENTOR = person(2, "Guru Prasad", { is_mentor: true, is_staff: true, role: "ADMIN" });
const TEACHER = person(3, "Meera Nair", { is_teacher: true, role: "TEACHER" });

const part = (user: AdminUser, i: number) => ({ id: i, user, is_admin: false, is_muted: false, joined_at: "2026-12-01T05:00:00Z" });

const today = new Date();
today.setHours(10, 0, 0, 0);
const at = (minutesFromToday10am: number) => new Date(today.getTime() + minutesFromToday10am * 60_000).toISOString();

const DIRECT: AdminConversation = {
  id: "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
  conversation_type: "DIRECT",
  conversation_type_display: "Direct (1-on-1)",
  title: "",
  course: null,
  course_title: null,
  batch: null,
  batch_name: null,
  last_message_at: at(5),
  last_message_preview: "Keep your Aramandi steady",
  message_count: 4,
  waiting_for_reply: true,
  created_at: "2026-12-01T05:00:00Z",
  updated_at: "2026-12-01T05:00:00Z",
  participants: [part(MENTOR, 1), part(STUDENT, 2)],
};
const GROUP: AdminConversation = {
  ...DIRECT,
  id: "b1b2c3d4-e5f6-7890-abcd-ef1234567890",
  conversation_type: "BATCH_GROUP",
  title: "G 140 CMS",
  course: 9,
  course_title: "G 140 CMS",
  batch: 182,
  batch_name: "Group Batch",
  last_message_preview: "",
  message_count: 0,
  waiting_for_reply: false,
  participants: [part(TEACHER, 3), part(STUDENT, 4), part(MENTOR, 5)],
};

const message = (id: number, sender: AdminUser, createdAt: string, extra: Partial<AdminMessage> = {}): AdminMessage => ({
  id,
  conversation: DIRECT.id,
  sender,
  content: `Message ${id}`,
  message_type: "TEXT",
  has_attachment: false,
  is_deleted: false,
  created_at: createdAt,
  ...extra,
});
const page = <T,>(results: T[], next: string | null = null): PaginatedResponse<T> => ({ count: results.length, next, previous: null, results });

// Newest first, as the page asks for them.
const LATEST = [
  message(13, MENTOR, at(5), { content: "Keep your Aramandi steady" }),
  message(12, STUDENT, at(0), { content: "I finished the Adavu practice" }),
  message(11, STUDENT, at(-24 * 60), { content: "Namaste Guru ji" }),
];
const OLDER = [message(10, STUDENT, at(-24 * 60 - 30), { content: "Hello" })];

function mockApi() {
  const list = vi.spyOn(adminChatApi, "fetchAdminConversations").mockImplementation(async (f = {}) =>
    f.search === "zzz" ? page([]) : page([DIRECT, GROUP]),
  );
  const detail = vi.spyOn(adminChatApi, "fetchAdminConversationDetail").mockImplementation(async (id) => (id === DIRECT.id ? DIRECT : GROUP));
  const messages = vi
    .spyOn(adminChatApi, "fetchAdminMessages")
    .mockImplementation(async (_id, p = 1) => (p === 1 ? page(LATEST, "next-page") : page(OLDER)));
  const moderate = vi.spyOn(adminChatApi, "moderateAdminMessage").mockImplementation(async (id, action, reason) => {
    const m = [...LATEST, ...OLDER].find((x) => x.id === id)!;
    return action === "soft_delete"
      ? { ...m, is_deleted: true, moderation_reason: reason, deleted_by: { id: 9, username: "natyalms" } }
      : { ...m, is_deleted: false, moderation_reason: "", deleted_by: null };
  });
  const ADMIN = person(9, "Lakshmi Iyer", { is_staff: true, is_superuser: true, role: "ADMIN" });
  const reply = vi
    .spyOn(adminChatApi, "sendAdminReply")
    .mockImplementation(async (_id, content) => message(50, ADMIN, new Date().toISOString(), { content }));
  return { list, detail, messages, moderate, reply };
}

const lastListCall = (spy: ReturnType<typeof mockApi>["list"]) => spy.mock.calls.at(-1)![0]!;
const shownMessageIds = () => screen.getAllByTestId(/^message-/).map((el) => Number(el.dataset.testid!.split("-")[1]));

describe("Admin chat page", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("lists chats with readable names and roles; nothing opens until one is picked", async () => {
    const api = mockApi();
    render(<AdminChatPage />);

    expect(screen.getByText("Chat Management")).toBeInTheDocument();
    expect(await screen.findByText("Ananya Sharma & Guru Prasad")).toBeInTheDocument();
    expect(screen.getByText("1-to-1 · Student ↔ Mentor")).toBeInTheDocument();
    expect(screen.getByText("G 140 CMS")).toBeInTheDocument();
    expect(screen.getByText("Class group · Group Batch #182 · 3 members")).toBeInTheDocument();
    expect(screen.getByTestId("chat-count")).toHaveTextContent("2 chats");

    // Empty chats are hidden by default; opening a chat is audited, so none opens by itself.
    expect(lastListCall(api.list)).toMatchObject({ page: 1, type: "ALL", has_messages: true });
    expect(screen.getByText("Pick a chat to read it")).toBeInTheDocument();
    expect(api.detail).not.toHaveBeenCalled();
  });

  it("searches as you type; type chips and the empty-chats switch filter on the server", async () => {
    const api = mockApi();
    render(<AdminChatPage />);
    await screen.findByText("Ananya Sharma & Guru Prasad");
    const search = screen.getByRole("textbox", { name: "Search chats" });

    fireEvent.change(search, { target: { value: "anan" } });
    await waitFor(() => expect(lastListCall(api.list).search).toBe("anan"));

    fireEvent.click(screen.getByRole("radio", { name: "Class groups" }));
    await waitFor(() => expect(lastListCall(api.list).type).toBe("BATCH_GROUP"));
    expect(screen.getByRole("radio", { name: "Class groups" })).toHaveAttribute("aria-checked", "true");

    // Nothing found: offer to include empty chats or clear the search.
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(await screen.findByText("No chats found")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show empty chats too" }));
    await waitFor(() => expect(lastListCall(api.list).has_messages).toBeUndefined());
    expect(screen.getByRole("switch", { name: "Hide empty chats" })).toHaveAttribute("aria-checked", "false");

    fireEvent.click(screen.getByRole("switch", { name: "Hide empty chats" }));
    await waitFor(() => expect(lastListCall(api.list).has_messages).toBe(true));

    // One × in the search box, one in the empty list.
    const clear = screen.getAllByRole("button", { name: "Clear search" });
    expect(clear).toHaveLength(2);
    fireEvent.click(clear[1]);
    expect(await screen.findByText("Ananya Sharma & Guru Prasad")).toBeInTheDocument();
    expect(search).toHaveValue("");
    expect(lastListCall(api.list).search).toBeUndefined();
  });

  it("opens a chat at its newest messages, with day headings; earlier ones load on request", async () => {
    const api = mockApi();
    render(<AdminChatPage />);
    fireEvent.click(await screen.findByText("Ananya Sharma & Guru Prasad"));

    expect(await screen.findByText("Keep your Aramandi steady", { selector: "p" })).toBeInTheDocument();
    expect(api.detail).toHaveBeenCalledTimes(1);
    expect(api.messages).toHaveBeenCalledWith(DIRECT.id, 1, { newestFirst: true });
    expect(shownMessageIds()).toEqual([11, 12, 13]);
    expect(screen.getByText("Yesterday")).toBeInTheDocument();
    expect(screen.getByText("Today")).toBeInTheDocument();
    // Student on the left, mentor on the right.
    expect(screen.getByTestId("message-12")).toHaveAttribute("data-side", "left");
    expect(screen.getByTestId("message-13")).toHaveAttribute("data-side", "right");

    fireEvent.click(screen.getByRole("button", { name: "Load earlier messages" }));
    await waitFor(() => expect(shownMessageIds()).toEqual([10, 11, 12, 13]));
    expect(api.messages).toHaveBeenLastCalledWith(DIRECT.id, 2, { newestFirst: true });
    expect(screen.queryByRole("button", { name: "Load earlier messages" })).toBeNull();

    // Members on demand, teachers and mentors first.
    fireEvent.click(screen.getByRole("button", { name: /Members/ }));
    const members = screen.getByRole("dialog", { name: "Members" });
    expect(within(members).getByText("Guru Prasad")).toBeInTheDocument();
    expect(within(members).getByText("Mentor")).toBeInTheDocument();
    expect(within(members).getByText("+910000000001")).toBeInTheDocument();
  });

  it("hides a message with a reason and shows it again", async () => {
    const api = mockApi();
    render(<AdminChatPage />);
    fireEvent.click(await screen.findByText("Ananya Sharma & Guru Prasad"));
    await screen.findByTestId("message-12");

    fireEvent.click(within(screen.getByTestId("message-12")).getByRole("button", { name: "Hide this message" }));
    const dialog = screen.getByRole("dialog", { name: "Hide this message?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide message" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Write why it is hidden");
    expect(api.moderate).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Spam" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Hide message" }));
    await waitFor(() => expect(api.moderate).toHaveBeenCalledWith(12, "soft_delete", "Spam"));
    const hidden = screen.getByTestId("message-12");
    expect(within(hidden).getByText("Hidden from the chat")).toBeInTheDocument();
    expect(within(hidden).getByText("Reason: Spam")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Message hidden from the chat.");

    fireEvent.click(within(hidden).getByRole("button", { name: "Show this message again" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Show this message again?" })).getByRole("button", { name: "Show again" }));
    await waitFor(() => expect(api.moderate).toHaveBeenLastCalledWith(12, "restore", ""));
    await waitFor(() => expect(within(screen.getByTestId("message-12")).queryByText("Hidden from the chat")).toBeNull());
  });

  it("replies as admin: Enter sends, Shift+Enter does not; the chat stops waiting", async () => {
    const api = mockApi();
    render(<AdminChatPage />);
    const row = (await screen.findByText("Ananya Sharma & Guru Prasad")).closest("button")!;
    expect(within(row).getByText("Waiting for reply")).toBeInTheDocument();
    fireEvent.click(row);
    await screen.findByTestId("message-13");

    const box = screen.getByRole("textbox", { name: "Reply" });
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
    fireEvent.change(box, { target: { value: "Your mentor will call you today." } });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(api.reply).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter" });

    await waitFor(() => expect(api.reply).toHaveBeenCalledWith(DIRECT.id, "Your mentor will call you today."));
    const sent = await screen.findByTestId("message-50");
    expect(sent).toHaveAttribute("data-side", "right");
    expect(within(sent).getByText("Lakshmi Iyer")).toBeInTheDocument();
    expect(within(sent).getByText(/Admin/)).toBeInTheDocument();
    expect(box).toHaveValue("");
    // The list row shows the reply and is no longer waiting.
    expect(within(row).queryByText("Waiting for reply")).toBeNull();
    expect(within(row).getByText("Your mentor will call you today.")).toBeInTheDocument();
  });

  it("shows a send error and keeps the text", async () => {
    const api = mockApi();
    api.reply.mockRejectedValueOnce(new Error("Too many messages in a short time. Please wait a minute and try again."));
    render(<AdminChatPage />);
    fireEvent.click(await screen.findByText("Ananya Sharma & Guru Prasad"));
    await screen.findByTestId("message-13");
    const box = screen.getByRole("textbox", { name: "Reply" });
    fireEvent.change(box, { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/Too many messages/)).toBeInTheDocument();
    expect(box).toHaveValue("Hello");
  });

  it("can show only the chats waiting for a reply", async () => {
    const api = mockApi();
    render(<AdminChatPage />);
    await screen.findByText("Ananya Sharma & Guru Prasad");
    expect(lastListCall(api.list).waiting).toBeUndefined();
    fireEvent.click(screen.getByRole("switch", { name: "Waiting for reply" }));
    await waitFor(() => expect(lastListCall(api.list).waiting).toBe(true));
  });
});
