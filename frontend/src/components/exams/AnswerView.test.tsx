import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ExamQuestion, GivenAnswer } from "@/lib/examsApi";
import AnswerView, { AnswerKey, BlankText, hasAnswer, sameWords } from "./AnswerView";

afterEach(cleanup);

const q = (extra: Partial<ExamQuestion>): ExamQuestion => ({
  id: 1, type: "BLANK", text: "By ___ in ___.", marks: 2, image_url: null, options: [], ...extra,
});
const a = (extra: Partial<GivenAnswer>): GivenAnswer => ({ selected: [], text: "", response: [], files: [], ...extra });

describe("answers the computer marks", () => {
  it("blanks: right and wrong, with the right answer for a wrong one", () => {
    const blanks = q({ options: [{ id: 1, answers: ["Bharata", "Bharata Muni"] }, { id: 2, answers: ["Sanskrit"] }] });
    render(<AnswerView question={blanks} answer={a({ response: [" bharata muni. ", "Hindi"] })} />);
    expect(screen.getAllByLabelText("Right")).toHaveLength(1);
    expect(screen.getAllByLabelText("Wrong")).toHaveLength(1);
    expect(screen.getByText("Right answer: Sanskrit")).toBeInTheDocument();
  });

  it("blanks without the right answers: only what was typed", () => {
    render(<AnswerView question={q({ options: [{ id: 1 }, { id: 2 }] })} answer={a({ response: ["Bharata", ""] })} />);
    expect(screen.queryByLabelText("Right")).toBeNull();
    expect(screen.getByText("empty")).toBeInTheDocument();
  });

  it("pairs", () => {
    const pairs = q({
      type: "MATCH",
      options: [
        { id: 1, text: "Kathakali", match: "Kerala", match_id: 17 },
        { id: 2, text: "Odissi", match: "Odisha", match_id: 41 },
      ],
      choices: [{ id: 17, text: "Kerala" }, { id: 41, text: "Odisha" }],
    });
    render(<AnswerView question={pairs} answer={a({ response: [17, 17] })} />);
    expect(screen.getAllByLabelText("Right")).toHaveLength(1);
    expect(screen.getByText("Right answer: Odisha")).toBeInTheDocument();
  });

  it("order: with the right answers known, a wrong order shows the right one", () => {
    const order = q({
      type: "ORDER",
      explanation: "",
      options: [{ id: 52, text: "Alarippu" }, { id: 17, text: "Jatiswaram" }],
    });
    render(<AnswerView question={order} answer={a({ selected: [17, 52] })} />);
    expect(screen.getByText("Right order:")).toBeInTheDocument();
  });

  it("number, within the allowed difference", () => {
    const number = q({ type: "NUMBER", options: [{ id: 1, value: "3.5", tolerance: "0.1" }] });
    render(<AnswerView question={number} answer={a({ text: "3.58" })} />);
    expect(screen.getByLabelText("Right")).toBeInTheDocument();
  });

  it("nothing given", () => {
    render(<AnswerView question={q({ options: [{ id: 1 }, { id: 2 }] })} answer={a({ response: [" ", ""] })} />);
    expect(screen.getByText("Not answered.")).toBeInTheDocument();
    expect(hasAnswer(a({ response: [null, null] }))).toBe(false);
    expect(hasAnswer(a({ response: [null, 41] }))).toBe(true);
  });
});

describe("recordings", () => {
  const recording = (name: string) => a({ files: [{ id: 1, name, size: 10, url: `http://x/${name}` }] });

  it("a sound recorded on the website (.webm) plays as sound", () => {
    const { container } = render(<AnswerView question={q({ type: "AUDIO", text: "Sing", options: [] })} answer={recording("recording-1.webm")} />);
    expect(container.querySelector("audio")).not.toBeNull();
    expect(container.querySelector("video")).toBeNull();
  });

  it("a video recorded on the website plays as a video", () => {
    const { container } = render(<AnswerView question={q({ type: "VIDEO", text: "Dance", options: [] })} answer={recording("video-1.webm")} />);
    expect(container.querySelector("video")).not.toBeNull();
  });
});

describe("the teacher's view of a question", () => {
  it("shows each blank's answers, and numbers the blanks in the question", () => {
    render(
      <>
        <BlankText text="By ___ in ___." />
        <AnswerKey question={q({ options: [{ id: 1, answers: ["Bharata", "Bharata Muni"] }, { id: 2, answers: ["Sanskrit"] }] })} />
      </>,
    );
    expect(screen.getByText("Bharata / Bharata Muni")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("compares typed words like the server", () => {
    expect(sameWords("  Bharata   MUNI. ")).toBe(sameWords("bharata muni"));
  });
});
