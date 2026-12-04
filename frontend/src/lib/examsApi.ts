// Exams: everything the website asks the server for (backend/exams).
import { getCsrfToken } from "@/lib/chatApi";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

export type ExamKind = "MCQ" | "MOCK" | "WRITTEN" | "VIDEO" | "AUDIO" | "ASSIGNMENT" | "PRACTICAL" | "VIVA";
export type ExamPhase = "DRAFT" | "UPCOMING" | "OPEN" | "ENDED";
export type QuestionType =
  | "SINGLE"
  | "MULTIPLE"
  | "BLANK"
  | "MATCH"
  | "ORDER"
  | "NUMBER"
  | "SHORT"
  | "LONG"
  | "FILE"
  | "AUDIO"
  | "VIDEO";

export interface ExamBase {
  id: number;
  title: string;
  kind: ExamKind;
  kind_label: string;
  phase: ExamPhase;
  instructions: string;
  starts_at: string | null;
  ends_at: string | null;
  duration_minutes: number | null;
  /** 0 means any number of tries. */
  max_attempts: number;
  pass_percentage: number;
  negative_marks: number;
  question_count: number;
  total_marks: number | null;
}

/**
 * An option of a choice question, a blank, a pair (its left side), an item to put in order,
 * or the number of a Number question. The answer key (correct, answers, match, match_id,
 * value, tolerance) is only sent to teachers, and to students once their result shows it.
 */
export interface ExamOption {
  id: number;
  /** Not for blanks and numbers. */
  text?: string;
  correct?: boolean;
  /** Fill in the blanks: the accepted answers. */
  answers?: string[];
  /** Match the pairs: the right side, and its id among the choices. */
  match?: string;
  match_id?: number;
  /** Number answer. */
  value?: string;
  tolerance?: string;
}

export interface ExamQuestion {
  id: number;
  type: QuestionType;
  text: string;
  marks: number;
  image_url: string | null;
  options: ExamOption[];
  /** Match the pairs: the answers on the right, mixed up. */
  choices?: { id: number; text: string }[];
  explanation?: string;
}

export interface ExamClass {
  id: number;
  label: string;
}

/** A class a teacher can choose (GET manage/classes/). */
export interface ExamClassChoice extends ExamClass {
  is_group: boolean;
  student_count: number;
}

export interface TeacherExam extends ExamBase {
  status: "DRAFT" | "PUBLISHED";
  classes: ExamClass[];
  practical_marks: number | null;
  shuffle_questions: boolean;
  show_answers: boolean;
  instant_results: boolean;
  published_at: string | null;
  results_published_at: string | null;
  created_by_name: string;
  student_count: number;
  started_count: number;
  handed_in_count: number;
  to_mark_count: number;
  can_manage: boolean;
}

export interface TeacherExamDetail extends TeacherExam {
  questions: ExamQuestion[];
}

export interface ExamPage {
  count: number;
  next: string | null;
  previous: string | null;
  results: TeacherExam[];
}

export interface ExamInput {
  title: string;
  kind: ExamKind;
  instructions: string;
  batch_ids: number[];
  starts_at: string | null;
  ends_at: string | null;
  duration_minutes: number | null;
  max_attempts: number;
  practical_marks: number | null;
  pass_percentage: number;
  negative_marks: number;
  shuffle_questions: boolean;
  show_answers: boolean;
  instant_results: boolean;
}

export interface QuestionInput {
  type: QuestionType;
  text: string;
  marks: number;
  options: Partial<ExamOption>[];
  explanation: string;
}

export type StudentState =
  | "NOT_STARTED"
  | "NOT_TAKEN"
  | "IN_PROGRESS"
  | "SUBMITTED"
  | "MARKED"
  | "ABSENT";

export interface StudentRow {
  student_id: number;
  name: string;
  classes: string[];
  state: StudentState;
  attempt_id: number | null;
  tries: number;
  score: number | null;
  max_score: number | null;
  percentage: number | null;
  passed: boolean | null;
  absent: boolean;
  remarks: string;
  submitted_at: string | null;
  auto_submitted: boolean;
}

export interface PracticalRow {
  student_id: number;
  marks: number | null;
  absent: boolean;
  remarks: string;
}

export interface AnswerFile {
  id: number;
  name: string;
  size: number;
  url: string;
}

/** Fill in the blanks: what was typed in each. Match the pairs: the choice id for each item, or null. */
export type AnswerResponse = (string | number | null)[];

export interface GivenAnswer {
  /** Choices chosen, or the items of a Put-in-order question in the student's order. */
  selected: number[];
  text: string;
  response: AnswerResponse;
  files: AnswerFile[];
  /** Null until marked. Not sent while a paper is being written. */
  marks?: number | null;
  feedback?: string;
}

export interface PaperQuestion extends ExamQuestion {
  answer: GivenAnswer;
}

/** A student's paper as their teacher sees it. */
export interface MarkingPaper {
  id: number;
  exam_id: number;
  exam_title: string;
  student: { id: number; name: string };
  number: number;
  status: "IN_PROGRESS" | "SUBMITTED" | "MARKED";
  started_at: string;
  submitted_at: string | null;
  auto_submitted: boolean;
  score: number | null;
  max_score: number | null;
  percentage: number | null;
  passed: boolean | null;
  remarks: string;
  questions: PaperQuestion[];
  next_to_mark: number | null;
}

export interface ExamResult {
  attempt_id: number;
  score: number;
  max_score: number;
  percentage: number;
  passed: boolean;
  absent: boolean;
  remarks: string;
}

export type MyState = "WRITING" | "RESULT" | "WAITING" | "HANDED_IN" | "MISSED" | "NOT_STARTED";

export interface MyExam extends ExamBase {
  classes: string[];
  tries_used: number;
  active_attempt_id: number | null;
  can_start: boolean;
  result: ExamResult | null;
  my_state: MyState;
}

export interface MyTry {
  attempt_id: number;
  number: number;
  status: "IN_PROGRESS" | "SUBMITTED" | "MARKED";
  submitted_at: string | null;
  result: ExamResult | null;
}

export interface MyExamDetail extends MyExam {
  tries: MyTry[];
}

export interface PaperClock {
  status: "IN_PROGRESS" | "SUBMITTED" | "MARKED";
  deadline: string | null;
  server_now: string;
}

/** The student's own paper: being written, or finished. */
export interface MyPaper extends Partial<Pick<PaperClock, "deadline" | "server_now">> {
  id: number;
  status: "IN_PROGRESS" | "SUBMITTED" | "MARKED";
  exam: ExamBase;
  questions: PaperQuestion[];
  submitted_at?: string | null;
  auto_submitted?: boolean;
  result?: ExamResult | null;
}

export type AnswerDraft = { selected: number[] } | { text: string } | { response: AnswerResponse };

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, message: string, code = "") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

const FIELD_LABELS: Record<string, string> = {
  title: "Name",
  starts_at: "Start",
  ends_at: "End",
  duration_minutes: "Time for each student",
  max_attempts: "Tries",
  practical_marks: "Total marks",
  pass_percentage: "Pass mark",
  negative_marks: "Marks cut",
  marks: "Marks",
  text: "Question",
  options: "Options",
  batch_ids: "Classes",
};
// The framework's own messages don't say which box they are about.
const NEEDS_LABEL = /^(Ensure|A valid|This field|This list|Not a valid|Datetime|"|Expected)/;

/** The first message in an error reply, whatever its shape. */
export function errorText(data: unknown, field = ""): string {
  if (typeof data === "string") {
    return field && NEEDS_LABEL.test(data) ? `${FIELD_LABELS[field] ?? field}: ${data}` : data;
  }
  if (Array.isArray(data)) {
    for (const item of data) {
      const text = errorText(item, field);
      if (text) return text;
    }
    return "";
  }
  if (data && typeof data === "object") {
    const entries = Object.entries(data as Record<string, unknown>);
    const detail = entries.find(([name]) => name === "detail");
    for (const [name, value] of detail ? [detail] : entries) {
      const text = errorText(value, name === "detail" ? "" : name);
      if (text) return text;
    }
  }
  return "";
}

let renewing: Promise<void> | null = null;

/**
 * A sign-in lasts a day and then has to be renewed. Asked once for all requests waiting on it.
 * If another tab renewed at the same moment this one is refused, but its new sign-in is
 * already in the browser, so the caller tries again either way.
 */
function renewSignIn(): Promise<void> {
  renewing ??= fetch(`${API}/api/auth/token/refresh/`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  })
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(() => {
      renewing = null;
    });
  return renewing;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const send = () => {
    const headers: Record<string, string> = { "X-CSRFToken": getCsrfToken() };
    const form = body instanceof FormData;
    if (body !== undefined && !form) headers["Content-Type"] = "application/json";
    return fetch(`${API}/api/exams/${path}`, {
      method,
      credentials: "include",
      headers,
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
  };
  let res: Response;
  try {
    res = await send();
    if (res.status === 401) {
      await renewSignIn();
      res = await send();
    }
  } catch {
    throw new ApiError(0, "No connection. Please check your internet and try again.");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401) throw new ApiError(401, "Please sign in again.");
    if (res.status === 429) throw new ApiError(429, "Too many requests. Please wait a minute and try again.");
    if (res.status === 413) throw new ApiError(413, "The file is too big.");
    const code = data && typeof data === "object" && typeof data.code === "string" ? data.code : "";
    throw new ApiError(res.status, errorText(data) || "Something went wrong. Please try again.", code);
  }
  return data as T;
}

const get = <T>(path: string) => request<T>("GET", path);
const post = <T>(path: string, body: unknown = {}) => request<T>("POST", path, body);

function fileForm(field: string, file: File) {
  const form = new FormData();
  form.append(field, file);
  return form;
}

// --- Teachers and admins ---------------------------------------------------------------------

export function listExams(filters: { phase?: string; search?: string; page?: number }) {
  const query = new URLSearchParams();
  if (filters.phase) query.set("phase", filters.phase);
  if (filters.search) query.set("search", filters.search);
  if (filters.page && filters.page > 1) query.set("page", String(filters.page));
  const text = query.toString();
  return get<ExamPage>(`manage/${text ? `?${text}` : ""}`);
}

export const listExamClasses = (examId?: number) =>
  get<ExamClassChoice[]>(`manage/classes/${examId ? `?exam=${examId}` : ""}`);
export const createExam = (data: Partial<ExamInput>) => post<TeacherExamDetail>("manage/", data);
export const getExam = (id: number) => get<TeacherExamDetail>(`manage/${id}/`);
export const updateExam = (id: number, changes: Partial<ExamInput>) =>
  request<TeacherExamDetail>("PATCH", `manage/${id}/`, changes);
export const deleteExam = (id: number) => request<void>("DELETE", `manage/${id}/`);

export type ExamAction = "publish" | "unpublish" | "end" | "copy" | "publish-results" | "hide-results";
export const examAction = (id: number, action: ExamAction) => post<TeacherExamDetail>(`manage/${id}/${action}/`);

export const addQuestions = (id: number, questions: QuestionInput[]) =>
  post<TeacherExamDetail>(`manage/${id}/questions/`, { questions });
export const updateQuestion = (id: number, questionId: number, data: QuestionInput) =>
  request<TeacherExamDetail>("PATCH", `manage/${id}/questions/${questionId}/`, data);
export const deleteQuestion = (id: number, questionId: number) =>
  request<TeacherExamDetail>("DELETE", `manage/${id}/questions/${questionId}/`);
export const orderQuestions = (id: number, ids: number[]) =>
  post<TeacherExamDetail>(`manage/${id}/questions/order/`, { ids });
export const setQuestionImage = (id: number, questionId: number, file: File) =>
  post<TeacherExamDetail>(`manage/${id}/questions/${questionId}/image/`, fileForm("image", file));
export const removeQuestionImage = (id: number, questionId: number) =>
  request<TeacherExamDetail>("DELETE", `manage/${id}/questions/${questionId}/image/`);

export const listExamStudents = (id: number) => get<StudentRow[]>(`manage/${id}/students/`);
export const savePracticalMarks = (id: number, rows: PracticalRow[]) =>
  post<StudentRow[]>(`manage/${id}/practical-marks/`, { rows });
export const getPaper = (attemptId: number) => get<MarkingPaper>(`manage/papers/${attemptId}/`);
export const savePaper = (
  attemptId: number,
  data: { answers: { question_id: number; marks: number | null; feedback: string }[]; remarks: string },
) => post<MarkingPaper>(`manage/papers/${attemptId}/`, data);

// --- Students --------------------------------------------------------------------------------

export const listMyExams = () => get<MyExam[]>("");
/** How many exams wait for the student now (for the menu). */
export const countMyExamsToDo = () => get<{ count: number }>("todo/");
export const getMyExam = (id: number) => get<MyExamDetail>(`${id}/`);
export const startExam = (id: number) => post<MyPaper>(`${id}/start/`);
export const getAttempt = (id: number) => get<MyPaper>(`attempts/${id}/`);
export const getAttemptClock = (id: number) => get<PaperClock>(`attempts/${id}/time/`);
export const saveAnswer = (id: number, questionId: number, draft: AnswerDraft) =>
  request<PaperClock>("PUT", `attempts/${id}/answers/${questionId}/`, draft);
export const uploadAnswerFile = (id: number, questionId: number, file: File) =>
  post<{ files: AnswerFile[] }>(`attempts/${id}/answers/${questionId}/files/`, fileForm("file", file));
export const deleteAnswerFile = (id: number, fileId: number) =>
  request<{ files: AnswerFile[] }>("DELETE", `attempts/${id}/files/${fileId}/`);

/** Bigger files than this go straight to file storage (uploadBigFile). */
export const FORM_UPLOAD_LIMIT = 20 * 1024 * 1024;

/** Sends a file to a storage link, telling how far it has got (0 to 1). */
export function putFile(url: string, file: Blob, contentType: string, onProgress: (share: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new ApiError(xhr.status, "The upload did not finish. Please try again."));
    xhr.onerror = () => reject(new ApiError(0, "The upload stopped. Please check your internet and try again."));
    xhr.send(file);
  });
}

/** A big recording: straight to file storage, then the server checks it and adds it to the answer. */
export async function uploadBigFile(id: number, questionId: number, file: File, onProgress: (share: number) => void) {
  const link = await post<{ url: string; content_type: string; token: string }>(
    `attempts/${id}/answers/${questionId}/upload-link/`,
    { name: file.name, size: file.size },
  );
  await putFile(link.url, file, link.content_type, onProgress);
  return post<{ files: AnswerFile[] }>(`attempts/${id}/answers/${questionId}/upload-done/`, { token: link.token });
}
export const submitAttempt = (id: number) => post<MyPaper>(`attempts/${id}/submit/`);
