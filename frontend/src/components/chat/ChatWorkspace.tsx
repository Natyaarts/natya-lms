"use client";

import React, { useState, useEffect, useRef, useCallback } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  MessageSquare,
  Send,
  Paperclip,
  X,
  FileText,
  Download,
  AlertCircle,
  RefreshCw,
  Search,
  ChevronLeft,
  GraduationCap,
  Plus,
  Users,
} from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import {
  ChatGroup,
  Conversation,
  Message,
  UserMinimal,
  fetchChatGroups,
  fetchConversations,
  fetchMessages,
  sendMessageWithProgress,
  markConversationRead,
  createDirectConversation,
  fetchDirectChatRecipients,
  openClassGroup,
  validateChatAttachment,
  formatFileSize,
} from "@/lib/chatApi";
import {
  MAX_VISIBLE_PEOPLE,
  conversationDisplay,
  courseOptions,
  findDirectConversation,
  findGroupConversation,
  isGroupChat,
  personName,
  studentCourses,
  visibleGroups,
  visiblePeople,
} from "@/lib/chatDirectory";

type ListTab = "chats" | "groups" | "people";

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/**
 * The chat screen: conversation list on the left, open thread on the right.
 * Students use it at /chat. Teachers and mentors also get it inside the staff portal
 * (embedded), with lists of their class groups and students.
 */
export default function ChatWorkspace({ embedded = false }: { embedded?: boolean }) {
  const { user, isAuthenticated, loading: authLoading, refreshUser } = useAuth();
  const searchParams = useSearchParams();
  const initialConvId = searchParams.get("conversation");

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversation, setActiveConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingConv, setLoadingConv] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // Message input state
  const [inputText, setInputText] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  // Search filter
  const [searchQuery, setSearchQuery] = useState("");

  // New Chat Modal state
  const [showNewChatModal, setShowNewChatModal] = useState(false);
  const [recipients, setRecipients] = useState<UserMinimal[]>([]);
  const [loadingRecipients, setLoadingRecipients] = useState(false);
  const [recipientsError, setRecipientsError] = useState<string | null>(null);
  const [startingChat, setStartingChat] = useState<number | null>(null);

  // Mobile navigation state
  const [mobileShowThread, setMobileShowThread] = useState(false);

  // Teachers and mentors: their classes and students
  const isTeam = !!(user?.is_teacher || user?.is_mentor);
  const [chosenTab, setListTab] = useState<ListTab>("chats");
  const listTab: ListTab = isTeam ? chosenTab : "chats";
  const [groups, setGroups] = useState<ChatGroup[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [courseFilter, setCourseFilter] = useState("");
  const [openingGroup, setOpeningGroup] = useState<number | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  // The staff login page signs in without reloading the site, so the shared sign-in
  // state can be empty or out of date: check it once before showing the chat there.
  const [sessionChecked, setSessionChecked] = useState(!embedded);
  useEffect(() => {
    if (!embedded) return;
    let active = true;
    refreshUser().finally(() => {
      if (active) setSessionChecked(true);
    });
    return () => {
      active = false;
    };
  }, [embedded, refreshUser]);

  const timelineRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Load conversations list
  const loadConversations = useCallback(async (selectId?: number | string) => {
    try {
      const data = await fetchConversations();
      setConversations(data);
      // A teacher with no chats yet starts on the list of classes.
      if (!selectId && data.length === 0) setListTab((tab) => (tab === "chats" ? "groups" : tab));
      if (selectId) {
        const found = data.find((c) => String(c.id) === String(selectId));
        if (found) {
          setActiveConversation(found);
          setMobileShowThread(true);
        }
      }
    } catch (err) {
      console.error("Failed to load conversations:", err);
    } finally {
      setLoadingConv(false);
    }
  }, []);

  useEffect(() => {
    if (isAuthenticated) {
      loadConversations(initialConvId || undefined);
    }
  }, [isAuthenticated, initialConvId, loadConversations]);

  // Load messages for the active conversation
  const loadActiveMessages = useCallback(async (conversationId: number | string) => {
    setLoadingMessages(true);
    try {
      const res = await fetchMessages(conversationId);
      setMessages(res.results);
      setNextBefore(res.next_before);
      setHasMore(res.has_more);
      // Mark as read in backend
      markConversationRead(conversationId);
      // Update unread count locally
      setConversations((prev) =>
        prev.map((c) => (String(c.id) === String(conversationId) ? { ...c, unread_count: 0 } : c))
      );
    } catch (err) {
      console.error("Failed to load messages:", err);
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  useEffect(() => {
    if (activeConversation) {
      loadActiveMessages(activeConversation.id);
    } else {
      setMessages([]);
    }
  }, [activeConversation, loadActiveMessages]);

  // Show the newest message when a thread opens or a message arrives
  // (not when earlier messages are loaded above).
  const lastMessageId = messages.length > 0 ? messages[messages.length - 1].id : null;
  useEffect(() => {
    if (!loadingMessages && timelineRef.current) {
      timelineRef.current.scrollTop = timelineRef.current.scrollHeight;
    }
  }, [lastMessageId, loadingMessages]);

  // Load earlier messages (Reverse cursor pagination)
  const handleLoadEarlier = async () => {
    if (!activeConversation || !nextBefore || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetchMessages(activeConversation.id, nextBefore);
      setMessages((prev) => [...res.results, ...prev]);
      setNextBefore(res.next_before);
      setHasMore(res.has_more);
    } catch (err) {
      console.error("Failed to load earlier messages:", err);
    } finally {
      setLoadingMore(false);
    }
  };

  // Background polling every 4 seconds to sync messages and unread counts
  useEffect(() => {
    if (!isAuthenticated) return;
    const interval = setInterval(async () => {
      // 1. Refresh conversations to update preview and badges
      try {
        const updatedConvs = await fetchConversations();
        setConversations(updatedConvs);

        // 2. If in an active conversation, fetch latest messages
        if (activeConversation) {
          const res = await fetchMessages(activeConversation.id);
          // Check if there are new messages
          setMessages((prev) => {
            if (res.results.length === 0) return prev;
            const prevIds = new Set(prev.map((m) => m.id));
            const newOnes = res.results.filter((m) => !prevIds.has(m.id));
            if (newOnes.length > 0) {
              markConversationRead(activeConversation.id);
              return [...prev, ...newOnes];
            }
            return prev;
          });
        }
      } catch {
        // Silent fail on background poll
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [isAuthenticated, activeConversation]);

  // File selection and client-side validation
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setUploadError(null);
    const file = e.target.files?.[0];
    if (!file) return;

    const validation = validateChatAttachment(file);
    if (!validation.valid) {
      setUploadError(validation.error || "Invalid file");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    setSelectedFile(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const removeSelectedFile = () => {
    setSelectedFile(null);
    setUploadError(null);
    setUploadProgress(null);
  };

  // Send message
  const handleSendMessage = async () => {
    if (!activeConversation || sending) return;
    const content = inputText.trim();
    if (!content && !selectedFile) return;

    setSending(true);
    setUploadError(null);
    setUploadProgress(selectedFile ? 0 : null);

    try {
      const newMsg = await sendMessageWithProgress(
        activeConversation.id,
        content,
        selectedFile || undefined,
        (percent) => setUploadProgress(percent)
      );

      setMessages((prev) => [...prev, newMsg]);
      setInputText("");
      setSelectedFile(null);
      setUploadProgress(null);

      // Update conversation preview
      setConversations((prev) =>
        prev.map((c) =>
          c.id === activeConversation.id
            ? {
                ...c,
                last_message_at: newMsg.created_at,
                last_message_preview: newMsg.content || newMsg.attachment_name || "Attachment",
              }
            : c
        )
      );
    } catch (err) {
      setUploadError(errorText(err, "Failed to send message. Please try again."));
    } finally {
      setSending(false);
      setUploadProgress(null);
    }
  };

  // Keyboard send on Enter (Shift+Enter for newline)
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  // Start new conversation modal
  const loadRecipientsList = useCallback(async () => {
    setLoadingRecipients(true);
    setRecipientsError(null);
    try {
      const list = await fetchDirectChatRecipients();
      setRecipients(list);
    } catch (err) {
      console.error("Failed to load recipients:", err);
      setRecipientsError(errorText(err, "Failed to load contacts. Please try again."));
    } finally {
      setLoadingRecipients(false);
    }
  }, []);

  const loadGroups = useCallback(async () => {
    setLoadingGroups(true);
    setGroupsError(null);
    try {
      setGroups(await fetchChatGroups());
    } catch (err) {
      setGroupsError(errorText(err, "Failed to load your classes. Please try again."));
    } finally {
      setLoadingGroups(false);
    }
  }, []);

  useEffect(() => {
    if (!isAuthenticated || !isTeam) return;
    loadGroups();
    loadRecipientsList();
  }, [isAuthenticated, isTeam, loadGroups, loadRecipientsList]);

  const showConversation = (conv: Conversation) => {
    setActiveConversation(conv);
    setMobileShowThread(true);
  };

  const handleOpenGroup = async (group: ChatGroup) => {
    if (openingGroup !== null) return;
    setListError(null);
    setOpeningGroup(group.batch_id);
    try {
      const conv = await openClassGroup(group.batch_id);
      showConversation(conv);
      await loadConversations();
    } catch (err) {
      setListError(errorText(err, "Could not open this class group. Please try again."));
    } finally {
      setOpeningGroup(null);
    }
  };

  const openNewChatModal = () => {
    setShowNewChatModal(true);
    loadRecipientsList();
  };

  const handleStartChatWithUser = async (recipientId: number) => {
    setListError(null);
    const existing = findDirectConversation(conversations, recipientId);
    if (existing) {
      setShowNewChatModal(false);
      showConversation(existing);
      return;
    }
    if (startingChat !== null) return;
    setStartingChat(recipientId);
    try {
      const conv = await createDirectConversation(recipientId);
      setShowNewChatModal(false);
      showConversation(conv);
      await loadConversations();
    } catch (err) {
      const message = errorText(err, "Could not start conversation");
      if (isTeam) setListError(message);
      else alert(message);
    } finally {
      setStartingChat(null);
    }
  };

  // Filter conversations
  const filteredConversations = conversations.filter((c) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    const otherName = c.other_participant
      ? `${c.other_participant.first_name} ${c.other_participant.last_name} ${c.other_participant.username}`.toLowerCase()
      : (c.title || "").toLowerCase();
    return otherName.includes(q) || (c.last_message_preview && c.last_message_preview.toLowerCase().includes(q));
  });

  const getPartnerDisplay = conversationDisplay;

  // Teacher lists
  const classGroups = visibleGroups(groups, listTab === "groups" ? searchQuery : "");
  const courses = courseOptions(groups);
  const coursesOf = studentCourses(groups);
  const selectedCourse = courses.find((c) => String(c.courseId) === courseFilter) ?? null;
  const people = visiblePeople(
    recipients,
    listTab === "people" ? searchQuery : "",
    selectedCourse ? selectedCourse.studentIds : null,
  );
  const totalUnread = conversations.reduce((sum, c) => sum + (c.unread_count || 0), 0);
  const activeGroup =
    activeConversation && isGroupChat(activeConversation)
      ? groups.find((g) => findGroupConversation([activeConversation], g))
      : undefined;
  const searchPlaceholder =
    listTab === "groups" ? "Search classes..." : listTab === "people" ? "Search students..." : "Search conversations...";

  const switchTab = (tab: ListTab) => {
    setListTab(tab);
    setSearchQuery("");
    setListError(null);
  };

  if (authLoading || !sessionChecked) {
    return (
      <div className={`${embedded ? "py-24" : "min-h-screen bg-[#050505]"} flex items-center justify-center`}>
        <div className="w-10 h-10 border-2 border-[#facc15] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!isAuthenticated && embedded) {
    return (
      <div className="py-24 text-center">
        <p className="text-sm text-zinc-400 mb-4">Please sign in again to use Chat.</p>
        <Link
          href="/admin/login"
          className="px-5 py-2.5 bg-[#facc15] text-black text-sm font-bold rounded-full hover:bg-yellow-400 transition-colors"
        >
          Sign In
        </Link>
      </div>
    );
  }

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-[#050505] flex flex-col items-center justify-center p-6 text-center">
        <MessageSquare className="w-16 h-16 text-[#facc15] mb-4" />
        <h1 className="text-2xl font-bold text-white mb-2">Sign in to access Messages</h1>
        <p className="text-zinc-400 max-w-md mb-6">
          Connect directly with your mentors, course instructors, and academy staff.
        </p>
        <Link
          href="/login?next=/chat"
          className="px-6 py-3 bg-[#facc15] text-black font-bold rounded-full hover:bg-yellow-400 transition-colors"
        >
          Sign In
        </Link>
      </div>
    );
  }

  return (
    <div className={embedded ? "text-zinc-100" : "pt-20 min-h-screen bg-[#050505] text-zinc-100 flex flex-col"}>
      <div className={embedded ? "" : "flex-1 max-w-7xl w-full mx-auto p-2 sm:p-4 md:p-6 flex flex-col"}>
        {/* Main 2-Column Chat Box */}
        <div
          className={`bg-[#0c0c0e] border border-white/10 rounded-2xl overflow-hidden shadow-2xl flex relative ${
            embedded
              ? "min-h-[420px] h-[calc(100dvh-88px)] sm:h-[calc(100dvh-104px)] lg:h-[calc(100dvh-120px)]"
              : "flex-1 min-h-[600px] h-[calc(100vh-130px)]"
          }`}
        >
          {/* ================= LEFT COLUMN: CONVERSATION LIST ================= */}
          <div
            className={`w-full md:w-80 ${embedded ? "xl:w-96" : "lg:w-96"} shrink-0 border-r border-white/10 flex flex-col bg-[#09090b] ${
              mobileShowThread ? "hidden md:flex" : "flex"
            }`}
          >
            {/* Header & New Chat Button */}
            <div className="p-4 border-b border-white/10 flex items-center justify-between gap-3">
              <div>
                <h1 className="text-lg font-bold text-white flex items-center gap-2">
                  <MessageSquare className="w-5 h-5 text-[#facc15]" />
                  Messages
                </h1>
                <p className="text-xs text-zinc-400">
                  {isTeam ? "Your class groups and students" : "Mentors & Course Discussions"}
                </p>
              </div>
              {!isTeam && (
                <button
                  onClick={openNewChatModal}
                  className="px-3 py-1.5 bg-[#facc15] hover:bg-yellow-400 text-black font-semibold text-xs rounded-full flex items-center gap-1.5 transition-all shadow-md active:scale-95"
                  title="Start a new chat"
                >
                  <Plus className="w-4 h-4" />
                  <span>New</span>
                </button>
              )}
            </div>

            {/* Teachers and mentors: chats, class groups, students */}
            {isTeam && (
              <div className="px-3 pt-3 bg-black/30 flex gap-1.5" role="tablist" aria-label="Chat lists">
                {(
                  [
                    ["chats", "Chats", totalUnread],
                    ["groups", "Class Groups", 0],
                    ["people", "Students", 0],
                  ] as [ListTab, string, number][]
                ).map(([tab, label, unread]) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={listTab === tab}
                    onClick={() => switchTab(tab)}
                    className={`flex-1 px-2 py-2 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors ${
                      listTab === tab
                        ? "bg-[#facc15] text-black"
                        : "bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10"
                    }`}
                  >
                    {label}
                    {unread > 0 && (
                      <span
                        className={`ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                          listTab === tab ? "bg-black text-[#facc15]" : "bg-[#facc15] text-black"
                        }`}
                      >
                        {unread > 99 ? "99+" : unread}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {/* Search filter */}
            <div className="p-3 border-b border-white/10 bg-black/30">
              <div className="relative">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-2.5" />
                <input
                  type="text"
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder.replace("...", "")}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full bg-zinc-900 border border-white/10 rounded-xl pl-9 pr-3 py-2 text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-[#facc15]/50 transition-colors"
                />
                {searchQuery && (
                  <button
                    onClick={() => setSearchQuery("")}
                    className="absolute right-2.5 top-2.5 text-zinc-500 hover:text-white"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {listTab === "people" && courses.length > 1 && (
                <select
                  value={courseFilter}
                  onChange={(e) => setCourseFilter(e.target.value)}
                  aria-label="Show students of one course"
                  className="mt-2 w-full bg-zinc-900 border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-[#facc15]/50"
                >
                  <option value="">All my courses</option>
                  {courses.map((c) => (
                    <option key={c.courseId} value={c.courseId}>
                      {c.title}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {listError && (
              <div className="px-3 py-2 bg-red-950/80 border-b border-red-800/50 text-xs text-red-200 flex items-start gap-2" role="alert">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                <span className="flex-1">{listError}</span>
                <button onClick={() => setListError(null)} className="text-red-400 hover:text-white" aria-label="Dismiss">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Conversation List Scroll Area */}
            <div className="flex-1 overflow-y-auto divide-y divide-white/5">
              {listTab === "groups" ? (
                <ListState
                  loading={loadingGroups}
                  loadingText="Loading your classes..."
                  error={groupsError}
                  onRetry={loadGroups}
                  empty={classGroups.length === 0}
                  emptyText={
                    searchQuery.trim()
                      ? "No class matches your search."
                      : "You have no class groups yet. A class appears here once it has students."
                  }
                >
                  {classGroups.map((group) => {
                    const conv = findGroupConversation(conversations, group);
                    const isSelected = !!activeGroup && activeGroup.batch_id === group.batch_id;
                    return (
                      <ListRow
                        key={group.batch_id}
                        icon={<Users className="w-5 h-5" />}
                        title={group.label}
                        subtitle={`${group.student_count} ${group.student_count === 1 ? "student" : "students"}`}
                        unread={conv?.unread_count || 0}
                        selected={isSelected}
                        busy={openingGroup === group.batch_id}
                        onClick={() => handleOpenGroup(group)}
                      />
                    );
                  })}
                </ListState>
              ) : listTab === "people" ? (
                <ListState
                  loading={loadingRecipients}
                  loadingText="Loading your students..."
                  error={recipientsError}
                  onRetry={loadRecipientsList}
                  empty={people.length === 0}
                  emptyText={
                    searchQuery.trim() || courseFilter
                      ? "No student matches your search."
                      : "You have no students to message yet."
                  }
                >
                  {people.slice(0, MAX_VISIBLE_PEOPLE).map((p) => {
                    const conv = findDirectConversation(conversations, p.id);
                    const name = personName(p);
                    return (
                      <ListRow
                        key={p.id}
                        icon={name[0].toUpperCase()}
                        title={name}
                        subtitle={coursesOf.get(p.id)?.join(", ") || "Student"}
                        unread={conv?.unread_count || 0}
                        selected={activeConversation?.other_participant?.id === p.id}
                        busy={startingChat === p.id}
                        onClick={() => handleStartChatWithUser(p.id)}
                      />
                    );
                  })}
                  {people.length > MAX_VISIBLE_PEOPLE && (
                    <p className="p-4 text-center text-xs text-zinc-500">
                      Showing the first {MAX_VISIBLE_PEOPLE}. Search by name to find the others.
                    </p>
                  )}
                </ListState>
              ) : loadingConv ? (
                <div className="p-6 text-center text-zinc-500">
                  <div className="w-6 h-6 border-2 border-[#facc15] border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                  <p className="text-xs">Loading conversations...</p>
                </div>
              ) : filteredConversations.length === 0 ? (
                <div className="p-8 text-center text-zinc-500 flex flex-col items-center">
                  <MessageSquare className="w-10 h-10 text-zinc-700 mb-3" />
                  <p className="text-sm font-medium text-zinc-400 mb-1">
                    {searchQuery.trim() ? "No matching conversations" : "No conversations yet"}
                  </p>
                  <p className="text-xs text-zinc-500 mb-4 max-w-[200px]">
                    {isTeam
                      ? "Open a class group or choose a student to start chatting."
                      : "Start a direct conversation with your assigned mentor or instructor."}
                  </p>
                  <button
                    onClick={isTeam ? () => switchTab("groups") : openNewChatModal}
                    className="px-4 py-2 bg-white/5 hover:bg-white/10 text-[#facc15] text-xs font-semibold rounded-full border border-[#facc15]/30 transition-colors"
                  >
                    {isTeam ? "Show Class Groups" : "Start Discussion"}
                  </button>
                </div>
              ) : (
                filteredConversations.map((conv) => {
                  const partner = getPartnerDisplay(conv);
                  const isSelected = activeConversation?.id === conv.id;
                  return (
                    <button
                      key={conv.id}
                      onClick={() => {
                        setActiveConversation(conv);
                        setMobileShowThread(true);
                      }}
                      className={`w-full p-3.5 flex items-start gap-3 text-left transition-colors relative ${
                        isSelected
                          ? "bg-white/10 border-l-4 border-[#facc15]"
                          : "hover:bg-white/5"
                      }`}
                    >
                      {/* Avatar */}
                      <div className="w-11 h-11 rounded-full bg-zinc-800 border border-white/10 flex items-center justify-center font-bold text-sm text-[#facc15] shrink-0">
                        {partner.initial}
                      </div>

                      {/* Content */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <p className="text-sm font-semibold text-white truncate">{partner.name}</p>
                          {conv.last_message_at && (
                            <span className="text-[10px] text-zinc-500 shrink-0">
                              {new Date(conv.last_message_at).toLocaleTimeString([], {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2">
                          <p className="text-xs text-zinc-400 truncate">
                            {conv.last_message_preview || "No messages yet"}
                          </p>
                          {conv.unread_count > 0 && (
                            <span className="px-2 py-0.5 bg-[#facc15] text-black text-[10px] font-bold rounded-full shrink-0 animate-pulse">
                              {conv.unread_count}
                            </span>
                          )}
                        </div>

                        {/* Role tag */}
                        <div className="mt-1">
                          <span
                            className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                              partner.role === "MENTOR"
                                ? "bg-purple-950 text-purple-300 border border-purple-800/40"
                                : partner.role === "TEACHER"
                                ? "bg-blue-950 text-blue-300 border border-blue-800/40"
                                : partner.role === "STAFF"
                                ? "bg-amber-950 text-amber-300 border border-amber-800/40"
                                : "bg-zinc-800 text-zinc-400"
                            }`}
                          >
                            {partner.role}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* ================= RIGHT COLUMN: ACTIVE THREAD ================= */}
          <div
            className={`flex-1 min-w-0 flex-col bg-[#070709] ${
              mobileShowThread ? "flex" : "hidden md:flex"
            }`}
          >
            {activeConversation ? (
              <>
                {/* Active Thread Header */}
                <div className="p-3.5 sm:p-4 border-b border-white/10 bg-[#0c0c0e] flex items-center justify-between gap-3 shrink-0">
                  <div className="flex items-center gap-3 min-w-0">
                    {/* Mobile Back Button */}
                    <button
                      onClick={() => setMobileShowThread(false)}
                      className="md:hidden p-1.5 text-zinc-400 hover:text-white rounded-lg hover:bg-white/5"
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>

                    <div className="w-10 h-10 rounded-full bg-zinc-800 border border-white/10 flex items-center justify-center font-bold text-sm text-[#facc15] shrink-0">
                      {getPartnerDisplay(activeConversation).initial}
                    </div>

                    <div className="min-w-0">
                      <h2 className="text-sm sm:text-base font-bold text-white truncate">
                        {getPartnerDisplay(activeConversation).name}
                      </h2>
                      <div className="flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                        <span className="text-xs text-zinc-400">
                          {isGroupChat(activeConversation)
                            ? activeGroup
                              ? `Class group • ${activeGroup.student_count} ${activeGroup.student_count === 1 ? "student" : "students"}`
                              : "Class group"
                            : `${getPartnerDisplay(activeConversation).role} • Active`}
                        </span>
                      </div>
                    </div>
                  </div>

                  <button
                    onClick={() => loadActiveMessages(activeConversation.id)}
                    className="p-2 text-zinc-400 hover:text-white rounded-xl hover:bg-white/5 transition-colors"
                    title="Refresh thread"
                  >
                    <RefreshCw className={`w-4 h-4 ${loadingMessages ? "animate-spin" : ""}`} />
                  </button>
                </div>

                {/* Messages Timeline */}
                <div ref={timelineRef} className="flex-1 overflow-y-auto p-4 space-y-4">
                  {/* Load earlier messages banner */}
                  {hasMore && (
                    <div className="text-center pt-1 pb-3">
                      <button
                        onClick={handleLoadEarlier}
                        disabled={loadingMore}
                        className="px-4 py-1.5 bg-white/5 hover:bg-white/10 text-xs text-[#facc15] font-semibold rounded-full border border-white/10 transition-colors disabled:opacity-50"
                      >
                        {loadingMore ? "Loading earlier messages..." : "↑ Load earlier messages"}
                      </button>
                    </div>
                  )}

                  {loadingMessages ? (
                    <div className="flex items-center justify-center h-48 text-zinc-500">
                      <div className="w-6 h-6 border-2 border-[#facc15] border-t-transparent rounded-full animate-spin mr-2" />
                      <span className="text-xs">Loading messages...</span>
                    </div>
                  ) : messages.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-64 text-center text-zinc-500">
                      <MessageSquare className="w-12 h-12 text-zinc-800 mb-2" />
                      <p className="text-sm font-semibold text-zinc-400">Start the conversation</p>
                      <p className="text-xs text-zinc-500 max-w-sm mt-1">
                        Send a message or share an assignment/practice file up to 50 MB.
                      </p>
                    </div>
                  ) : (
                    messages.map((msg) => {
                      const isMe = msg.sender.id === user?.id;
                      return (
                        <div
                          key={msg.id}
                          className={`flex flex-col ${isMe ? "items-end" : "items-start"}`}
                        >
                          {/* Sender name for other users */}
                          {!isMe && (
                            <span className="text-[11px] font-semibold text-zinc-400 mb-1 ml-1">
                              {isGroupChat(activeConversation) ? personName(msg.sender) : msg.sender.first_name || msg.sender.username}
                            </span>
                          )}

                          {/* Message Bubble */}
                          <div
                            className={`max-w-[85%] sm:max-w-[75%] rounded-2xl p-3.5 text-sm shadow-md ${
                              isMe
                                ? "bg-[#facc15] text-black rounded-tr-none"
                                : "bg-[#18181b] border border-white/10 text-zinc-100 rounded-tl-none"
                            }`}
                          >
                            {/* Text content */}
                            {msg.content && <p className="whitespace-pre-wrap break-words">{msg.content}</p>}

                            {/* Attachment renderer */}
                            {msg.has_attachment && (
                              <div
                                className={`mt-2.5 p-2.5 rounded-xl border flex flex-col gap-2 ${
                                  isMe
                                    ? "bg-black/10 border-black/20"
                                    : "bg-black/40 border-white/10"
                                }`}
                              >
                                {msg.message_type === "IMAGE" ? (
                                  <div className="flex flex-col gap-1.5">
                                    <div className="flex items-center justify-between text-xs font-semibold">
                                      <span className="truncate">{msg.attachment_name}</span>
                                      <span className="text-[10px] opacity-75">
                                        {formatFileSize(msg.attachment_size)}
                                      </span>
                                    </div>
                                    <a
                                      href={msg.attachment_url || `/api/chat/messages/${msg.id}/attachment/`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className={`inline-flex items-center gap-1.5 text-xs font-bold px-3 py-1.5 rounded-lg transition-colors ${
                                        isMe
                                          ? "bg-black text-[#facc15] hover:bg-zinc-900"
                                          : "bg-[#facc15] text-black hover:bg-yellow-400"
                                      }`}
                                    >
                                      <Download className="w-3.5 h-3.5" />
                                      View / Download Image
                                    </a>
                                  </div>
                                ) : (
                                  <div className="flex items-center justify-between gap-3">
                                    <div className="flex items-center gap-2 min-w-0">
                                      <FileText className="w-5 h-5 shrink-0 opacity-80" />
                                      <div className="min-w-0">
                                        <p className="text-xs font-semibold truncate">
                                          {msg.attachment_name || "Attachment"}
                                        </p>
                                        <p className="text-[10px] opacity-75">
                                          {formatFileSize(msg.attachment_size)} • Max 50 MB
                                        </p>
                                      </div>
                                    </div>
                                    <a
                                      href={msg.attachment_url || `/api/chat/messages/${msg.id}/attachment/`}
                                      download={msg.attachment_name}
                                      className={`p-2 rounded-lg transition-colors shrink-0 ${
                                        isMe
                                          ? "bg-black text-[#facc15] hover:bg-zinc-900"
                                          : "bg-[#facc15] text-black hover:bg-yellow-400"
                                      }`}
                                      title="Download attachment"
                                    >
                                      <Download className="w-4 h-4" />
                                    </a>
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Timestamp */}
                            <div
                              className={`text-[10px] mt-1.5 text-right font-medium ${
                                isMe ? "text-black/60" : "text-zinc-500"
                              }`}
                            >
                              {new Date(msg.created_at).toLocaleTimeString([], {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Selected attachment preview & progress */}
                {selectedFile && (
                  <div className="px-4 py-2 bg-zinc-900/90 border-t border-white/10 flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-4 h-4 text-[#facc15] shrink-0" />
                        <span className="text-xs text-white font-medium truncate">
                          {selectedFile.name}
                        </span>
                        <span className="text-[10px] text-zinc-400 shrink-0">
                          ({formatFileSize(selectedFile.size)} / 50 MB)
                        </span>
                      </div>
                      <button
                        onClick={removeSelectedFile}
                        disabled={sending}
                        className="p-1 text-zinc-400 hover:text-white disabled:opacity-50"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Upload progress bar */}
                    {uploadProgress !== null && (
                      <div className="w-full bg-zinc-800 rounded-full h-1.5 overflow-hidden">
                        <div
                          className="bg-[#facc15] h-1.5 rounded-full transition-all duration-150"
                          style={{ width: `${uploadProgress}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}

                {/* Upload Error Banner */}
                {uploadError && (
                  <div className="px-4 py-2 bg-red-950/80 border-t border-red-800/50 flex items-center justify-between text-xs text-red-200">
                    <div className="flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 text-red-400 shrink-0" />
                      <span>{uploadError}</span>
                    </div>
                    <button
                      onClick={() => setUploadError(null)}
                      className="text-red-400 hover:text-white p-1"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Input Bar */}
                <div className="p-3 sm:p-4 border-t border-white/10 bg-[#0c0c0e] flex items-end gap-2 shrink-0">
                  {/* File attach button */}
                  <input
                    type="file"
                    ref={fileInputRef}
                    onChange={handleFileChange}
                    className="hidden"
                    accept=".jpg,.jpeg,.png,.webp,.pdf,.docx,.txt"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={sending}
                    className="p-2.5 rounded-xl bg-white/5 border border-white/10 text-zinc-300 hover:text-white hover:bg-white/10 transition-colors shrink-0 disabled:opacity-50"
                    title="Attach file (Max 50 MB)"
                  >
                    <Paperclip className="w-5 h-5" />
                  </button>

                  {/* Textarea */}
                  <div className="flex-1 min-w-0 bg-zinc-900 border border-white/10 rounded-2xl focus-within:border-[#facc15]/50 transition-colors p-2">
                    <textarea
                      ref={textareaRef}
                      value={inputText}
                      onChange={(e) => setInputText(e.target.value)}
                      onKeyDown={handleKeyDown}
                      placeholder="Type a message (Shift+Enter for newline)..."
                      rows={1}
                      disabled={sending}
                      className="w-full bg-transparent text-sm text-white placeholder-zinc-500 focus:outline-none resize-none max-h-32 min-h-[24px]"
                    />
                  </div>

                  {/* Send Button */}
                  <button
                    type="button"
                    onClick={handleSendMessage}
                    disabled={sending || (!inputText.trim() && !selectedFile)}
                    className="p-2.5 rounded-xl bg-[#facc15] hover:bg-yellow-400 text-black font-bold transition-all shrink-0 disabled:opacity-30 disabled:cursor-not-allowed shadow-md"
                    title="Send message"
                  >
                    {sending ? (
                      <div className="w-5 h-5 border-2 border-black border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <Send className="w-5 h-5" />
                    )}
                  </button>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center text-zinc-500">
                <MessageSquare className="w-16 h-16 text-zinc-800 mb-4" />
                <h3 className="text-lg font-bold text-zinc-300 mb-1">Select a conversation</h3>
                <p className="text-xs text-zinc-500 max-w-sm mb-6">
                  {isTeam
                    ? "Choose a class group to message the whole class, or a student to message only them. Use the paperclip to attach a file."
                    : "Choose a thread from the left or start a new conversation with your mentor or teacher."}
                </p>
                {!isTeam && (
                  <button
                    onClick={openNewChatModal}
                    className="px-5 py-2.5 bg-[#facc15] text-black font-bold text-xs rounded-full hover:bg-yellow-400 transition-colors shadow-lg"
                  >
                    Start New Conversation
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ================= NEW CONVERSATION MODAL ================= */}
      {showNewChatModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex justify-center p-4 overflow-y-auto">
          <div className="my-auto bg-[#121214] border border-white/10 rounded-2xl max-w-md w-full overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 duration-150">
            <div className="p-4 border-b border-white/10 flex items-center justify-between">
              <div>
                <h3 className="text-base font-bold text-white">Start Conversation</h3>
                <p className="text-xs text-zinc-400">Select an approved contact</p>
              </div>
              <button
                onClick={() => setShowNewChatModal(false)}
                className="p-1 text-zinc-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 max-h-80 overflow-y-auto space-y-2">
              {loadingRecipients ? (
                <div className="py-8 text-center text-zinc-500">
                  <div className="w-6 h-6 border-2 border-[#facc15] border-t-transparent rounded-full animate-spin mx-auto mb-2" />
                  <p className="text-xs">Finding available contacts...</p>
                </div>
              ) : recipientsError ? (
                <div className="py-6 text-center text-zinc-400">
                  <AlertCircle className="w-10 h-10 text-red-500 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-white mb-1">Unable to Load Contacts</p>
                  <p className="text-xs text-zinc-400 max-w-xs mx-auto mb-4">{recipientsError}</p>
                  <button
                    onClick={loadRecipientsList}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-white rounded-lg text-xs font-semibold transition-colors"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Retry
                  </button>
                </div>
              ) : recipients.length === 0 ? (
                <div className="py-6 text-center text-zinc-400">
                  <GraduationCap className="w-10 h-10 text-zinc-600 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-white mb-1">No contacts available</p>
                  <p className="text-xs text-zinc-500 max-w-xs mx-auto">
                    Direct messaging is available between students and their assigned mentors or instructors in enrolled courses.
                  </p>
                </div>
              ) : (
                recipients.map((r) => {
                  const name = [r.first_name, r.last_name].filter(Boolean).join(" ") || r.username;
                  return (
                    <div
                      key={r.id}
                      className="p-3 bg-zinc-900 border border-white/5 rounded-xl flex items-center justify-between gap-3 hover:border-white/20 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-zinc-800 border border-white/10 flex items-center justify-center font-bold text-sm text-[#facc15] shrink-0">
                          {(name[0] || "U").toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-white truncate">{name}</p>
                          <span
                            className={`text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${
                              r.role === "MENTOR"
                                ? "bg-purple-950 text-purple-300"
                                : "bg-blue-950 text-blue-300"
                            }`}
                          >
                            {r.role}
                          </span>
                        </div>
                      </div>

                      <button
                        onClick={() => handleStartChatWithUser(r.id)}
                        disabled={startingChat === r.id}
                        className="px-3.5 py-1.5 bg-[#facc15] hover:bg-yellow-400 text-black text-xs font-bold rounded-full transition-colors disabled:opacity-50 shrink-0"
                      >
                        {startingChat === r.id ? "Connecting..." : "Chat"}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** One row of the class or student list. */
function ListRow({
  icon,
  title,
  subtitle,
  unread,
  selected,
  busy,
  onClick,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  unread: number;
  selected: boolean;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={`w-full p-3.5 flex items-center gap-3 text-left transition-colors disabled:opacity-60 ${
        selected ? "bg-white/10 border-l-4 border-[#facc15]" : "hover:bg-white/5"
      }`}
    >
      <div className="w-10 h-10 rounded-full bg-zinc-800 border border-white/10 flex items-center justify-center font-bold text-sm text-[#facc15] shrink-0">
        {icon}
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-white truncate" title={title}>
          {title}
        </p>
        <p className="text-xs text-zinc-400 truncate" title={subtitle}>
          {busy ? "Opening..." : subtitle}
        </p>
      </div>
      {unread > 0 && (
        <span className="px-2 py-0.5 bg-[#facc15] text-black text-[10px] font-bold rounded-full shrink-0">{unread}</span>
      )}
    </button>
  );
}

/** Loading, error and empty states shared by the class and student lists. */
function ListState({
  loading,
  loadingText,
  error,
  onRetry,
  empty,
  emptyText,
  children,
}: {
  loading: boolean;
  loadingText: string;
  error: string | null;
  onRetry: () => void;
  empty: boolean;
  emptyText: string;
  children: React.ReactNode;
}) {
  if (loading) {
    return (
      <div className="p-6 text-center text-zinc-500">
        <div className="w-6 h-6 border-2 border-[#facc15] border-t-transparent rounded-full animate-spin mx-auto mb-2" />
        <p className="text-xs">{loadingText}</p>
      </div>
    );
  }
  if (error) {
    return (
      <div className="p-6 text-center">
        <AlertCircle className="w-8 h-8 text-red-500 mx-auto mb-2" />
        <p className="text-xs text-zinc-400 mb-3">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-white rounded-lg text-xs font-semibold transition-colors"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Retry
        </button>
      </div>
    );
  }
  if (empty) return <p className="p-8 text-center text-xs text-zinc-500">{emptyText}</p>;
  return <>{children}</>;
}
