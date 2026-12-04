import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/lib/examsApi";
import type { ExamQuestion, StudentRow, TeacherExamDetail } from "@/lib/examsApi";
import ExamForm from "./ExamForm";
import FinishedPaper from "./FinishedPaper";
import PracticalMarks, { type MarksChanges } from "./PracticalMarks";
import QuestionEditor from "./QuestionEditor";
import QuestionsTab from "./QuestionsTab";
import StudentsTab from "./StudentsTab";
import { QuestionImage } from "./ui";

vi.mock("@/lib/examsApi", async (original) => ({
  ...(await original<typeof api>()),
  listExamClasses: vi.fn(),
  createExam: vi.fn(),
  updateExam: vi.fn(),
  addQuestions: vi.fn(),
  updateQuestion: vi.fn(),
  deleteQuestion: vi.fn(),
  orderQuestions: vi.fn(),
  setQuestionImage: vi.fn(),
  savePracticalMarks: vi.fn(),
  listExamStudents: vi.fn(),
}));

const question = (id: number, extra: Partial<ExamQuestion> = {}): ExamQuestion => ({
  id,
  type: "SINGLE",
  text: `Question text ${id}`,
  marks: 2,
  image_url: null,
  explanation: "",
  options: [
    { id: 1, text: "First", correct: true },
    { id: 2, text: "Second", correct: false },
  ],
  ...extra,
});

const exam = (extra: Partial<TeacherExamDetail> = {}): TeacherExamDetail => ({
  id: 7, title: "Unit test", kind: "MCQ", kind_label: "MCQ test", phase: "DRAFT", status: "DRAFT", instructions: "",
  starts_at: "2026-12-05T12:00:45Z", ends_at: "2026-12-05T13:00:45Z", duration_minutes: 30, max_attempts: 1,
  pass_percentage: 40, negative_marks: 0, question_count: 2, total_marks: 4, classes: [{ id: 3, label: "Diploma" }],
  practical_marks: null, shuffle_questions: false, show_answers: true, instant_results: false, published_at: null,
  results_published_at: null, created_by_name: "Athira", student_count: 2, started_count: 0, handed_in_count: 0,
  to_mark_count: 0, can_manage: true, questions: [question(11), question(12)], ...extra,
});

beforeEach(() => {
  vi.mocked(api.listExamClasses).mockReset().mockResolvedValue([
    { id: 3, label: "Diploma", is_group: true, student_count: 2 },
    { id: 4, label: "G 183 CMS", is_group: true, student_count: 1 },
  ]);
  for (const name of ["createExam", "updateExam", "addQuestions", "updateQuestion", "orderQuestions", "setQuestionImage"] as const) {
    vi.mocked(api[name] as () => Promise<TeacherExamDetail>).mockReset().mockResolvedValue(exam());
  }
  vi.mocked(api.savePracticalMarks).mockReset().mockResolvedValue([]);
});
afterEach(cleanup);

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = async (name: string) => act(async () => { fireEvent.click(screen.getByRole("button", { name })); });

describe("making an exam", () => {
  it("needs a name and a class, and sends what was chosen", async () => {
    const onSaved = vi.fn();
    render(<ExamForm kind="MCQ" onSaved={onSaved} />);
    await screen.findByText("G 183 CMS");
    await press("Save and add questions");
    expect(screen.getByRole("alert")).toHaveTextContent("Please enter a name");
    type("Name of the exam", "Unit test 2");
    await press("Save and add questions");
    expect(screen.getByRole("alert")).toHaveTextContent("Choose at least one class.");
    fireEvent.click(screen.getByLabelText(/G 183 CMS/));
    type("Start date", "2026-12-05");
    type("Start time", "17:30");
    // The end date follows the start date, so only its time is left.
    expect((screen.getByLabelText("End date") as HTMLInputElement).value).toBe("2026-12-05");
    type("End time", "17:00");
    await press("Save and add questions");
    expect(screen.getByRole("alert")).toHaveTextContent("The end must be after the start.");
    type("End time", "18:30");
    await press("Save and add questions");
    expect(api.createExam).toHaveBeenCalledWith({
      kind: "MCQ", title: "Unit test 2", instructions: "", batch_ids: [4],
      starts_at: new Date("2026-12-05T17:30").toISOString(), ends_at: new Date("2026-12-05T18:30").toISOString(),
      duration_minutes: null, max_attempts: 1, practical_marks: null, pass_percentage: 40, negative_marks: 0,
      shuffle_questions: false, show_answers: true, instant_results: false,
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it("a mock test starts with any number of tries and instant marks, and may stay open", async () => {
    render(<ExamForm kind="MOCK" onSaved={vi.fn()} />);
    await screen.findByText("Diploma");
    type("Name of the exam", "Practice");
    fireEvent.click(screen.getByLabelText(/Diploma/));
    type("Start date", "2026-12-05");
    type("Start time", "09:00");
    expect((screen.getByLabelText("End date") as HTMLInputElement).value).toBe("");
    await press("Save and add questions");
    expect(vi.mocked(api.createExam).mock.calls[0][0]).toMatchObject({ max_attempts: 0, instant_results: true, ends_at: null });
  });

  it("a practical asks for total marks, not for questions or tries", async () => {
    render(<ExamForm kind="PRACTICAL" onSaved={vi.fn()} />);
    await screen.findByText("Diploma");
    expect(screen.getByLabelText("Total marks")).toBeInTheDocument();
    expect(screen.queryByLabelText("Tries for each student")).toBeNull();
    expect(screen.queryByText("Mix the order of questions for each student")).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });
});

describe("changing an exam", () => {
  it("sends only what was changed, so a start with seconds is never moved", async () => {
    render(<ExamForm kind="MCQ" exam={exam()} onSaved={vi.fn()} />);
    await screen.findByText("G 183 CMS");
    type("Name of the exam", "New name");
    await press("Save changes");
    expect(api.updateExam).toHaveBeenCalledWith(7, { title: "New name" });
  });

  it("sends nothing when nothing was changed", async () => {
    render(<ExamForm kind="MCQ" exam={exam()} onSaved={vi.fn()} />);
    await screen.findByText("G 183 CMS");
    await press("Save changes");
    expect(api.updateExam).not.toHaveBeenCalled();
    expect(screen.getByText("Saved")).toBeInTheDocument();
  });

  it("locks what can't change after students started, but not the end", async () => {
    render(<ExamForm kind="MCQ" exam={exam({ started_count: 1, status: "PUBLISHED", phase: "OPEN" })} onSaved={vi.fn()} />);
    await screen.findByText("G 183 CMS");
    for (const label of ["Start date", "Start time", "Marks cut for a wrong choice"]) expect(screen.getByLabelText(label)).toBeDisabled();
    expect(screen.getByLabelText(/Diploma/)).toBeDisabled();
    expect(screen.getByLabelText(/G 183 CMS/)).toBeEnabled();
    expect(screen.getByLabelText("End time")).toBeEnabled();
  });

  it("is read only for a teacher of only some of its classes", async () => {
    render(<ExamForm kind="MCQ" exam={exam({ can_manage: false })} onSaved={vi.fn()} />);
    await screen.findByText(/Only a teacher of every class/);
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.getByLabelText("Name of the exam")).toBeDisabled();
  });
});

describe("questions", () => {
  it("checks a question before saving it", async () => {
    render(<QuestionEditor exam={exam()} onSaved={vi.fn()} onClose={vi.fn()} />);
    const problem = async (text: string) => {
      await press("Save question");
      expect(screen.getByRole("alert")).toHaveTextContent(text);
    };
    await problem("Please type the question.");
    type("Question", "Who?");
    await problem("Give at least two options.");
    type("Option A", "Bharata");
    type("Option B", "Kalidasa");
    await problem("Tick the right answer.");
    fireEvent.click(screen.getByLabelText("Option C is right"));
    await problem("The right answer is empty.");
    fireEvent.click(screen.getByLabelText("Option A is right"));
    await press("Save question");
    expect(api.addQuestions).toHaveBeenCalledWith(7, [
      { type: "SINGLE", text: "Who?", marks: 1, explanation: "", options: [{ text: "Bharata", correct: true }, { text: "Kalidasa", correct: false }] },
    ]);
  });

  it("only one option can be right in a choose-one question", async () => {
    render(<QuestionEditor exam={exam()} question={question(11)} onSaved={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByLabelText("Option B is right"));
    await press("Save question");
    expect(vi.mocked(api.updateQuestion).mock.calls[0][2].options).toEqual([
      { id: 1, text: "First", correct: false },
      { id: 2, text: "Second", correct: true },
    ]);
  });

  it("offers True / False, and typed and file answers only outside MCQ tests", async () => {
    const { unmount } = render(<QuestionEditor exam={exam()} onSaved={vi.fn()} onClose={vi.fn()} />);
    await press("True / False");
    expect((screen.getByLabelText("Option A") as HTMLInputElement).value).toBe("True");
    expect(screen.getByLabelText("Type").querySelectorAll("option")).toHaveLength(6);
    unmount();
    render(<QuestionEditor exam={exam({ kind: "WRITTEN" })} onSaved={vi.fn()} onClose={vi.fn()} />);
    expect((screen.getByLabelText("Type") as HTMLSelectElement).value).toBe("LONG");
    type("Question", "Explain abhinaya.");
    await press("Save question");
    expect(vi.mocked(api.addQuestions).mock.calls[0][1][0]).toMatchObject({ type: "LONG", options: [] });
  });

  const saved = () => vi.mocked(api.addQuestions).mock.calls.at(-1)?.[1][0];
  const chooseType = (label: string) => {
    const select = screen.getByLabelText("Type") as HTMLSelectElement;
    const option = [...select.options].find((o) => o.text === label);
    fireEvent.change(select, { target: { value: option?.value } });
  };

  it("fill in the blanks: one right answer box for each blank", async () => {
    render(<QuestionEditor exam={exam()} onSaved={vi.fn()} onClose={vi.fn()} />);
    chooseType("Fill in the blanks");
    type("Question", "Who wrote it?");
    await press("Save question");
    expect(screen.getByRole("alert")).toHaveTextContent("Type ___ (three underscores)");
    type("Question", "The Natya Shastra was written by");
    await press("Add a blank to the question");
    expect((screen.getByLabelText("Question") as HTMLTextAreaElement).value).toBe("The Natya Shastra was written by ___");
    type("Question", "The Natya Shastra was written by ___ in ___.");
    type("Right answer for blank 1", "Bharata / Bharata Muni");
    await press("Save question");
    expect(screen.getByRole("alert")).toHaveTextContent("Blank 2: type its right answer.");
    type("Right answer for blank 2", "Sanskrit");
    await press("Save question");
    expect(saved()).toMatchObject({
      type: "BLANK",
      options: [{ answers: ["Bharata", "Bharata Muni"] }, { answers: ["Sanskrit"] }],
    });
  });

  it("match the pairs: each item with its answer, empty rows left out", async () => {
    render(<QuestionEditor exam={exam()} onSaved={vi.fn()} onClose={vi.fn()} />);
    chooseType("Match the pairs");
    type("Question", "Match each dance with its state.");
    type("Item 1", "Kathakali");
    type("Right answer for item 1", "Kerala");
    type("Item 2", "Odissi");
    await press("Save question");
    expect(screen.getByRole("alert")).toHaveTextContent("Fill in both sides of each pair.");
    type("Right answer for item 2", "kerala ");
    await press("Save question");
    expect(screen.getByRole("alert")).toHaveTextContent("Each answer on the right must be different.");
    type("Right answer for item 2", "Odisha");
    await press("Save question");
    expect(saved()).toMatchObject({
      type: "MATCH",
      options: [{ text: "Kathakali", match: "Kerala" }, { text: "Odissi", match: "Odisha" }],
    });
  });

  it("put in order: the items in the order they are arranged", async () => {
    render(<QuestionEditor exam={exam()} onSaved={vi.fn()} onClose={vi.fn()} />);
    chooseType("Put in order");
    type("Question", "Put the parts of a margam in order.");
    type("Item 1", "Alarippu");
    type("Item 2", "Varnam");
    type("Item 3", "Jatiswaram");
    await press("Move item 3 up");
    await press("Save question");
    expect(saved()?.options).toEqual([{ text: "Alarippu" }, { text: "Jatiswaram" }, { text: "Varnam" }]);
  });

  it("number answer: the number and how far off it may be", async () => {
    render(<QuestionEditor exam={exam()} onSaved={vi.fn()} onClose={vi.fn()} />);
    chooseType("Number answer");
    type("Question", "How many beats are in Adi tala?");
    type("Right number", "eight");
    await press("Save question");
    expect(screen.getByRole("alert")).toHaveTextContent("Type the right number");
    type("Right number", "8");
    await press("Save question");
    expect(saved()).toMatchObject({ type: "NUMBER", options: [{ value: "8", tolerance: "0" }] });
  });

  it("a performance video exam starts with a video question", async () => {
    render(<QuestionEditor exam={exam({ kind: "VIDEO" })} onSaved={vi.fn()} onClose={vi.fn()} />);
    expect((screen.getByLabelText("Type") as HTMLSelectElement).value).toBe("VIDEO");
    expect(screen.getByText(/record a video on the website, or upload one/)).toBeInTheDocument();
    type("Question", "Perform the Alarippu.");
    await press("Save question");
    expect(saved()).toMatchObject({ type: "VIDEO", options: [] });
  });

  it("after students start, the order can still be corrected, and the items keep their ids", async () => {
    const order = question(13, {
      type: "ORDER",
      options: [{ id: 52, text: "Alarippu" }, { id: 17, text: "Varnam" }, { id: 33, text: "Jatiswaram" }],
    });
    render(<QuestionEditor exam={exam({ started_count: 1 })} question={order} onSaved={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByLabelText("Item 1")).toBeDisabled();
    await press("Move item 3 up");
    await press("Save question");
    expect(vi.mocked(api.updateQuestion).mock.calls[0][2].options).toEqual([
      { id: 52, text: "Alarippu" }, { id: 33, text: "Jatiswaram" }, { id: 17, text: "Varnam" },
    ]);
  });

  it("a picture that fails does not add the question twice", async () => {
    vi.mocked(api.setQuestionImage).mockRejectedValue(new api.ApiError(400, "The file is too big."));
    const onSaved = vi.fn();
    render(<QuestionEditor exam={exam()} question={question(11)} onSaved={onSaved} onClose={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Picture (optional)"), { target: { files: [new File(["x"], "m.png", { type: "image/png" })] } });
    await press("Save question");
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onSaved.mock.calls[0][2]).toContain("The file is too big.");
  });

  it("after students started only the right answer can be corrected", () => {
    render(<QuestionEditor exam={exam({ started_count: 1 })} question={question(11)} onSaved={vi.fn()} onClose={vi.fn()} />);
    for (const label of ["Type", "Marks", "Question", "Option A"]) expect(screen.getByLabelText(label)).toBeDisabled();
    expect(screen.getByLabelText("Option B is right")).toBeEnabled();
    expect(screen.queryByText("Add option")).toBeNull();
  });

  it("moves a question", async () => {
    const onChange = vi.fn();
    render(<QuestionsTab exam={exam()} onChange={onChange} />);
    await press("Move question 1 down");
    expect(api.orderQuestions).toHaveBeenCalledWith(7, [12, 11]);
    expect(onChange).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Move question 1 up" })).toBeDisabled();
  });

  it("can't be added or removed after students started, or by a teacher of only some classes", () => {
    const { rerender } = render(<QuestionsTab exam={exam({ started_count: 1 })} onChange={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Add question" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove question 1" })).toBeNull();
    expect(screen.getByRole("button", { name: "Change question 1" })).toBeInTheDocument();
    rerender(<QuestionsTab exam={exam({ can_manage: false })} onChange={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Change question 1" })).toBeNull();
  });

  it("adds pasted questions only when there is nothing to fix", async () => {
    render(<QuestionsTab exam={exam()} onChange={vi.fn()} />);
    await press("Paste many");
    type("Questions", "1. Who?\nA) one\nB) two");
    expect(screen.getByRole("alert")).toHaveTextContent("Question 1: add a line with the right answer");
    expect(screen.getByRole("button", { name: "Add 1 question" })).toBeDisabled();
    type("Questions", "1. Who?\nA) one\nB) two\nAnswer: B");
    await press("Add 1 question");
    expect(vi.mocked(api.addQuestions).mock.calls[0][1]).toHaveLength(1);
  });
});

const row = (id: number, name: string, extra: Partial<StudentRow> = {}): StudentRow => ({
  student_id: id, name, classes: ["Diploma"], state: "NOT_STARTED", attempt_id: null, tries: 0, score: null, max_score: null,
  percentage: null, passed: null, absent: false, remarks: "", submitted_at: null, auto_submitted: false, ...extra,
});

/** Holds the unsaved marks, like the exam page does. */
function Practical({ exam: shown, onSaved }: { exam: TeacherExamDetail; onSaved: (rows: StudentRow[]) => void }) {
  const [changes, setChanges] = useState<MarksChanges>({});
  const [away, setAway] = useState(false);
  const rows = [row(1, "Asha"), row(2, "Banu"), row(3, "Chitra", { state: "MARKED", score: 30, max_score: 50, passed: true })];
  return (
    <>
      <button onClick={() => setAway(!away)}>Other tab</button>
      {!away && <PracticalMarks exam={shown} rows={rows} changes={changes} setChanges={setChanges} onSaved={onSaved} />}
    </>
  );
}

describe("practical marks", () => {
  const practical = exam({ kind: "PRACTICAL", status: "PUBLISHED", phase: "OPEN", practical_marks: 50, questions: [] });

  it("saves only the students that were changed", async () => {
    const onSaved = vi.fn();
    render(<Practical exam={practical} onSaved={onSaved} />);
    expect(screen.getByRole("button", { name: "Save marks" })).toBeDisabled();
    type("Marks of Asha", "41.5");
    type("Remarks for Asha", "Lovely");
    fireEvent.click(screen.getAllByLabelText("Absent")[1]);
    expect(screen.getByText("2 students not saved yet")).toBeInTheDocument();
    await press("Save marks");
    expect(api.savePracticalMarks).toHaveBeenCalledWith(7, [
      { student_id: 1, marks: 41.5, absent: false, remarks: "Lovely" },
      { student_id: 2, marks: null, absent: true, remarks: "" },
    ]);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
  });

  it("does not save marks above the total, or remarks alone", async () => {
    render(<Practical exam={practical} onSaved={vi.fn()} />);
    type("Marks of Asha", "51");
    await press("Save marks");
    expect(screen.getByRole("alert")).toHaveTextContent("Asha: marks must be from 0 to 50.");
    type("Marks of Asha", "");
    expect(screen.queryByRole("alert")).toBeNull();
    type("Remarks for Banu", "Good");
    await press("Save marks");
    expect(screen.getByRole("alert")).toHaveTextContent("Banu: enter marks or tick Absent.");
    expect(api.savePracticalMarks).not.toHaveBeenCalled();
  });

  it("changing back to what was saved leaves nothing to save", () => {
    render(<Practical exam={practical} onSaved={vi.fn()} />);
    type("Marks of Chitra", "31");
    type("Marks of Chitra", "30");
    expect(screen.getByRole("button", { name: "Save marks" })).toBeDisabled();
  });

  it("looking at another tab does not lose what was typed", async () => {
    render(<Practical exam={practical} onSaved={vi.fn()} />);
    type("Marks of Asha", "41.5");
    await press("Other tab");
    await press("Other tab");
    expect(screen.getByLabelText("Marks of Asha")).toHaveValue(41.5);
    expect(screen.getByText("1 student not saved yet")).toBeInTheDocument();
  });

  it("needs the exam to be published", () => {
    render(<Practical exam={{ ...practical, status: "DRAFT" }} onSaved={vi.fn()} />);
    expect(screen.getByText(/Publish this exam first/)).toBeInTheDocument();
    expect(screen.getByLabelText("Marks of Asha")).toBeDisabled();
  });
});

describe("the student list", () => {
  it("has a button for each paper: mark it, or look at it", async () => {
    vi.mocked(api.listExamStudents).mockResolvedValue([
      row(1, "Asha", { state: "SUBMITTED", attempt_id: 5, submitted_at: "2026-12-05T12:30:00Z" }),
      row(2, "Banu", { state: "MARKED", attempt_id: 6, score: 3, max_score: 4, percentage: 75, passed: true }),
      row(3, "Chitra", { state: "IN_PROGRESS", attempt_id: 8 }),
    ]);
    await act(async () => {
      render(<StudentsTab exam={exam({ status: "PUBLISHED", phase: "ENDED" })} changes={{}} setChanges={vi.fn()} onChanged={vi.fn()} />);
    });
    expect(screen.getByText("3 students, 2 submitted, 1 to mark")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Mark paper" })).toHaveAttribute("href", "/admin/exams/7/papers/5");
    expect(screen.getByRole("link", { name: "Open paper" })).toHaveAttribute("href", "/admin/exams/7/papers/6");
    expect(screen.getAllByText("75%").length).toBeGreaterThan(0);
  });
});

describe("ending an exam", () => {
  it("loads the student list again", async () => {
    vi.mocked(api.listExamStudents).mockReset().mockResolvedValueOnce([row(1, "Asha")]).mockResolvedValueOnce([row(1, "Asha", { state: "NOT_TAKEN" })]);
    const list = (phase: "OPEN" | "ENDED") => (
      <StudentsTab exam={exam({ status: "PUBLISHED", phase })} changes={{}} setChanges={vi.fn()} onChanged={vi.fn()} />
    );
    const view = render(list("OPEN"));
    expect((await screen.findAllByText("Not started")).length).toBeGreaterThan(0);
    view.rerender(list("ENDED"));
    expect((await screen.findAllByText("Did not take it")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Not started")).toBeNull();
  });
});

describe("the picture of a question", () => {
  const picture = () => screen.getByAltText("Picture for this question") as HTMLImageElement;

  it("asks for a new link once by itself, then only when asked", async () => {
    const renew = vi.fn().mockResolvedValue(undefined);
    const view = render(<QuestionImage url="/old.png" onRenew={renew} />);
    await act(async () => { fireEvent.error(picture()); });
    expect(renew).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/The picture did not load/)).toBeInTheDocument();

    view.rerender(<QuestionImage url="/new.png" onRenew={renew} />);
    expect(picture().getAttribute("src")).toBe("/new.png");
    await act(async () => { fireEvent.error(picture()); });
    expect(renew).toHaveBeenCalledTimes(1);

    await press("Try again");
    expect(renew).toHaveBeenCalledTimes(2);
    expect(picture().getAttribute("src")).toBe("/new.png");
  });

  it("is nothing for a question without one", () => {
    const { container } = render(<QuestionImage url={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("a student's result", () => {
  const paper = {
    id: 1, status: "MARKED" as const, exam: exam({ phase: "ENDED" }), submitted_at: "2026-12-05T12:30:00Z", auto_submitted: false,
    result: { attempt_id: 1, score: 2, max_score: 4, percentage: 50, passed: true, absent: false, remarks: "Well done" },
    questions: [
      { ...question(11), answer: { selected: [2], text: "", response: [], files: [], marks: 0, feedback: "" } },
      { ...question(12, { options: [{ id: 1, text: "First" }, { id: 2, text: "Second" }] }), answer: { selected: [2], text: "", response: [], files: [], marks: 2, feedback: "Nice" } },
    ],
  };

  it("shows marks, right answers when they are given out, and the teacher's words", () => {
    render(<FinishedPaper paper={paper} />);
    expect(screen.getByText("Pass")).toBeInTheDocument();
    expect(screen.getByText("Well done")).toBeInTheDocument();
    expect(screen.getByText("Nice")).toBeInTheDocument();
    // Question 1 has its key: one right, one wrong. Question 2 has none, so nothing is marked.
    expect(screen.getAllByLabelText("Right answer")).toHaveLength(1);
    expect(screen.getAllByLabelText("Wrong")).toHaveLength(1);
  });

  it("says to wait when there are no marks yet", () => {
    render(<FinishedPaper paper={{ ...paper, status: "SUBMITTED", result: null, questions: [] }} />);
    expect(screen.getByText(/You will get a notification when your marks are ready/)).toBeInTheDocument();
    expect(screen.queryByText("Pass")).toBeNull();
  });
});
