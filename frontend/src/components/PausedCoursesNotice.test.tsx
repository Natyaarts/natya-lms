import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import PausedCoursesNotice, { PAUSED_MESSAGE, fetchPausedCourses } from "./PausedCoursesNotice";
import CheckoutButton from "./CheckoutButton";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const PAUSED = [{ course_id: 7, course_title: "G 185 CMS", message: PAUSED_MESSAGE, code: "course_access_paused" }];

const mockApi = (paused: unknown, pausedStatus = 200, myCourses: unknown[] = []) =>
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const path = new URL(String(input)).pathname;
    if (path === "/api/courses/paused/") return json(paused, pausedStatus);
    if (path === "/api/courses/my_courses/") return json(myCourses);
    return json({}, 404);
  }));

describe("PausedCoursesNotice", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows each paused course with the message", async () => {
    mockApi(PAUSED);
    render(<PausedCoursesNotice />);
    const card = await screen.findByTestId("paused-course-7");
    expect(card).toHaveTextContent("G 185 CMS");
    expect(card).toHaveTextContent("Your access to this course is paused, please contact the academy.");
  });

  it("shows nothing when there are no paused courses, or the server can't say", async () => {
    mockApi([]);
    const { container, unmount } = render(<PausedCoursesNotice />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    unmount();
    mockApi({ detail: "Not found." }, 404);
    expect(await fetchPausedCourses()).toEqual([]);
  });

  it("can be limited to one course", async () => {
    mockApi([...PAUSED, { course_id: 9, course_title: "Other", message: PAUSED_MESSAGE }]);
    render(<PausedCoursesNotice courseId={9} />);
    expect(await screen.findByTestId("paused-course-9")).toBeInTheDocument();
    expect(screen.queryByTestId("paused-course-7")).not.toBeInTheDocument();
  });
});

describe("CheckoutButton with a paused course", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the paused message instead of Enroll or Go to Course Dashboard", async () => {
    mockApi(PAUSED);
    render(<CheckoutButton courseId={7} price="0" />);
    expect(await screen.findByRole("status")).toHaveTextContent(PAUSED_MESSAGE);
    expect(screen.queryByRole("button", { name: /Enroll Now/ })).not.toBeInTheDocument();
    expect(screen.queryByText("Go to Course Dashboard")).not.toBeInTheDocument();
  });

  it("is unchanged for courses that are not paused", async () => {
    mockApi(PAUSED, 200, [{ id: 9 }]);
    render(<CheckoutButton courseId={9} price="0" />);
    expect(await screen.findByText("Go to Course Dashboard")).toBeInTheDocument();
  });
});
