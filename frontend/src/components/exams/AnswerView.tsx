import { ArrowRight, Check, X } from "lucide-react";
import { isChoice, parseNumber, splitAtBlanks } from "@/lib/exams";
import type { ExamQuestion, GivenAnswer } from "@/lib/examsApi";
import AnswerFiles from "./AnswerFiles";
import OptionList from "./OptionList";
import { PlainText } from "./ui";

/** Typed words as the server compares them: capitals, extra spaces and a full stop at the end don't count. */
export const sameWords = (text: string) =>
  text.normalize("NFC").split(/\s+/).filter(Boolean).join(" ").replace(/^[ .]+|[ .]+$/g, "").toLowerCase();

const response = (answer: GivenAnswer) => answer.response ?? [];

/** Anything given at all: a choice, words, a number, a file. */
export function hasAnswer(answer: GivenAnswer) {
  return (
    answer.selected.length > 0 ||
    answer.text.trim() !== "" ||
    answer.files.length > 0 ||
    response(answer).some((r) => r !== null && String(r).trim() !== "")
  );
}

/** A Fill-in-the-blanks question with its blanks numbered: "By (1) ____ in (2) ____." */
export function BlankText({ text, className = "" }: { text: string; className?: string }) {
  const parts = splitAtBlanks(text);
  return (
    <p className={`whitespace-pre-wrap break-words ${className}`}>
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {i < parts.length - 1 && (
            <span className="inline-block mx-1 px-2 rounded-md border border-dashed border-[#facc15]/50 text-[#facc15] text-xs font-bold align-middle">
              {i + 1}
            </span>
          )}
        </span>
      ))}
    </p>
  );
}

/** The words of a question, with its blanks numbered when it has some. */
export function QuestionText({ question, className = "" }: { question: Pick<ExamQuestion, "type" | "text">; className?: string }) {
  return question.type === "BLANK" ? <BlankText text={question.text} className={className} /> : <PlainText text={question.text} className={className} />;
}

function Mark({ right }: { right: boolean }) {
  return right ? (
    <Check className="w-4 h-4 shrink-0 mt-0.5 text-green-400" aria-label="Right" />
  ) : (
    <X className="w-4 h-4 shrink-0 mt-0.5 text-red-400" aria-label="Wrong" />
  );
}

const rowCls = "flex items-start gap-2.5 text-sm border rounded-lg px-3 py-2";
const rowStyle = (right: boolean | null) =>
  right === null ? "border-white/5 text-zinc-300" : right ? "border-green-500/30 bg-green-500/10 text-green-400" : "border-red-500/30 bg-red-500/10 text-red-400";

/** The right answer of a question, as its teacher set it. */
export function AnswerKey({ question }: { question: ExamQuestion }) {
  const { type, options } = question;
  if (isChoice(type)) return <OptionList options={options} />;
  if (type === "BLANK") {
    return (
      <ul className="space-y-1 text-sm text-zinc-300">
        {options.map((o, i) => (
          <li key={o.id}>
            <span className="font-semibold text-zinc-400">Blank {i + 1}: </span>
            {(o.answers ?? []).join(" / ")}
          </li>
        ))}
      </ul>
    );
  }
  if (type === "MATCH") {
    return (
      <ul className="space-y-1 text-sm text-zinc-300">
        {options.map((o) => (
          <li key={o.id} className="break-words">
            {o.text}
            <PairArrow />
            <span className="text-green-400">{o.match}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (type === "ORDER") {
    return (
      <ol className="list-decimal list-inside space-y-1 text-sm text-zinc-300">
        {options.map((o) => (
          <li key={o.id} className="break-words">{o.text}</li>
        ))}
      </ol>
    );
  }
  if (type === "NUMBER" && options[0]) return <p className="text-sm text-zinc-300">Right number: <NumberKey option={options[0]} /></p>;
  return null;
}

/** Between an item and its answer. */
function PairArrow() {
  return (
    <>
      <ArrowRight className="inline w-3.5 h-3.5 mx-1.5 text-zinc-500 align-[-2px]" aria-hidden="true" />
      <span className="sr-only">goes with </span>
    </>
  );
}

function NumberKey({ option }: { option: ExamQuestion["options"][number] }) {
  const allowed = Number(option.tolerance ?? "0");
  return (
    <span className="font-semibold text-green-400">
      {option.value}
      {allowed > 0 && <span className="font-normal text-zinc-400"> (give or take {option.tolerance})</span>}
    </span>
  );
}

/**
 * A student's answer to one question. Right and wrong are marked when the right answers are
 * known (teachers, and students once their result shows them).
 */
export default function AnswerView({ question, answer }: { question: ExamQuestion; answer: GivenAnswer }) {
  const { type, options } = question;
  if (isChoice(type)) return <OptionList options={options} selected={answer.selected} />;
  if (!hasAnswer(answer)) return <p className="text-sm text-zinc-500">Not answered.</p>;

  if (type === "BLANK") {
    const typed = response(answer);
    return (
      <ul className="space-y-1.5">
        {options.map((o, i) => {
          const given = typeof typed[i] === "string" ? (typed[i] as string) : "";
          const key = o.answers;
          const right = key ? given.trim() !== "" && key.some((a) => sameWords(a) === sameWords(given)) : null;
          return (
            <li key={o.id} className={`${rowCls} ${rowStyle(right)}`}>
              <span className="font-semibold shrink-0">Blank {i + 1}:</span>
              <span className="flex-1 min-w-0 break-words">
                {given.trim() ? given : <span className="text-zinc-500">empty</span>}
                {right === false && <span className="block text-xs text-zinc-300 mt-0.5">Right answer: {key?.join(" / ")}</span>}
              </span>
              {right !== null && <Mark right={right} />}
            </li>
          );
        })}
      </ul>
    );
  }

  if (type === "MATCH") {
    const chosen = response(answer);
    const words = new Map((question.choices ?? []).map((c) => [c.id, c.text]));
    return (
      <ul className="space-y-1.5">
        {options.map((o, i) => {
          const id = typeof chosen[i] === "number" ? (chosen[i] as number) : null;
          const right = o.match_id === undefined ? null : id === o.match_id;
          return (
            <li key={o.id} className={`${rowCls} ${rowStyle(right)}`}>
              <span className="flex-1 min-w-0 break-words">
                <span className="text-zinc-200">{o.text}</span>
                <PairArrow />
                {id === null ? <span className="text-zinc-500">not chosen</span> : words.get(id)}
                {right === false && <span className="block text-xs text-zinc-300 mt-0.5">Right answer: {o.match}</span>}
              </span>
              {right !== null && <Mark right={right} />}
            </li>
          );
        })}
      </ul>
    );
  }

  if (type === "ORDER") {
    const words = new Map(options.map((o) => [o.id, o.text]));
    // The explanation comes only with the right answers, and then the items come in the right order.
    const known = question.explanation !== undefined;
    const right = known ? answer.selected.join(",") === options.map((o) => o.id).join(",") : null;
    return (
      <div className="space-y-2">
        <ol className={`space-y-1 border rounded-lg px-3 py-2 ${rowStyle(right)}`}>
          {answer.selected.map((id, i) => (
            <li key={id} className="text-sm flex gap-2">
              <span className="font-semibold shrink-0">{i + 1}.</span>
              <span className="break-words">{words.get(id)}</span>
            </li>
          ))}
        </ol>
        {right === false && (
          <div className="text-xs text-zinc-300">
            <p className="font-semibold mb-1">Right order:</p>
            <ol className="list-decimal list-inside space-y-0.5">
              {options.map((o) => (
                <li key={o.id}>{o.text}</li>
              ))}
            </ol>
          </div>
        )}
      </div>
    );
  }

  if (type === "NUMBER") {
    const key = options[0];
    const given = parseNumber(answer.text);
    const right = key?.value === undefined ? null : given !== null && Math.abs(given - Number(key.value)) <= Number(key.tolerance ?? "0") + 1e-9;
    return (
      <div className={`${rowCls} ${rowStyle(right)}`}>
        <span className="flex-1 min-w-0 break-words">
          {answer.text}
          {right === false && key && (
            <span className="block text-xs text-zinc-300 mt-0.5">
              Right number: <NumberKey option={key} />
            </span>
          )}
        </span>
        {right !== null && <Mark right={right} />}
      </div>
    );
  }

  return (
    <div className="bg-black/30 border border-white/5 rounded-xl p-4 space-y-3">
      {answer.text.trim() && <PlainText text={answer.text} className="text-sm text-zinc-200 leading-relaxed" />}
      <AnswerFiles files={answer.files} sound={question.type === "AUDIO"} />
    </div>
  );
}
