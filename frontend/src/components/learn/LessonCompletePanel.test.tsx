import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import LessonCompletePanel from "./LessonCompletePanel";
import LessonQuestionsEditor from "@/components/admin/LessonQuestionsEditor";
import { formatClock, parseClock, type AdminQuestion, type LessonState } from "@/lib/lessonQuestions";

const Q1 = { id: 1, text: "Which mudra?", choose_many: false, options: [{ id: 11, text: "Pataka" }, { id: 12, text: "Mushti" }], correct: false, selected: [], help: null };
const Q2 = { id: 2, text: "Which adavus?", choose_many: true, options: [{ id: 21, text: "Tatta" }, { id: 22, text: "Natta" }], correct: false, selected: [], help: null };
const base: LessonState = { lesson: 5, enabled: true, watched: true, completed: false, question_count: 2, questions_left: 2, questions: [Q1, Q2] };

let replies: unknown[];
let calls: { method: string; path: string; body: unknown }[];

beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ method: init?.method || "GET", path: new URL(url).pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify(replies.shift()), { status: 200 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const panel = (over: Partial<React.ComponentProps<typeof LessonCompletePanel>> = {}) => {
  const props = { lessonId: 5, completed: false, watched: false, courseCompleted: false, onCompleted: vi.fn(), onWatchAgain: vi.fn(), ...over };
  return { props, ...render(<LessonCompletePanel {...props} />) };
};
const button = (name: string) => screen.getByRole("button", { name });

describe("LessonCompletePanel", () => {
  it("cannot be completed before the video is watched", async () => {
    replies = [{ ...base, watched: false, questions: [] }];
    panel();
    expect(await screen.findByText("Watch the video to the end, then answer 2 questions to complete it.")).toBeInTheDocument();
    expect(button("Complete this video")).toBeDisabled();
  });

  it("a wrong answer shows the hint and the part to watch; the last correct answer completes", async () => {
    const help = { hint: "Look at the fingers", watch_from: 130, watch_to: 185 };
    replies = [
      base,
      { correct: false, state: { ...base, questions: [{ ...Q1, selected: [12], help }, Q2] } },
      { correct: true, state: { ...base, questions_left: 1, questions: [{ ...Q1, correct: true }, Q2] } },
      { correct: true, state: { ...base, completed: true, questions_left: 0, questions: [] } },
    ];
    const { props } = panel({ watched: true });
    fireEvent.click(await screen.findByRole("button", { name: "Complete this video" }));
    expect(screen.getByText("Question 1 of 2")).toBeInTheDocument();
    expect(button("Check answer")).toBeDisabled();

    fireEvent.click(screen.getByLabelText("Mushti"));
    fireEvent.click(button("Check answer"));
    expect(await screen.findByText("Look at the fingers")).toBeInTheDocument();
    fireEvent.click(button("Watch 2:10 – 3:05 again"));
    expect(props.onWatchAgain).toHaveBeenCalledWith(130);

    fireEvent.click(screen.getByLabelText("Pataka"));
    fireEvent.click(button("Check answer"));
    expect(await screen.findByText("Question 2 of 2")).toBeInTheDocument();
    expect(screen.queryByText("Look at the fingers")).toBeNull();
    expect(props.onCompleted).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("Tatta"));
    fireEvent.click(screen.getByLabelText("Natta"));
    fireEvent.click(button("Check answer"));
    expect(await screen.findByText("Video completed")).toBeInTheDocument();
    expect(props.onCompleted).toHaveBeenCalledTimes(1);
    expect(calls.at(-1)).toEqual({ method: "POST", path: "/api/courses/lessons/5/questions/2/answer/", body: { option_ids: [21, 22] } });
  });

  it("a video without questions completes with the button", async () => {
    replies = [{ ...base, question_count: 0, questions_left: 0, questions: [] }, { ...base, completed: true }];
    const { props } = panel({ watched: true });
    fireEvent.click(await screen.findByRole("button", { name: "Complete this video" }));
    await waitFor(() => expect(props.onCompleted).toHaveBeenCalled());
    expect(calls.at(-1)?.path).toBe("/api/courses/lessons/5/complete/");
  });
});

describe("LessonQuestionsEditor", () => {
  const saved: AdminQuestion = {
    id: 9, lesson: 5, text: "Which mudra?", hint: "Fingers", watch_from: 130, watch_to: null,
    options: [{ id: 1, text: "Pataka", is_correct: true }, { id: 2, text: "Mushti", is_correct: false }], students_correct: 3, wrong_tries: 1,
  };

  it("checks the form, then saves the question with its hint and time", async () => {
    replies = [saved];
    const onChange = vi.fn();
    render(<LessonQuestionsEditor lessonId={5} lessonTitle="V1" questions={[]} onChange={onChange} />);
    const type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
    fireEvent.click(button("Add question"));
    type("Question", "Which mudra?");
    type("Answer 1", "Pataka");
    type("Answer 2", "Mushti");
    fireEvent.click(button("Save question"));
    expect(screen.getByRole("alert")).toHaveTextContent("Tick the correct answer.");
    fireEvent.click(screen.getByLabelText("Answer 1 is correct"));
    type("Hint", "Fingers");
    type("Watch again from", "2:99");
    fireEvent.click(button("Save question"));
    expect(screen.getByRole("alert")).toHaveTextContent("minutes:seconds");
    expect(calls).toHaveLength(0);
    type("Watch again from", "2:10");
    fireEvent.click(button("Save question"));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([saved]));
    expect(calls[0].body).toEqual({
      lesson: 5, text: "Which mudra?", hint: "Fingers", watch_from: 130, watch_to: null,
      options: [{ text: "Pataka", is_correct: true }, { text: "Mushti", is_correct: false }],
    });
  });

  it("lists a question with the correct answer, the hint and how students do", () => {
    render(<LessonQuestionsEditor lessonId={5} lessonTitle="V1" questions={[saved]} onChange={vi.fn()} />);
    expect(screen.getByText("Pataka (correct)")).toBeInTheDocument();
    expect(screen.getByText("Hint: Fingers · Watch again: 2:10")).toBeInTheDocument();
    expect(screen.getByText("3 students answered correctly · 1 wrong try")).toBeInTheDocument();
  });
});

it("reads and writes times", () => {
  expect([parseClock("2:10"), parseClock("1:02:05"), parseClock(" "), parseClock("2:75"), parseClock("abc")]).toEqual([130, 3725, null, undefined, undefined]);
  expect([formatClock(130), formatClock(3725), formatClock(null), formatClock(5)]).toEqual(["2:10", "1:02:05", "", "0:05"]);
});
