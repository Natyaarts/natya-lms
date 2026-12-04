"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, saveAnswer, type AnswerDraft, type PaperClock } from "@/lib/examsApi";

export type SaveState = "saved" | "saving" | "offline";

const RETRY_MS = 3000;
const TYPING_MS = 1000;

const storeKey = (attemptId: number) => `natya_exam_unsaved_${attemptId}`;

/** Answers this browser could not send yet (no internet, page closed). */
export function readUnsaved(attemptId: number): Map<number, AnswerDraft> {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(storeKey(attemptId)) || "[]");
    if (!Array.isArray(rows)) return new Map();
    return new Map(
      rows.filter(
        (row): row is [number, AnswerDraft] =>
          Array.isArray(row) && Number.isInteger(row[0]) && typeof row[1] === "object" && row[1] !== null,
      ),
    );
  } catch {
    return new Map();
  }
}

function writeUnsaved(attemptId: number, waiting: Map<number, AnswerDraft>) {
  try {
    if (waiting.size) localStorage.setItem(storeKey(attemptId), JSON.stringify([...waiting]));
    else localStorage.removeItem(storeKey(attemptId));
  } catch {
    // Private browsing: answers are still kept on the page and sent.
  }
}

/** Wrong for now, worth trying again: no internet, server busy, sign-in being renewed. */
const isTemporary = (status: number) => status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;

/**
 * Sends answers to the server while a student writes, one after another, and keeps trying when
 * the internet is gone. What is not sent yet is also kept in the browser, so closing or
 * reloading the page loses nothing.
 */
export function useAnswerSaver({
  attemptId,
  onClock,
  onClosed,
  onRefused,
}: {
  attemptId: number;
  /** Each saved answer brings the time left with it. */
  onClock: (clock: PaperClock) => void;
  /** The paper was already submitted (time over, or on another device). */
  onClosed: () => void;
  /** The server will not take this answer. */
  onRefused: (questionId: number, message: string) => void;
}) {
  const waiting = useRef(new Map<number, AnswerDraft>());
  const running = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const handlers = useRef({ onClock, onClosed, onRefused });
  const [state, setState] = useState<SaveState>("saved");

  useEffect(() => {
    handlers.current = { onClock, onClosed, onRefused };
  });

  /** Sends everything that is waiting. True when nothing is left to send. */
  const flush = useCallback((): Promise<boolean> => {
    clearTimeout(timer.current);
    const sendAll = async (): Promise<boolean> => {
      for (;;) {
        const next = waiting.current.entries().next().value;
        if (!next) {
          setState("saved");
          return true;
        }
        const [questionId, draft] = next;
        const done = () => {
          // A newer answer to the same question stays waiting.
          if (waiting.current.get(questionId) === draft) waiting.current.delete(questionId);
          writeUnsaved(attemptId, waiting.current);
        };
        setState("saving");
        try {
          const clock = await saveAnswer(attemptId, questionId, draft);
          done();
          handlers.current.onClock(clock);
        } catch (e) {
          const status = e instanceof ApiError ? e.status : 0;
          if (e instanceof ApiError && e.code === "handed_in") {
            waiting.current.clear();
            writeUnsaved(attemptId, waiting.current);
            setState("saved");
            handlers.current.onClosed();
            return true;
          }
          if (isTemporary(status)) {
            setState("offline");
            clearTimeout(timer.current);
            timer.current = setTimeout(() => void start(), RETRY_MS);
            return false;
          }
          done();
          handlers.current.onRefused(questionId, e instanceof Error ? e.message : "");
        }
      }
    };
    const start = (): Promise<boolean> => {
      running.current ??= sendAll().finally(() => {
        running.current = null;
      });
      return running.current;
    };
    return start();
  }, [attemptId]);

  const queue = useCallback(
    (questionId: number, draft: AnswerDraft, typing = false) => {
      waiting.current.set(questionId, draft);
      writeUnsaved(attemptId, waiting.current);
      setState((s) => (s === "offline" ? s : "saving"));
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), typing ? TYPING_MS : 0);
    },
    [attemptId, flush],
  );

  /** The paper is submitted: nothing kept in the browser is needed any more. */
  const forget = useCallback(() => {
    clearTimeout(timer.current);
    waiting.current.clear();
    writeUnsaved(attemptId, waiting.current);
  }, [attemptId]);

  useEffect(() => {
    const unsent = waiting.current;
    const sendNow = () => {
      if (unsent.size) void flush();
    };
    const onHide = () => {
      if (document.hidden) sendNow();
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      if (!unsent.size) return;
      sendNow();
      e.preventDefault();
    };
    window.addEventListener("online", sendNow);
    window.addEventListener("beforeunload", onLeave);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("online", sendNow);
      window.removeEventListener("beforeunload", onLeave);
      document.removeEventListener("visibilitychange", onHide);
      sendNow();
    };
  }, [flush]);

  return { state, queue, flush, forget };
}
