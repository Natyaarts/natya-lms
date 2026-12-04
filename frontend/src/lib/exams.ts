// Exams: wording, dates and other small pieces shared by the teacher and student pages.
import type {
  ExamBase,
  ExamKind,
  ExamPhase,
  MyExam,
  QuestionInput,
  QuestionType,
  StudentRow,
  StudentState,
} from "@/lib/examsApi";

export const EXAM_KINDS: { value: ExamKind; label: string; note: string }[] = [
  { value: "MCQ", label: "MCQ test", note: "Choices, blanks, pairs, order or a number. Marked automatically." },
  { value: "MOCK", label: "Mock test", note: "For practice. Many tries, and answers are shown at once." },
  { value: "WRITTEN", label: "Written exam", note: "Typed answers or photos of answer sheets. You give the marks." },
  { value: "VIDEO", label: "Performance video", note: "Students record or upload a video of their performance. You give the marks." },
  { value: "AUDIO", label: "Singing / audio test", note: "Students record or upload their singing or recitation. You give the marks." },
  { value: "ASSIGNMENT", label: "Assignment / project", note: "Students send in their work by a last date: typed, photos, PDF or recordings." },
  { value: "PRACTICAL", label: "Practical", note: "Taken live with you. You enter each student's marks." },
  { value: "VIVA", label: "Viva / oral", note: "You ask questions live. You enter each student's marks." },
];

/** Taken live with the teacher, who enters the marks: no questions, nothing to write. */
export const isLive = (kind: ExamKind) => kind === "PRACTICAL" || kind === "VIVA";

/** Students send in recordings or work by a last date. */
export const isSubmission = (kind: ExamKind) => kind === "VIDEO" || kind === "AUDIO" || kind === "ASSIGNMENT";

export const PHASE_LABELS: Record<ExamPhase, string> = {
  DRAFT: "Draft",
  UPCOMING: "Upcoming",
  OPEN: "Open now",
  ENDED: "Finished",
};

export const QUESTION_TYPES: { value: QuestionType; label: string }[] = [
  { value: "SINGLE", label: "Choose one answer" },
  { value: "MULTIPLE", label: "Choose one or more answers" },
  { value: "BLANK", label: "Fill in the blanks" },
  { value: "MATCH", label: "Match the pairs" },
  { value: "ORDER", label: "Put in order" },
  { value: "NUMBER", label: "Number answer" },
  { value: "SHORT", label: "Short typed answer" },
  { value: "LONG", label: "Long typed answer (files allowed)" },
  { value: "FILE", label: "Upload photos or PDF" },
  { value: "AUDIO", label: "Audio answer (record or upload)" },
  { value: "VIDEO", label: "Video answer (record or upload)" },
];

/** Marked by the computer when the paper is handed in. */
const AUTO_TYPES: QuestionType[] = ["SINGLE", "MULTIPLE", "BLANK", "MATCH", "ORDER", "NUMBER"];
/** Marked by the teacher. */
const TEACHER_TYPES: QuestionType[] = ["SHORT", "LONG", "FILE", "AUDIO", "VIDEO"];

export const questionTypeLabel = (type: QuestionType) =>
  QUESTION_TYPES.find((t) => t.value === type)?.label ?? type;

export const isChoice = (type: QuestionType) => type === "SINGLE" || type === "MULTIPLE";
export const isAuto = (type: QuestionType) => AUTO_TYPES.includes(type);
export const isMedia = (type: QuestionType) => type === "AUDIO" || type === "VIDEO";

/**
 * An MCQ test is marked automatically, so its questions are too. Videos, singing and
 * assignments are marked by the teacher. Mock tests and written exams can have any.
 */
export function questionTypesFor(kind: ExamKind) {
  if (kind === "MCQ") return QUESTION_TYPES.filter((t) => AUTO_TYPES.includes(t.value));
  if (isSubmission(kind)) return QUESTION_TYPES.filter((t) => TEACHER_TYPES.includes(t.value));
  if (isLive(kind)) return [];
  return QUESTION_TYPES;
}

export function defaultQuestionType(kind: ExamKind): QuestionType {
  if (kind === "WRITTEN" || kind === "ASSIGNMENT") return "LONG";
  if (kind === "VIDEO" || kind === "AUDIO") return kind;
  return "SINGLE";
}

/** A blank in a Fill-in-the-blanks question is written as three or more underscores. */
export const countBlanks = (text: string) => (text.match(/_{3,}/g) ?? []).length;

/** The words around the blanks: "By ___ in ___." -> ["By ", " in ", "."]. */
export const splitAtBlanks = (text: string) => text.split(/_{3,}/);

/** A typed number ("1,200", " 3.5 "), or null. Same rule as the server. */
export function parseNumber(text: string): number | null {
  const cleaned = text.replace(/[\s,]/g, "");
  if (!cleaned || cleaned.length > 30 || !/^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(cleaned)) return null;
  return Number(cleaned);
}

/** Accepted answers typed as "Bharata / Bharata Muni". */
export const splitAnswers = (typed: string) =>
  typed
    .split("/")
    .map((a) => a.trim())
    .filter(Boolean);

export const STUDENT_STATES: Record<StudentState, string> = {
  NOT_STARTED: "Not started",
  NOT_TAKEN: "Did not take it",
  IN_PROGRESS: "Writing now",
  SUBMITTED: "To be marked",
  MARKED: "Marked",
  ABSENT: "Absent",
};

// --- Numbers and dates -------------------------------------------------------------------------

/** 2 -> "2", 2.5 -> "2.5", 70.83 -> "70.83". */
export const fmtMarks = (value: number | null | undefined) =>
  value === null || value === undefined ? "-" : String(Math.round(value * 100) / 100);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const pad = (n: number) => String(n).padStart(2, "0");

export function fmtDay(iso: string) {
  return new Date(iso)
    .toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" })
    .replace(",", "");
}

export const fmtTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/[  ]/g, " ");

export const fmtWhen = (iso: string) => `${fmtDay(iso)}, ${fmtTime(iso)}`;

/** "Sat 5 Dec 2026, 5:30 PM to 6:30 PM". */
export function fmtRange(start: string | null, end: string | null) {
  if (!start) return end ? `Until ${fmtWhen(end)}` : "Time not set";
  if (!end) return `From ${fmtWhen(start)}`;
  const sameDay = new Date(start).toDateString() === new Date(end).toDateString();
  return `${fmtWhen(start)} to ${sameDay ? fmtTime(end) : fmtWhen(end)}`;
}

/** Time left on the clock: "9:05" or "1:02:03". */
export function fmtLeft(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** What the date and time boxes show for a stored moment. */
export function toInputs(iso: string | null) {
  if (!iso) return { date: "", time: "" };
  const d = new Date(iso);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

/** The moment chosen in a date and a time box, or null when either is empty. */
export function fromInputs(date: string, time: string) {
  if (!date || !time) return null;
  const d = new Date(`${date}T${time}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** "20 questions, 40 marks, 30 minutes". */
export function examFacts(exam: ExamBase) {
  const facts: string[] = [];
  if (!isLive(exam.kind)) facts.push(plural(exam.question_count, "question"));
  if (exam.total_marks !== null) facts.push(`${fmtMarks(exam.total_marks)} marks`);
  if (exam.duration_minutes) facts.push(plural(exam.duration_minutes, "minute"));
  if (exam.kind === "MOCK") {
    facts.push(exam.max_attempts === 0 ? "any number of tries" : plural(exam.max_attempts, "try", "tries"));
  } else if (exam.max_attempts > 1) {
    facts.push(plural(exam.max_attempts, "try", "tries"));
  }
  return facts.join(", ");
}

/** The student's list: what needs them first, then what is coming, then the rest (newest first). */
export function groupMyExams(exams: MyExam[]) {
  const startOf = (e: MyExam) => (e.starts_at ? Date.parse(e.starts_at) : 0);
  const open = exams.filter((e) => e.phase === "OPEN" && (e.can_start || e.active_attempt_id || isLive(e.kind)));
  const upcoming = exams.filter((e) => e.phase === "UPCOMING");
  const rest = exams.filter((e) => !open.includes(e) && !upcoming.includes(e));
  return {
    open: open.sort((a, b) => startOf(a) - startOf(b)),
    upcoming: upcoming.sort((a, b) => startOf(a) - startOf(b)),
    finished: rest.sort((a, b) => startOf(b) - startOf(a)),
  };
}

// --- Pasting many questions at once --------------------------------------------------------------

export interface ParsedQuestions {
  questions: QuestionInput[];
  /** What to fix, in the order it was pasted. Nothing is added while there is any. */
  problems: string[];
}

interface Building {
  text: string[];
  options: { text: string; correct: boolean }[];
  answer: string;
  explanation: string;
  marks: number | null;
}

const QUESTION_LINE = /^\s*(?:q(?:uestion)?\s*\.?\s*)?(\d{1,3})\s*[.):](?!\d)\s*(\S.*)$/i;
const OPTION_LINE = /^\s*(\*)?\s*[([]?([a-j])\s*[)\].:]\s*(\S.*)$/i;
const ANSWER_LINE = /^\s*(?:ans(?:wers?)?|correct(?:\s+answers?)?|right\s+answers?)\s*[:.=-]\s*(\S.*)$/i;
const MARKS_LINE = /^\s*marks?\s*[:=-]\s*(\d+(?:\.\d+)?)\s*$/i;
const EXPLAIN_LINE = /^\s*(?:explanation|reason)\s*[:=-]\s*(\S.*)$/i;

/**
 * Turns pasted text into questions:
 *
 *   1. Who wrote the Natya Shastra?
 *   A) Bharata
 *   B) Kalidasa
 *   Answer: A
 *
 * A star in front of an option (*A) marks it right too. "Marks: 2" and "Explanation: ..." are
 * optional. A question without options becomes a typed answer (not in an MCQ test).
 */
export function parseQuestions(source: string, kind: ExamKind, defaultMarks: number): ParsedQuestions {
  const built: Building[] = [];
  let afterBlank = false;

  const start = (text: string) =>
    built.push({ text: [text.trim()], options: [], answer: "", explanation: "", marks: null });

  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) {
      afterBlank = true;
      continue;
    }
    const q: Building | undefined = built[built.length - 1];
    const option = OPTION_LINE.exec(line);
    const answer = ANSWER_LINE.exec(line);
    const marks = MARKS_LINE.exec(line);
    const explanation = EXPLAIN_LINE.exec(line);
    const numbered = QUESTION_LINE.exec(line);
    if (q && answer) q.answer = answer[1].trim();
    else if (q && marks) q.marks = Number(marks[1]);
    else if (q && explanation) q.explanation = explanation[1].trim();
    else if (q && option) {
      const starred = Boolean(option[1]) || /\*\s*$/.test(option[3]);
      q.options.push({ text: option[3].replace(/\*\s*$/, "").trim(), correct: starred });
    } else if (numbered) start(numbered[2]);
    else if (!q || (afterBlank && (q.options.length > 0 || q.answer))) start(line);
    else if (q.options.length > 0) q.options[q.options.length - 1].text += ` ${line.trim()}`;
    else q.text.push(line.trim());
    afterBlank = false;
  }

  const problems: string[] = [];
  const questions = built.map((q, i): QuestionInput => {
    const name = `Question ${i + 1}`;
    applyAnswer(q, name, problems);
    const right = q.options.filter((o) => o.correct).length;
    if (q.options.length === 0) {
      if (kind === "MCQ") problems.push(`${name}: add its options, like "A) ...".`);
    } else if (q.options.length === 1) problems.push(`${name}: add at least two options.`);
    else if (q.options.length > 10) problems.push(`${name}: it can have up to 10 options.`);
    else if (!right && q.answer === "") problems.push(`${name}: add a line with the right answer, like "Answer: A".`);
    const value = q.marks ?? defaultMarks;
    if (!(value > 0) || value > 1000) problems.push(`${name}: marks must be between 0.01 and 1000.`);
    return {
      type: q.options.length ? (right > 1 ? "MULTIPLE" : "SINGLE") : "LONG",
      text: q.text.join("\n"),
      marks: value,
      options: q.options,
      explanation: q.explanation,
    };
  });
  return { questions, problems };
}

/** Ticks the options named in "Answer: A, C" (letters), or by the option's own words. */
function applyAnswer(q: Building, name: string, problems: string[]) {
  if (!q.answer) return;
  const said = q.answer.replace(/[.\s]+$/, "");
  if (q.options.length === 0 && /^(true|false)$/i.test(said)) {
    q.options = ["True", "False"].map((text) => ({ text, correct: text.toLowerCase() === said.toLowerCase() }));
    return;
  }
  if (q.options.length === 0) return;
  const byText = q.options.filter((o) => o.text.toLowerCase() === said.toLowerCase());
  if (byText.length) {
    byText.forEach((o) => (o.correct = true));
    return;
  }
  // "A", "A, C", "a and c", "(B)", "B) Kalidasa".
  const whole = /^[([]?([a-j])[)\].:]\s*\S/i.exec(said);
  const letters = whole ? [whole[1]] : said.replace(/[()[\].]/g, " ").split(/\s*(?:,|&|\/|;|\band\b|\s)\s*/i).filter(Boolean);
  const places = letters.map((l) => (/^[a-j]$/i.test(l) ? l.toLowerCase().charCodeAt(0) - 97 : -1));
  if (!places.length || places.some((p) => p < 0 || p >= q.options.length)) {
    problems.push(`${name}: the answer "${q.answer}" is not one of its options.`);
    return;
  }
  places.forEach((p) => (q.options[p].correct = true));
}

// --- Marks as a spreadsheet ------------------------------------------------------------------------

function csvCell(value: string | number | null) {
  let text = value === null ? "" : String(value);
  // A name that starts like a formula must stay text when the file is opened in Excel.
  if (typeof value === "string" && /^[=+\-@\t]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function studentsCsv(rows: StudentRow[]) {
  const lines: (string | number | null)[][] = [
    ["Student", "Class", "Status", "Marks", "Out of", "Percentage", "Result", "Submitted", "Remarks"],
    ...rows.map((r) => [
      r.name,
      r.classes.join(" / "),
      STUDENT_STATES[r.state],
      r.score,
      r.max_score,
      r.percentage,
      r.passed === null ? "" : r.passed ? "Pass" : "Fail",
      r.submitted_at && !r.absent ? fmtWhen(r.submitted_at) : "",
      r.remarks,
    ]),
  ];
  // The mark at the start makes Excel read names in every language correctly.
  return `﻿${lines.map((cells) => cells.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

export function downloadText(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Splits text so links in it can be shown as links. */
export function splitLinks(text: string): { text: string; url: boolean }[] {
  return text
    .split(/(https?:\/\/[^\s<>"']+)/g)
    .filter(Boolean)
    .map((part) => ({ text: part, url: /^https?:\/\//.test(part) }));
}
