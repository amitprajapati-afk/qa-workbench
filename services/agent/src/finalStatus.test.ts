import { describe, it, expect } from "vitest";
import { finalStatus } from "./finalStatus.js";

const st = (...s: string[]) => s.map((status) => ({ status })) as { status: any }[];

describe("finalStatus", () => {
  it("all passed -> passed", () => expect(finalStatus(st("passed", "passed"), false)).toEqual({ status: "passed" }));
  it("passed + skipped -> passed", () => expect(finalStatus(st("passed", "skipped"), false).status).toBe("passed"));
  it("no steps -> failed", () => expect(finalStatus([], false)).toEqual({ status: "failed", error: "no steps were reported" }));
  it("model stopped early (pending/running steps left) -> failed", () => {
    expect(finalStatus(st("passed", "pending"), false)).toEqual({ status: "failed", error: "run ended with steps not completed" });
    expect(finalStatus(st("passed", "running"), false).status).toBe("failed");
    expect(finalStatus(st("passed", "awaiting_approval"), false).status).toBe("failed");
  });
  it("any failed step -> failed", () => expect(finalStatus(st("passed", "failed"), false).status).toBe("failed"));
  it("SDK error -> failed even when every step passed", () => expect(finalStatus(st("passed"), true).status).toBe("failed"));
});
