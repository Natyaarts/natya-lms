import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/lib/examsApi";
import type { AnswerFile, MyPaper, PaperClock, PaperQuestion } from "@/lib/examsApi";
import WritingPaper from "./WritingPaper";

vi.mock("@/lib/examsApi", async (original) => ({
  ...(await original<typeof api>()),
  saveAnswer: vi.fn(),
  submitAttempt: vi.fn(),
  getAttempt: vi.fn(),
  getAttemptClock: vi.fn(),
  uploadAnswerFile: vi.fn(),
  uploadBigFile: vi.fn(),
  deleteAnswerFile: vi.fn(),
}));

const START = new Date("2026-12-05T12:00:00Z").getTime();
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const clock = (extra: Partial<PaperClock> = {}): PaperClock => ({
  status: "IN_PROGRESS",
  deadline: at(600),
  server_now: new Date(Date.now()).toISOString(),
  ...extra,
});

const question = (id: number, extra: Partial<PaperQuestion> = {}): PaperQuestion => ({
  id,
  type: "SINGLE",
  text: `Question text ${id}`,
  marks: 1,
  image_url: null,
  options: [
    { id: 1, text: "First" },
    { id: 2, text: "Second" },
  ],
  answer: { selected: [], text: "", response: [], files: [] },
  ...extra,
});

const paper = (extra: Partial<MyPaper> = {}): MyPaper => ({
  id: 5,
  status: "IN_PROGRESS",
  exam: {
    id: 1, title: "Unit test", kind: "WRITTEN", kind_label: "Written exam", phase: "OPEN", instructions: "",
    starts_at: at(-60), ends_at: at(600), duration_minutes: null, max_attempts: 1, pass_percentage: 40,
    negative_marks: 0, question_count: 2, total_marks: 2,
  },
  deadline: at(600),
  server_now: at(0),
  questions: [question(11), question(12, { type: "LONG", options: [] })],
  ...extra,
});

const finished: MyPaper = { ...paper(), status: "SUBMITTED", questions: [] };
const STORE = "natya_exam_unsaved_5";
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  localStorage.clear();
  window.scrollTo = vi.fn() as never;
  vi.mocked(api.saveAnswer).mockReset().mockImplementation(async () => clock());
  vi.mocked(api.submitAttempt).mockReset().mockResolvedValue(finished);
  vi.mocked(api.getAttempt).mockReset().mockResolvedValue(finished);
  vi.mocked(api.getAttemptClock).mockReset().mockImplementation(async () => clock());
  vi.mocked(api.uploadAnswerFile).mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const choose = (text: string) => fireEvent.click(screen.getByText(text));
const submitButtons = () => screen.getAllByRole("button", { name: "Submit" });

describe("questions the computer marks", () => {
  const only = (q: PaperQuestion) => paper({ questions: [q] });

  it("fill in the blanks: a box for each blank", async () => {
    const q = question(11, { type: "BLANK", text: "Written by ___ in ___.", options: [{ id: 1 }, { id: 2 }] });
    render(<WritingPaper paper={only(q)} onFinished={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Blank 2"), { target: { value: "Sanskrit" } });
    await tick(1500);
    expect(api.saveAnswer).toHaveBeenLastCalledWith(5, 11, { response: ["", "Sanskrit"] });
    expect(screen.getAllByLabelText("Question 1, answered").length).toBeGreaterThan(0);
  });

  it("match the pairs: an answer chosen for each item", async () => {
    const q = question(11, {
      type: "MATCH",
      options: [{ id: 1, text: "Kathakali" }, { id: 2, text: "Odissi" }],
      choices: [{ id: 41, text: "Odisha" }, { id: 17, text: "Kerala" }],
    });
    render(<WritingPaper paper={only(q)} onFinished={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Answer for Kathakali"), { target: { value: "17" } });
    await tick(0);
    expect(api.saveAnswer).toHaveBeenLastCalledWith(5, 11, { response: [17, null] });
  });

  it("put in order: nothing is answered until an item is moved", async () => {
    const q = question(11, { type: "ORDER", options: [{ id: 52, text: "Varnam" }, { id: 17, text: "Alarippu" }] });
    render(<WritingPaper paper={only(q)} onFinished={vi.fn()} />);
    expect(screen.getByText(/Not answered yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("Move Alarippu up"));
    await tick(0);
    expect(api.saveAnswer).toHaveBeenLastCalledWith(5, 11, { selected: [17, 52] });
    expect(screen.queryByText(/Not answered yet/)).toBeNull();
  });

  it("number answer", async () => {
    render(<WritingPaper paper={only(question(11, { type: "NUMBER", options: [] }))} onFinished={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "8" } });
    await tick(1500);
    expect(api.saveAnswer).toHaveBeenLastCalledWith(5, 11, { text: "8" });
  });
});

describe("recordings", () => {
  const video = question(11, { type: "VIDEO", options: [] });
  const file = (name: string, size: number, type = "video/mp4") => {
    const f = new File(["x"], name, { type });
    Object.defineProperty(f, "size", { value: size });
    return f;
  };
  const choose = (f: File) => fireEvent.change(screen.getByLabelText("Choose a video"), { target: { files: [f] } });
  const sent = { files: [{ id: 3, name: "dance.mp4", size: 1, url: "/dance.mp4" }] };

  it("a small video is sent to the server, a big one straight to storage", async () => {
    vi.mocked(api.uploadAnswerFile).mockResolvedValue(sent);
    vi.mocked(api.uploadBigFile).mockImplementation(async (_id, _q, _file, onProgress) => {
      onProgress(0.5);
      return sent;
    });
    render(<WritingPaper paper={paper({ questions: [video] })} onFinished={vi.fn()} />);
    choose(file("small.mp4", 5 * 1024 * 1024));
    await tick(0);
    expect(api.uploadAnswerFile).toHaveBeenCalledTimes(1);
    choose(file("big.mp4", 300 * 1024 * 1024));
    await tick(0);
    expect(api.uploadBigFile).toHaveBeenCalledTimes(1);
    expect(screen.getByText("dance.mp4")).toBeInTheDocument();
  });

  it("refuses what is not a video, or too big", async () => {
    render(<WritingPaper paper={paper({ questions: [video] })} onFinished={vi.fn()} />);
    choose(file("notes.pdf", 1000, "application/pdf"));
    await tick(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Please choose a video");
    choose(file("long.mp4", 2048 * 1024 * 1024));
    await tick(0);
    expect(screen.getByRole("alert")).toHaveTextContent("The limit is 1 GB.");
    expect(api.uploadAnswerFile).not.toHaveBeenCalled();
  });

  it("a recording without an ending in its name gets one from its type", async () => {
    vi.mocked(api.uploadAnswerFile).mockResolvedValue(sent);
    render(<WritingPaper paper={paper({ questions: [video] })} onFinished={vi.fn()} />);
    choose(file("VID_2026", 1000, "video/quicktime"));
    await tick(0);
    expect(vi.mocked(api.uploadAnswerFile).mock.calls[0][2].name).toBe("VID_2026.mov");
  });
});

describe("pictures", () => {
  it("a link that no longer works is replaced by a new one", async () => {
    const withPicture = (url: string) => paper({ questions: [question(11, { image_url: url }), question(12)] });
    vi.mocked(api.getAttempt).mockResolvedValue(withPicture("/new.png"));
    render(<WritingPaper paper={withPicture("/old.png")} onFinished={vi.fn()} />);
    await act(async () => { fireEvent.error(screen.getByAltText("Picture for this question")); });
    expect(api.getAttempt).toHaveBeenCalledWith(5);
    expect(screen.getByAltText("Picture for this question")).toHaveAttribute("src", "/new.png");
  });
});

describe("answers are saved as the student goes", () => {
  it("saves a choice at once and typing a moment later", async () => {
    render(<WritingPaper paper={paper()} onFinished={vi.fn()} />);
    choose("Second");
    await tick(0);
    expect(api.saveAnswer).toHaveBeenLastCalledWith(5, 11, { selected: [2] });
    expect(screen.getByText("Saved")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    const box = screen.getByLabelText("Your answer");
    fireEvent.change(box, { target: { value: "Abhi" } });
    fireEvent.change(box, { target: { value: "Abhinaya" } });
    await tick(500);
    expect(api.saveAnswer).toHaveBeenCalledTimes(1);
    await tick(600);
    expect(api.saveAnswer).toHaveBeenCalledTimes(2);
    expect(api.saveAnswer).toHaveBeenLastCalledWith(5, 12, { text: "Abhinaya" });
    expect(localStorage.getItem(STORE)).toBeNull();
  });

  it("keeps trying without internet, and keeps the answer in the browser meanwhile", async () => {
    vi.mocked(api.saveAnswer).mockRejectedValueOnce(new api.ApiError(0, "No connection"));
    render(<WritingPaper paper={paper()} onFinished={vi.fn()} />);
    choose("First");
    await tick(0);
    expect(screen.getByText(/Not saved, trying again/)).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(STORE) as string)).toEqual([[11, { selected: [1] }]]);
    await tick(3000);
    expect(api.saveAnswer).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(localStorage.getItem(STORE)).toBeNull();
  });

  it("sends answers left over from a closed page, and shows them", async () => {
    localStorage.setItem(STORE, JSON.stringify([[11, { selected: [2] }], [999, { text: "other paper" }]]));
    render(<WritingPaper paper={paper()} onFinished={vi.fn()} />);
    expect((screen.getAllByRole("radio")[1] as HTMLInputElement).checked).toBe(true);
    await tick(0);
    expect(vi.mocked(api.saveAnswer).mock.calls).toEqual([[5, 11, { selected: [2] }]]);
  });

  it("an answer changed while it was being sent is sent again", async () => {
    let finish: (c: PaperClock) => void = () => undefined;
    vi.mocked(api.saveAnswer).mockImplementationOnce(() => new Promise((r) => { finish = r; }));
    render(<WritingPaper paper={paper()} onFinished={vi.fn()} />);
    choose("First");
    await tick(0);
    choose("Second");
    await tick(0);
    expect(api.saveAnswer).toHaveBeenCalledTimes(1);
    await act(async () => finish(clock()));
    await tick(0);
    expect(api.saveAnswer).toHaveBeenLastCalledWith(5, 11, { selected: [2] });
  });

  it("shows why an answer was not taken, and goes on with the others", async () => {
    vi.mocked(api.saveAnswer).mockRejectedValueOnce(new api.ApiError(400, "Choose only one option."));
    render(<WritingPaper paper={paper()} onFinished={vi.fn()} />);
    choose("First");
    await tick(0);
    expect(screen.getByRole("alert")).toHaveTextContent("Choose only one option.");
    choose("Second");
    await tick(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.saveAnswer).toHaveBeenCalledTimes(2);
  });

  it("clears an answer", async () => {
    render(<WritingPaper paper={paper({ questions: [question(11, { answer: { selected: [1], text: "", response: [], files: [] } })] })} onFinished={vi.fn()} />);
    fireEvent.click(screen.getByText("Clear my answer"));
    await tick(0);
    expect(api.saveAnswer).toHaveBeenLastCalledWith(5, 11, { selected: [] });
  });
});

describe("submitting", () => {
  it("asks first, says what is not answered, and waits for the last answer", async () => {
    const onFinished = vi.fn();
    render(<WritingPaper paper={paper()} onFinished={onFinished} />);
    choose("First");
    fireEvent.click(submitButtons()[0]);
    expect(screen.getByRole("dialog")).toHaveTextContent("You have answered 1 of 2. 1 question not answered.");
    expect(api.submitAttempt).not.toHaveBeenCalled();
    const order: string[] = [];
    vi.mocked(api.saveAnswer).mockImplementation(async () => { order.push("save"); return clock(); });
    vi.mocked(api.submitAttempt).mockImplementation(async () => { order.push("submit"); return finished; });
    fireEvent.click(submitButtons().at(-1) as HTMLElement);
    await tick(0);
    expect(order).toEqual(["save", "submit"]);
    expect(onFinished).toHaveBeenCalledWith(finished);
  });

  it("does not submit while an answer is not saved", async () => {
    vi.mocked(api.saveAnswer).mockRejectedValue(new api.ApiError(0, "No connection"));
    render(<WritingPaper paper={paper()} onFinished={vi.fn()} />);
    choose("First");
    await tick(0);
    fireEvent.click(submitButtons()[0]);
    fireEvent.click(submitButtons().at(-1) as HTMLElement);
    await tick(0);
    expect(api.submitAttempt).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent("Some answers are not saved yet");
  });
});

describe("the clock", () => {
  it("follows the server's time, not the phone's", () => {
    // This phone is two minutes behind the server.
    render(<WritingPaper paper={paper({ server_now: at(120) })} onFinished={vi.fn()} />);
    expect(screen.getByRole("timer")).toHaveTextContent("8:00");
  });

  it("submits by itself when time is over, with the last answer", async () => {
    const onFinished = vi.fn();
    vi.mocked(api.getAttemptClock).mockImplementation(async () => clock({ deadline: at(10) }));
    vi.mocked(api.saveAnswer).mockImplementation(async () => clock({ deadline: at(10) }));
    render(<WritingPaper paper={paper({ deadline: at(10) })} onFinished={onFinished} />);
    await tick(9000);
    expect(api.submitAttempt).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.change(screen.getByLabelText("Your answer"), { target: { value: "last words" } });
    await tick(1500);
    expect(api.saveAnswer).toHaveBeenCalledWith(5, 12, { text: "last words" });
    expect(api.submitAttempt).toHaveBeenCalledTimes(1);
    expect(onFinished).toHaveBeenCalledWith(finished);
  });

  it("goes on when the teacher gave more time at the last moment", async () => {
    vi.mocked(api.getAttemptClock).mockImplementation(async () => clock({ deadline: at(310) }));
    render(<WritingPaper paper={paper({ deadline: at(10) })} onFinished={vi.fn()} />);
    await tick(10_600);
    expect(api.submitAttempt).not.toHaveBeenCalled();
    expect(screen.getByRole("timer")).toHaveTextContent(/^(5:00|4:59)$/);
    expect(screen.queryByText(/Submitting/)).toBeNull();
  });

  it("keeps trying when there is no internet at the end", async () => {
    const onFinished = vi.fn();
    vi.mocked(api.getAttemptClock).mockImplementation(async () => clock({ deadline: at(10) }));
    vi.mocked(api.submitAttempt).mockRejectedValueOnce(new api.ApiError(0, "No connection"));
    render(<WritingPaper paper={paper({ deadline: at(10) })} onFinished={onFinished} />);
    await tick(10_600);
    expect(screen.getByText("No connection. Trying again...")).toBeInTheDocument();
    await tick(3100);
    expect(onFinished).toHaveBeenCalledWith(finished);
  });

  it("shows the result when the teacher ended the exam", async () => {
    const onFinished = vi.fn();
    vi.mocked(api.getAttemptClock).mockImplementation(async () => clock({ status: "SUBMITTED" }));
    render(<WritingPaper paper={paper()} onFinished={onFinished} />);
    await tick(30_100);
    expect(onFinished).toHaveBeenCalledWith(finished);
    expect(api.submitAttempt).not.toHaveBeenCalled();
  });

  it("days away: says how many days are left instead of a long clock", async () => {
    render(<WritingPaper paper={paper({ deadline: at(3 * 86_400 - 120) })} onFinished={vi.fn()} />);
    await tick(0);
    expect(screen.getByRole("timer")).toHaveTextContent("2 days left");
    expect(screen.getByRole("timer")).not.toHaveTextContent(":");
  });

  it("shows no clock when there is no time limit", async () => {
    render(<WritingPaper paper={paper({ deadline: null })} onFinished={vi.fn()} />);
    await tick(5000);
    expect(screen.queryByRole("timer")).toBeNull();
    expect(api.submitAttempt).not.toHaveBeenCalled();
  });
});

describe("files", () => {
  const pick = async (...files: File[]) => {
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    await act(async () => { fireEvent.change(input, { target: { files } }); });
    await tick(0);
  };

  it("uploads photos one after another and shows them", async () => {
    vi.mocked(api.uploadAnswerFile)
      .mockResolvedValueOnce({ files: [{ id: 1, name: "a.png", size: 10, url: "http://x/a.png" }] })
      .mockResolvedValueOnce({ files: [{ id: 1, name: "a.png", size: 10, url: "http://x/a.png" }, { id: 2, name: "b.pdf", size: 10, url: "http://x/b.pdf" }] });
    render(<WritingPaper paper={paper()} onFinished={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await pick(new File(["x"], "a.png"), new File(["x"], "b.pdf"));
    expect(api.uploadAnswerFile).toHaveBeenCalledTimes(2);
    expect(screen.getByText("b.pdf")).toBeInTheDocument();
    // A file alone counts as an answer.
    expect(screen.getAllByLabelText("Question 2, answered").length).toBeGreaterThan(0);
  });

  it("while a file is uploading, the Submit box says so and waits", async () => {
    let finish: (reply: { files: AnswerFile[] }) => void = () => undefined;
    vi.mocked(api.uploadAnswerFile).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<WritingPaper paper={paper()} onFinished={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await pick(new File(["x"], "a.png"));
    fireEvent.click(screen.getAllByRole("button", { name: "Submit" })[0]);
    const box = screen.getByRole("dialog");
    expect(box).toHaveTextContent("A file is still uploading.");
    expect(within(box).getByRole("button", { name: "Submit" })).toBeDisabled();
    expect(within(box).getByRole("button", { name: "Not now" })).toBeEnabled();
    await act(async () => { finish({ files: [{ id: 1, name: "a.png", size: 10, url: "http://x/a.png" }] }); });
    await tick(0);
    expect(within(box).getByRole("button", { name: "Submit" })).toBeEnabled();
    expect(box).not.toHaveTextContent("still uploading");
  });

  it("refuses other kinds of files before sending them", async () => {
    render(<WritingPaper paper={paper()} onFinished={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await pick(new File(["x"], "notes.docx"));
    expect(api.uploadAnswerFile).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("notes.docx: Please choose a photo");
  });
});
