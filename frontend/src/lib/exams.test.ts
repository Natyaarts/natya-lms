import { describe, expect, it } from "vitest";
import {
  countBlanks,
  defaultQuestionType,
  examFacts,
  isLive,
  parseNumber,
  splitAnswers,
  splitAtBlanks,
  fmtLeft,
  fmtMarks,
  fmtRange,
  fromInputs,
  groupMyExams,
  parseQuestions,
  questionTypesFor,
  splitLinks,
  studentsCsv,
  toInputs,
} from "./exams";
import type { MyExam, StudentRow } from "./examsApi";

const exam = (extra: Partial<MyExam> = {}): MyExam => ({
  id: 1,
  title: "Unit test",
  kind: "MCQ",
  kind_label: "MCQ test",
  phase: "OPEN",
  instructions: "",
  starts_at: "2026-12-05T12:00:00Z",
  ends_at: "2026-12-05T13:00:00Z",
  duration_minutes: null,
  max_attempts: 1,
  pass_percentage: 40,
  negative_marks: 0,
  question_count: 2,
  total_marks: 4,
  classes: ["Diploma"],
  tries_used: 0,
  active_attempt_id: null,
  can_start: true,
  result: null,
  my_state: "NOT_STARTED",
  ...extra,
});

describe("numbers, dates and time left", () => {
  it("shows marks without needless zeros", () => {
    expect([fmtMarks(2), fmtMarks(2.5), fmtMarks(70.83), fmtMarks(0), fmtMarks(null)]).toEqual(["2", "2.5", "70.83", "0", "-"]);
  });

  it("shows the time left, rounding up so it never shows 0:00 early", () => {
    expect([fmtLeft(65_000), fmtLeft(3_723_000), fmtLeft(400), fmtLeft(0), fmtLeft(-5000)]).toEqual([
      "1:05",
      "1:02:03",
      "0:01",
      "0:00",
      "0:00",
    ]);
  });

  it("keeps a chosen date and time the same when shown again", () => {
    const iso = fromInputs("2026-12-05", "17:30") as string;
    expect(toInputs(iso)).toEqual({ date: "2026-12-05", time: "17:30" });
    expect(fromInputs("", "17:30")).toBeNull();
    expect(fromInputs("2026-12-05", "")).toBeNull();
    expect(toInputs(null)).toEqual({ date: "", time: "" });
  });

  it("writes a range once when it is one day", () => {
    const start = fromInputs("2026-12-05", "17:30");
    expect(fmtRange(start, fromInputs("2026-12-05", "18:30"))).toBe("Sat 5 Dec 2026, 5:30 PM to 6:30 PM");
    expect(fmtRange(start, fromInputs("2026-12-06", "09:00"))).toBe(
      "Sat 5 Dec 2026, 5:30 PM to Sun 6 Dec 2026, 9:00 AM",
    );
    expect(fmtRange(start, null)).toBe("From Sat 5 Dec 2026, 5:30 PM");
    expect(fmtRange(null, null)).toBe("Time not set");
  });

  it("sums up an exam", () => {
    expect(examFacts(exam({ duration_minutes: 30 }))).toBe("2 questions, 4 marks, 30 minutes");
    expect(examFacts(exam({ kind: "MOCK", max_attempts: 0, question_count: 1 }))).toBe("1 question, 4 marks, any number of tries");
    expect(examFacts(exam({ kind: "PRACTICAL", question_count: 0, total_marks: 50 }))).toBe("50 marks");
  });
});

describe("a student's list", () => {
  it("puts what can be done now first, then upcoming by date, then the newest finished", () => {
    const groups = groupMyExams([
      exam({ id: 1, phase: "ENDED", can_start: false, starts_at: "2026-11-01T00:00:00Z" }),
      exam({ id: 2, phase: "UPCOMING", can_start: false, starts_at: "2026-12-20T00:00:00Z" }),
      exam({ id: 3 }),
      exam({ id: 4, phase: "UPCOMING", can_start: false, starts_at: "2026-12-10T00:00:00Z" }),
      exam({ id: 5, phase: "ENDED", can_start: false, starts_at: "2026-11-20T00:00:00Z" }),
      exam({ id: 6, can_start: false, my_state: "HANDED_IN" }),
      exam({ id: 7, can_start: true, active_attempt_id: 9, my_state: "WRITING" }),
    ]);
    expect(groups.open.map((e) => e.id)).toEqual([3, 7]);
    expect(groups.upcoming.map((e) => e.id)).toEqual([4, 2]);
    // Open, but already submitted: nothing left to do there.
    expect(groups.finished.map((e) => e.id)).toEqual([6, 5, 1]);
  });
});

describe("question types", () => {
  it("each kind of exam has its own question types", () => {
    const types = (kind: Parameters<typeof questionTypesFor>[0]) => questionTypesFor(kind).map((t) => t.value);
    expect(types("MCQ")).toEqual(["SINGLE", "MULTIPLE", "BLANK", "MATCH", "ORDER", "NUMBER"]);
    expect(types("VIDEO")).toEqual(["SHORT", "LONG", "FILE", "AUDIO", "VIDEO"]);
    expect(types("AUDIO")).toEqual(types("ASSIGNMENT"));
    expect(types("MOCK")).toHaveLength(11);
    expect(types("WRITTEN")).toHaveLength(11);
    expect(types("VIVA")).toEqual([]);
    expect([defaultQuestionType("VIDEO"), defaultQuestionType("AUDIO"), defaultQuestionType("ASSIGNMENT"), defaultQuestionType("MCQ")])
      .toEqual(["VIDEO", "AUDIO", "LONG", "SINGLE"]);
    expect([isLive("PRACTICAL"), isLive("VIVA"), isLive("VIDEO")]).toEqual([true, true, false]);
  });

  it("blanks, numbers and accepted answers", () => {
    expect(countBlanks("By ___ in _____.")).toBe(2);
    expect(countBlanks("Two __ underscores are not a blank")).toBe(0);
    expect(splitAtBlanks("By ___ in ___.")).toEqual(["By ", " in ", "."]);
    expect(parseNumber(" 1,200.5 ")).toBe(1200.5);
    expect(parseNumber(".5")).toBe(0.5);
    expect(parseNumber("eight")).toBeNull();
    expect(parseNumber("1e5")).toBeNull();
    expect(splitAnswers(" Bharata / Bharata Muni / ")).toEqual(["Bharata", "Bharata Muni"]);
  });
});

describe("pasting questions", () => {
  const parse = (text: string, kind: "MCQ" | "WRITTEN" | "MOCK" = "MCQ") => parseQuestions(text, kind, 1);

  it("reads numbered questions with a letter answer", () => {
    const { questions, problems } = parse(`1. Who wrote the Natya Shastra?
A) Bharata
B) Kalidasa
C) Panini
Answer: A

2) Which are classical dances?
(a) Bharatanatyam
(b) Bhangra
(c) Kathak
Ans: a, c
Marks: 2
Explanation: Bhangra is a folk dance.`);
    expect(problems).toEqual([]);
    expect(questions).toEqual([
      {
        type: "SINGLE",
        text: "Who wrote the Natya Shastra?",
        marks: 1,
        explanation: "",
        options: [
          { text: "Bharata", correct: true },
          { text: "Kalidasa", correct: false },
          { text: "Panini", correct: false },
        ],
      },
      {
        type: "MULTIPLE",
        text: "Which are classical dances?",
        marks: 2,
        explanation: "Bhangra is a folk dance.",
        options: [
          { text: "Bharatanatyam", correct: true },
          { text: "Bhangra", correct: false },
          { text: "Kathak", correct: true },
        ],
      },
    ]);
  });

  it("reads other ways people write them", () => {
    const one = (text: string) => {
      const { questions, problems } = parse(text);
      expect(problems).toEqual([]);
      expect(questions).toHaveLength(1);
      return questions[0].options.map((o) => (o.correct ? "*" : "") + o.text);
    };
    expect(one("Q1. Tala?\nA. one\n*B. two")).toEqual(["one", "*two"]);
    expect(one("Question 1: Tala?\nA) one\nB) two *")).toEqual(["one", "*two"]);
    expect(one("Tala?\na) one\nb) two\nCorrect answer: B) two")).toEqual(["one", "*two"]);
    expect(one("Tala?\nA) one\nB) two\nAnswer: two")).toEqual(["one", "*two"]);
    expect(one("Tala?\nA) one\nB) two\nC) three\nAnswer: A and C")).toEqual(["*one", "two", "*three"]);
    expect(one("Tala?\nA) one\nB) two\nAnswer - (b).")).toEqual(["one", "*two"]);
    expect(one("The sky is blue.\nAnswer: True")).toEqual(["*True", "False"]);
  });

  it("keeps questions apart without numbers, and joins wrapped lines", () => {
    const { questions, problems } = parse(`First question
over two lines?
A) one
which is long
B) two
Answer: B

Second question?
A) yes
B) no
Answer: A`);
    expect(problems).toEqual([]);
    expect(questions.map((q) => q.text)).toEqual(["First question\nover two lines?", "Second question?"]);
    expect(questions[0].options[0].text).toBe("one which is long");
  });

  it("does not take a decimal at the start of a line for a question number", () => {
    const { questions } = parse("How long is a saree?\n5.5 metres or more\nA) yes\nB) no\nAnswer: A");
    expect(questions).toHaveLength(1);
    expect(questions[0].text).toBe("How long is a saree?\n5.5 metres or more");
  });

  it("says what to fix, and which question", () => {
    expect(parse("1. No answer?\nA) one\nB) two").problems).toEqual([
      'Question 1: add a line with the right answer, like "Answer: A".',
    ]);
    expect(parse("1. Wrong letter?\nA) one\nB) two\nAnswer: D").problems).toEqual([
      'Question 1: the answer "D" is not one of its options.',
    ]);
    expect(parse("1. Typed?").problems).toEqual(['Question 1: add its options, like "A) ...".']);
    expect(parse("1. One?\nA) only\nAnswer: A").problems).toEqual(["Question 1: add at least two options."]);
    expect(parse("1. Zero?\nA) one\nB) two\nAnswer: A\nMarks: 0").problems).toEqual([
      "Question 1: marks must be between 0.01 and 1000.",
    ]);
    expect(parse("")).toEqual({ questions: [], problems: [] });
  });

  it("a question without options is a typed answer outside MCQ tests", () => {
    const { questions, problems } = parse("1. Explain abhinaya.\nMarks: 5\n\n2. Define tala.", "WRITTEN");
    expect(problems).toEqual([]);
    expect(questions.map((q) => [q.type, q.marks, q.options.length])).toEqual([
      ["LONG", 5, 0],
      ["LONG", 1, 0],
    ]);
  });
});

describe("marks as a spreadsheet", () => {
  const row = (extra: Partial<StudentRow>): StudentRow => ({
    student_id: 1,
    name: "Asha",
    classes: ["Diploma"],
    state: "MARKED",
    attempt_id: 1,
    tries: 1,
    score: 8.5,
    max_score: 12,
    percentage: 70.83,
    passed: true,
    absent: false,
    remarks: "",
    submitted_at: null,
    auto_submitted: false,
    ...extra,
  });

  it("has one line per student, with commas and quotes kept safe", () => {
    const csv = studentsCsv([row({ remarks: 'Good, "very" good' }), row({ name: "Banu", state: "NOT_TAKEN", score: null, max_score: null, percentage: null, passed: null })]);
    const lines = csv.replace("﻿", "").trim().split("\r\n");
    expect(lines[1]).toBe('Asha,Diploma,Marked,8.5,12,70.83,Pass,,"Good, ""very"" good"');
    expect(lines[2]).toBe("Banu,Diploma,Did not take it,,,,,,");
  });

  it("a name that looks like a formula stays text", () => {
    expect(studentsCsv([row({ name: "=HYPERLINK(1)" })])).toContain("'=HYPERLINK(1)");
    expect(studentsCsv([row({ name: "+910000000001" })])).toContain("'+910000000001");
  });
});

describe("links in typed answers", () => {
  it("finds only real web links", () => {
    expect(splitLinks("see https://youtu.be/x now")).toEqual([
      { text: "see ", url: false },
      { text: "https://youtu.be/x", url: true },
      { text: " now", url: false },
    ]);
    expect(splitLinks("javascript:alert(1)").some((p) => p.url)).toBe(false);
  });
});
