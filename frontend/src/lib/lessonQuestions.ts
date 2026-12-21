// Questions a student answers after a recorded-course video
// (backend: courses/lesson_question_views.py). The server decides what is
// correct and when a video is complete.
import { getCsrfToken } from "@/lib/chatApi";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export interface QuestionHelp {
  hint: string;
  watch_from: number | null;
  watch_to: number | null;
}

export interface StudentQuestion {
  id: number;
  text: string;
  choose_many: boolean;
  options: { id: number; text: string }[];
  correct: boolean;
  selected: number[];
  /** Set only while the last answer was wrong. */
  help: QuestionHelp | null;
}

export interface LessonState {
  lesson: number;
  enabled: boolean;
  watched: boolean;
  completed: boolean;
  question_count: number;
  questions_left: number;
  questions: StudentQuestion[];
}

export interface AdminOption {
  id?: number;
  text: string;
  is_correct: boolean;
}

export interface AdminQuestion {
  id: number;
  lesson: number;
  text: string;
  hint: string;
  watch_from: number | null;
  watch_to: number | null;
  options: AdminOption[];
  students_correct: number;
  wrong_tries: number;
}

export type QuestionInput = Pick<AdminQuestion, "lesson" | "text" | "hint" | "watch_from" | "watch_to" | "options">;

/** The first readable message in a DRF error reply, at any depth. */
function firstMessage(data: unknown): string {
  if (typeof data === "string") return data;
  if (Array.isArray(data)) {
    for (const item of data) {
      const found = firstMessage(item);
      if (found) return found;
    }
  } else if (data && typeof data === "object") {
    const d = data as Record<string, unknown>;
    if (typeof d.detail === "string") return d.detail;
    return firstMessage(Object.values(d));
  }
  return "";
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}/api/courses/${path}`, {
      method,
      credentials: "include",
      headers: method === "GET" ? undefined : { "Content-Type": "application/json", "X-CSRFToken": getCsrfToken() },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("No connection. Please check your internet and try again.");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (res.ok) return data as T;
  if (res.status === 401) throw new Error("Please sign in again.");
  if (res.status === 429) throw new Error("Too many tries. Please wait a minute.");
  throw new Error((res.status < 500 && firstMessage(data)) || "Something went wrong. Please try again.");
}

export const getLessonState = (lessonId: number) => call<LessonState>("GET", `lessons/${lessonId}/questions/`);
export const completeLesson = (lessonId: number) => call<LessonState>("POST", `lessons/${lessonId}/complete/`);
export const answerQuestion = (lessonId: number, questionId: number, optionIds: number[]) =>
  call<{ correct: boolean; state: LessonState }>("POST", `lessons/${lessonId}/questions/${questionId}/answer/`, {
    option_ids: optionIds,
  });

export const listQuestions = (courseId: number | string) =>
  call<AdminQuestion[]>("GET", `lesson-questions/?course=${courseId}`);
export const saveQuestion = (input: QuestionInput, id?: number) =>
  id
    ? call<AdminQuestion>("PATCH", `lesson-questions/${id}/`, input)
    : call<AdminQuestion>("POST", "lesson-questions/", input);
export const deleteQuestion = (id: number) => call<void>("DELETE", `lesson-questions/${id}/`);
export const reorderQuestions = (lesson: number, ids: number[]) =>
  call<void>("POST", "lesson-questions/reorder/", { lesson, ids });

/** 130 -> "2:10", 3725 -> "1:02:05" */
export function formatClock(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(Math.floor(seconds % 60)).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** "2:10" -> 130, "1:02:05" -> 3725, "" -> null, anything else -> undefined */
export function parseClock(text: string): number | null | undefined {
  const t = text.trim();
  if (!t) return null;
  if (!/^\d{1,3}(:[0-5]\d){1,2}$/.test(t)) return undefined;
  return t.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

export function watchAgainLabel(help: QuestionHelp): string {
  const from = formatClock(help.watch_from);
  return help.watch_to ? `Watch ${from} – ${formatClock(help.watch_to)} again` : `Watch again from ${from}`;
}
