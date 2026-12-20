import { describe, it, expect, vi, afterEach } from "vitest";
import { ApprovalGate, stepPolicy } from "./approvals.js";

afterEach(() => vi.useRealTimers());

describe("stepPolicy", () => {
  it("test env + mutating → none", () =>
    expect(stepPolicy({ kind: "test", readOnly: false }, { mutating: true })).toBe("none"));
  it("production + mutating → approve", () =>
    expect(stepPolicy({ kind: "production", readOnly: false }, { mutating: true })).toBe("approve"));
  it("production + not mutating → none", () => {
    expect(stepPolicy({ kind: "production", readOnly: false }, { mutating: false })).toBe("none");
    expect(stepPolicy({ kind: "production", readOnly: false }, {})).toBe("none");
  });
  it("readOnly + mutating → refuse (any kind)", () => {
    expect(stepPolicy({ kind: "test", readOnly: true }, { mutating: true })).toBe("refuse");
    expect(stepPolicy({ kind: "production", readOnly: true }, { mutating: true })).toBe("refuse");
  });
  it("readOnly + not mutating → none", () =>
    expect(stepPolicy({ kind: "production", readOnly: true }, {})).toBe("none"));
});

describe("ApprovalGate", () => {
  it("request resolves with the decision passed to resolve", async () => {
    const g = new ApprovalGate();
    const p = g.request("r1", 2);
    expect(g.resolve("r1", 2, "approved")).toBe(true);
    await expect(p).resolves.toBe("approved");
  });
  it("resolve returns false for an unknown request (and after it was already resolved)", async () => {
    const g = new ApprovalGate();
    expect(g.resolve("nope", 1, "approved")).toBe(false);
    const p = g.request("r1", 1);
    g.resolve("r1", 1, "rejected");
    await p;
    expect(g.resolve("r1", 1, "approved")).toBe(false);
  });
  it('request resolves "rejected" after timeout', async () => {
    vi.useFakeTimers();
    const g = new ApprovalGate(1000);
    const p = g.request("r1", 1);
    await vi.advanceTimersByTimeAsync(1001);
    await expect(p).resolves.toBe("rejected");
    expect(g.resolve("r1", 1, "approved")).toBe(false);
  });
  it('cancelRun resolves pending requests of that run as "rejected" only', async () => {
    const g = new ApprovalGate();
    const a = g.request("r1", 1);
    const b = g.request("r1", 2);
    const c = g.request("r2", 1);
    g.cancelRun("r1");
    await expect(a).resolves.toBe("rejected");
    await expect(b).resolves.toBe("rejected");
    expect(g.resolve("r2", 1, "approved")).toBe(true);
    await expect(c).resolves.toBe("approved");
  });
  it("hasPending reflects state", () => {
    const g = new ApprovalGate();
    void g.request("r1", 1);
    expect(g.hasPending("r1", 1)).toBe(true);
    expect(g.hasPending("r1", 2)).toBe(false);
  });
});

describe("ApprovalGate decidedBy", () => {
  it("records who decided, readable once after the decision", async () => {
    const g = new ApprovalGate();
    const p = g.request("r9", 1);
    g.resolve("r9", 1, "rejected", "a@devxlabs.ai");
    await p;
    expect(g.decidedBy("r9", 1)).toBe("a@devxlabs.ai");
    expect(g.decidedBy("r9", 1)).toBeUndefined();
  });
});
