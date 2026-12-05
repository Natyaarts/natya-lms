import { describe, it, expect } from "vitest";
import { COUNTRIES, COUNTRY_OPTIONS, DEFAULT_DIAL_CODE, joinPhone, splitPhone } from "./phone";

describe("country list", () => {
  it("defaults to India and includes Ireland", () => {
    expect(DEFAULT_DIAL_CODE).toBe("+91");
    expect(COUNTRY_OPTIONS[0]).toMatchObject({ iso: "IN", code: "+91" });
    expect(COUNTRIES).toContainEqual({ name: "Ireland", iso: "IE", code: "+353" });
  });

  it("includes Botswana, found by name or by typing 267", () => {
    expect(COUNTRIES).toContainEqual({ name: "Botswana", iso: "BW", code: "+267" });
    expect(joinPhone("+267", "71 234 567")).toBe("+26771234567");
    expect(joinPhone("+267", "26771234567")).toBe("+26771234567");
    expect(splitPhone("+26771234567")).toEqual({ code: "+267", national: "71234567" });
  });

  it("includes Malta (+356)", () => {
    expect(COUNTRIES).toContainEqual({ name: "Malta", iso: "MT", code: "+356" });
    expect(joinPhone("+356", "7744 4793")).toBe("+35677444793");
    expect(joinPhone("+356", "35677444793")).toBe("+35677444793");
    expect(splitPhone("+35677444793")).toEqual({ code: "+356", national: "77444793" });
  });

  it("has unique ISO codes", () => {
    const isos = COUNTRIES.map((c) => c.iso);
    expect(new Set(isos).size).toBe(isos.length);
  });
});

describe("joinPhone", () => {
  it.each([
    ["+91", "98765 43210", "+919876543210"],
    ["+91", "098765-43210", "+919876543210"],
    ["+91", "+91 98765 43210", "+919876543210"],
    ["+91", "919876543210", "+919876543210"],
    ["+353", "087 123 4567", "+353871234567"],
    ["+353", "87 123 4567", "+353871234567"],
    ["+353", "353 87 123 4567", "+353871234567"],
    ["+353", "00353871234567", "+353871234567"],
    ["+91", "+353 87 123 4567", "+353871234567"], // full number typed: its own country wins
  ])("%s + %s -> %s", (code, typed, expected) => {
    expect(joinPhone(code, typed)).toBe(expected);
  });

  // Regression: Indian numbers that start with 91 lost those digits (9167718589 -> +9167718589).
  it.each([
    ["9167718589", "+919167718589"],
    ["9178573128", "+919178573128"],
    ["9876543210", "+919876543210"],
    ["+91 9167718589", "+919167718589"],
    ["09167718589", "+919167718589"],
    ["91 9167718589", "+919167718589"],
    ["919167718589", "+919167718589"],
    ["0091 91677 18589", "+919167718589"],
    ["(+91) 91677-18589", "+919167718589"],
    [" 91677 18589 ", "+919167718589"],
    ["9191919191", "+919191919191"],
  ])("India: %s -> %s", (typed, expected) => {
    expect(joinPhone("+91", typed)).toBe(expected);
  });

  it("India: a wrong-length number is sent as typed (the server rejects it), never shortened", () => {
    expect(joinPhone("+91", "916771858")).toBe("+91916771858");
    expect(joinPhone("+91", "91677185891")).toBe("+9191677185891");
  });

  it("returns empty for empty input", () => {
    expect(joinPhone("+353", "")).toBe("");
    expect(joinPhone("+353", "   ")).toBe("");
    expect(joinPhone("+353", "0")).toBe("");
  });
});

describe("splitPhone", () => {
  it("splits stored E.164 numbers by country", () => {
    expect(splitPhone("+919876543210")).toEqual({ code: "+91", national: "9876543210" });
    expect(splitPhone("+353871234567")).toEqual({ code: "+353", national: "871234567" });
    expect(splitPhone("+91 98765 43210")).toEqual({ code: "+91", national: "9876543210" });
  });

  it("keeps legacy values without + as they are", () => {
    expect(splitPhone("9876543210")).toEqual({ code: "+91", national: "9876543210" });
    expect(splitPhone("")).toEqual({ code: "+91", national: "" });
    expect(splitPhone(null)).toEqual({ code: "+91", national: "" });
  });

  it("round-trips through joinPhone", () => {
    for (const stored of ["+919876543210", "+353871234567", "+447911123456"]) {
      const { code, national } = splitPhone(stored);
      expect(joinPhone(code, national)).toBe(stored);
    }
  });
});
