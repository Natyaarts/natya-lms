import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, addQuestions, errorText, getAttempt, listExams, listMyExams, saveAnswer, uploadAnswerFile } from "./examsApi";

const reply = (status: number, body: unknown = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const calls = () => fetchMock.mock.calls.map(([url, init]) => `${init?.method} ${url.replace(/^https?:\/\/[^/]+/, "")}`);

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("requests", () => {
  it("sends the person's sign-in and the safety token", async () => {
    document.cookie = "csrftoken=abc";
    fetchMock.mockResolvedValue(reply(200, []));
    await listMyExams();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/api\/exams\/$/);
    expect(init?.credentials).toBe("include");
    expect((init?.headers as Record<string, string>)["X-CSRFToken"]).toBe("abc");
  });

  it("builds the list address from the filters", async () => {
    fetchMock.mockImplementation(async () => reply(200, { results: [] }));
    await listExams({});
    await listExams({ phase: "open", search: "unit test", page: 2 });
    expect(calls()).toEqual(["GET /api/exams/manage/", "GET /api/exams/manage/?phase=open&search=unit+test&page=2"]);
  });

  it("sends files as a form, without a JSON header", async () => {
    fetchMock.mockResolvedValue(reply(201, { files: [] }));
    await uploadAnswerFile(3, 7, new File(["x"], "page.png"));
    const init = fetchMock.mock.calls[0][1];
    expect(init?.body).toBeInstanceOf(FormData);
    expect((init?.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
  });
});

describe("an expired sign-in", () => {
  it("is renewed once and the request sent again", async () => {
    fetchMock
      .mockResolvedValueOnce(reply(401))
      .mockResolvedValueOnce(reply(200))
      .mockResolvedValueOnce(reply(200, { status: "IN_PROGRESS" }));
    await saveAnswer(3, 7, { selected: [1] });
    expect(calls()).toEqual([
      "PUT /api/exams/attempts/3/answers/7/",
      "POST /api/auth/token/refresh/",
      "PUT /api/exams/attempts/3/answers/7/",
    ]);
  });

  it("is renewed only once for several requests at the same time", async () => {
    let renewed = false;
    fetchMock.mockImplementation(async (url) => {
      if (url.includes("token/refresh")) {
        renewed = true;
        return reply(200);
      }
      return renewed ? reply(200, []) : reply(401);
    });
    await Promise.all([listMyExams(), listMyExams(), getAttempt(1)]);
    expect(calls().filter((c) => c.includes("token/refresh"))).toHaveLength(1);
  });

  it("still tries again when another tab renewed it first", async () => {
    fetchMock.mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(401)).mockResolvedValueOnce(reply(200, []));
    await expect(listMyExams()).resolves.toEqual([]);
  });

  it("asks to sign in again when it cannot be renewed", async () => {
    fetchMock.mockImplementation(async () => reply(401, { detail: "Token is invalid" }));
    await expect(listMyExams()).rejects.toMatchObject({ status: 401, message: "Please sign in again." });
  });
});

describe("problems", () => {
  it("no internet", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(listMyExams()).rejects.toMatchObject({ status: 0, message: expect.stringContaining("internet") });
  });

  it("keeps the server's code", async () => {
    fetchMock.mockResolvedValue(reply(400, { detail: "Time is over.", code: "handed_in" }));
    const error = await saveAnswer(1, 2, { text: "x" }).catch((e) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: "handed_in", message: "Time is over." });
  });

  it("has a plain message when the server sends something unreadable", async () => {
    fetchMock.mockResolvedValue(new Response("<h1>Bad gateway</h1>", { status: 502 }));
    await expect(addQuestions(1, [])).rejects.toMatchObject({ status: 502, message: "Something went wrong. Please try again." });
  });

  it("finds the message in any shape of error", () => {
    expect(errorText({ detail: "No." })).toBe("No.");
    expect(errorText({ title: ["Please enter a name for the exam."] })).toBe("Please enter a name for the exam.");
    expect(errorText({ pass_percentage: ["Ensure this value is less than or equal to 100."] })).toBe(
      "Pass mark: Ensure this value is less than or equal to 100.",
    );
    expect(errorText({ rows: [{}, { marks: ["A valid number is required."] }] })).toBe("Marks: A valid number is required.");
    expect(errorText([{}, "Two"])).toBe("Two");
    expect(errorText(null)).toBe("");
  });
});
