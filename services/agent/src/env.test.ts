import { describe, it, expect } from "vitest";
import { envNumber } from "./env.js";

describe("envNumber", () => {
  it("returns fallback when unset", () => expect(envNumber("X", 3, {}, {})).toBe(3));
  it("parses a valid number", () => expect(envNumber("X", 3, {}, { X: "7.5" })).toBe(7.5));
  it("falls back on empty / whitespace string", () => {
    expect(envNumber("X", 3, {}, { X: "" })).toBe(3);
    expect(envNumber("X", 3, {}, { X: "  " })).toBe(3);
  });
  it("falls back on NaN / non-finite", () => {
    expect(envNumber("X", 3, {}, { X: "abc" })).toBe(3);
    expect(envNumber("X", 3, {}, { X: "Infinity" })).toBe(3);
  });
  it("falls back below min, allows min itself", () => {
    expect(envNumber("X", 3, { min: 1 }, { X: "0" })).toBe(3);
    expect(envNumber("X", 20, { min: 0 }, { X: "0" })).toBe(0);
    expect(envNumber("X", 20, { min: 0 }, { X: "-1" })).toBe(20);
  });
});
