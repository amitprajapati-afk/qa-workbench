import { describe, it, expect } from "vitest";
import { isTerminal } from "./types.js";

describe("isTerminal", () => {
  it("is true only for passed, failed, error", () => {
    for (const s of ["passed", "failed", "error"] as const) expect(isTerminal(s)).toBe(true);
    for (const s of ["queued", "planning", "running", "awaiting_approval"] as const)
      expect(isTerminal(s)).toBe(false);
  });
});
