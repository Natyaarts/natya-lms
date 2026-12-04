import { describe, it, expect, vi, afterEach } from "vitest";
import { useState } from "react";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MaterialList, MaterialManager, materialInputId } from "./ModuleMaterials";
import type { Material } from "@/lib/materials";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const PDF: Material = { id: 1, module: 9, title: "Adavu notes", file_name: "Adavu notes.pdf", file_size: 2.5 * 1024 * 1024, kind: "pdf", created_at: null };
const PIC: Material = { id: 2, module: 9, title: "Pose chart", file_name: "pose.png", file_size: 300 * 1024, kind: "image", created_at: null };

class FakeXhr {
  static all: FakeXhr[] = [];
  status = 0;
  responseText = "";
  upload = { onprogress: null as null | ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  withCredentials = false;
  body: FormData | null = null;
  constructor() {
    FakeXhr.all.push(this);
  }
  open() {}
  setRequestHeader() {}
  send(body: FormData) {
    this.body = body;
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

function Manager({ start }: { start: Material[] }) {
  const [list, setList] = useState(start);
  return <MaterialManager moduleId={9} materials={list} onUpdate={(change) => setList((l) => change(l))} />;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  FakeXhr.all = [];
});

describe("MaterialList (students)", () => {
  it("lists files with kind and size, and opens one in a new tab", async () => {
    const tab = { closed: false, opener: {} as unknown, location: { href: "" }, close: vi.fn() };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    const fetchMock = vi.fn(async () => json({ url: "https://s3.example/notes.pdf?sig=1", expires_in: 900 }));
    vi.stubGlobal("fetch", fetchMock);

    render(<MaterialList materials={[PDF, PIC]} />);
    const row = screen.getByTestId("material-1");
    expect(within(row).getByText("Adavu notes")).toBeInTheDocument();
    expect(within(row).getByText("PDF · 2.5 MB")).toBeInTheDocument();
    expect(within(screen.getByTestId("material-2")).getByText("Picture · 300 KB")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Open Adavu notes" }));
    await waitFor(() => expect(tab.location.href).toBe("https://s3.example/notes.pdf?sig=1"));
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toMatch(/\/api\/courses\/materials\/1\/open\/$/);
  });

  it("explains when the file can't be opened", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    vi.stubGlobal("fetch", vi.fn(async () => json({ detail: "Your access to this course is paused, please contact the academy." }, 403)));
    render(<MaterialList materials={[PDF]} />);
    fireEvent.click(screen.getByRole("button", { name: "Download Adavu notes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Your access to this course is paused");
  });

  it("shows nothing when there are no files", () => {
    const { container } = render(<MaterialList materials={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("MaterialManager (Course Manager)", () => {
  it("uploads chosen files, refusing unsupported ones", async () => {
    vi.stubGlobal("XMLHttpRequest", FakeXhr);
    render(<Manager start={[]} />);
    const input = document.getElementById(materialInputId(9)) as HTMLInputElement;
    expect(input).toHaveAttribute("accept", expect.stringContaining(".pdf"));
    expect(input.multiple).toBe(true);

    const pdf = new File(["%PDF"], "Week 1.pdf", { type: "application/pdf" });
    const exe = new File(["MZ"], "setup.exe");
    fireEvent.change(input, { target: { files: [exe, pdf] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(`"setup.exe" can't be added`);
    await waitFor(() => expect(FakeXhr.all).toHaveLength(1));
    expect(screen.getByText("Week 1.pdf")).toBeInTheDocument();
    act(() => FakeXhr.all[0].upload.onprogress!({ lengthComputable: true, loaded: 40, total: 100 }));
    expect(await screen.findByText("Uploading 40%")).toBeInTheDocument();
    await act(async () =>
      FakeXhr.all[0].answer(201, { id: 7, module: 9, title: "Week 1", file_name: "Week 1.pdf", file_size: 4, kind: "pdf", created_at: null }),
    );

    const row = await screen.findByTestId("material-7");
    expect(within(row).getByText("Week 1")).toBeInTheDocument();
    expect(screen.queryByText(/Uploading/)).not.toBeInTheDocument();
    expect(FakeXhr.all[0].body!.get("module")).toBe("9");
  });

  it("renames and deletes a file", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return json({ ...PDF, title: JSON.parse(String(init.body)).title });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return json({});
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<Manager start={[PDF, PIC]} />);

    fireEvent.click(screen.getByRole("button", { name: "Rename Adavu notes" }));
    const box = screen.getByRole("textbox", { name: "File name" });
    fireEvent.change(box, { target: { value: "Adavu notes (week 1)" } });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));
    expect(await within(screen.getByTestId("material-1")).findByText("Adavu notes (week 1)")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete Pose chart" }));
    await waitFor(() => expect(screen.queryByTestId("material-2")).not.toBeInTheDocument());
    expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('Delete "Pose chart"'));
    const del = fetchMock.mock.calls.find(([, init]) => init?.method === "DELETE")!;
    expect(String(del[0])).toMatch(/\/api\/courses\/materials\/2\/$/);
  });

  it("keeps the file when delete is cancelled or refused", async () => {
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    vi.stubGlobal("fetch", vi.fn(async () => json({ detail: "Only admins and this course's teachers can change its study materials." }, 403)));
    render(<Manager start={[PDF]} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete Adavu notes" }));
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete Adavu notes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Only admins");
    expect(screen.getByTestId("material-1")).toBeInTheDocument();
  });
});
