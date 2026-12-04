import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import TimeInput12h, { to12h, to24h, formatTime12h } from "./TimeInput12h";

describe("12-hour time conversion", () => {
  it("handles midnight, noon, morning and evening", () => {
    expect(to12h("00:15")).toEqual({ hour: "12", minute: "15", period: "AM" });
    expect(to12h("09:30")).toEqual({ hour: "9", minute: "30", period: "AM" });
    expect(to12h("12:00")).toEqual({ hour: "12", minute: "00", period: "PM" });
    expect(to12h("21:36")).toEqual({ hour: "9", minute: "36", period: "PM" });
    expect(to24h({ hour: "12", minute: "15", period: "AM" })).toBe("00:15");
    expect(to24h({ hour: "12", minute: "00", period: "PM" })).toBe("12:00");
    expect(to24h({ hour: "9", minute: "36", period: "PM" })).toBe("21:36");
    expect(to24h({ hour: "9", minute: "36", period: "" })).toBe("");
    expect(formatTime12h("21:05")).toBe("9:05 PM");
  });
});

function Harness({ initial = "", spy }: { initial?: string; spy?: (v: string) => void }) {
  const [v, setV] = useState(initial);
  return (
    <>
      <TimeInput12h value={v} onChange={(x) => { setV(x); spy?.(x); }} />
      <output data-testid="value">{v}</output>
    </>
  );
}

describe("TimeInput12h", () => {
  it("shows an existing time as hour, minute and the chosen AM/PM", () => {
    render(<Harness initial="21:36" />);
    expect(screen.getByLabelText("Hour")).toHaveValue("9");
    expect(screen.getByLabelText("Minute")).toHaveValue("36");
    expect(screen.getByRole("radio", { name: "PM" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "AM" })).not.toBeChecked();
  });

  it("switching AM/PM changes only the half of the day", () => {
    render(<Harness initial="21:36" />);
    fireEvent.click(screen.getByRole("radio", { name: "AM" }));
    expect(screen.getByTestId("value")).toHaveTextContent("09:36");
  });

  it("gives no time until both hour and AM/PM are picked", () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    fireEvent.change(screen.getByLabelText("Hour"), { target: { value: "7" } });
    fireEvent.change(screen.getByLabelText("Minute"), { target: { value: "30" } });
    expect(screen.getByTestId("value")).toHaveTextContent("");
    expect(screen.getByLabelText("Hour")).toHaveValue("7");

    fireEvent.click(screen.getByRole("radio", { name: "PM" }));
    expect(screen.getByTestId("value")).toHaveTextContent("19:30");
    expect(spy).toHaveBeenLastCalledWith("19:30");
  });
});
