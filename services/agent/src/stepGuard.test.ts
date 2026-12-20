import { describe, it, expect } from "vitest";
import type { Decision } from "./approvals.js";
import { guardRunningStep, hookDecision, type GuardGate } from "./stepGuard.js";
import type { Run, Step, WorkbenchEvent } from "./types.js";

function setup(over: Partial<Run> = {}, stepOver: Partial<Step> = {}) {
  const step: Step = { index: 1, text: "Pay", status: "pending", ...stepOver };
  const run = { id: "r1", envKind: "production", readOnly: false, status: "running", steps: [step], ...over } as Run;
  const events: WorkbenchEvent[] = [];
  return { step, run, events, emit: (e: WorkbenchEvent) => events.push(e) };
}
const gateReturning = (d: Decision): GuardGate => ({ request: async () => d });

describe("guardRunningStep", () => {
  it("no policy → running, proceeds", async () => {
    const { step, run, emit } = setup({}, { mutating: false });
    const r = await guardRunningStep({ run, step, gate: gateReturning("approved"), emit });
    expect(r.proceed).toBe(true);
    expect(step.status).toBe("running");
    expect(step.startedAt).toBeTypeOf("number");
    expect(run.status).toBe("running");
  });
  it("approve → awaiting_approval while pending, then approved → running", async () => {
    const { step, run, events, emit } = setup({}, { mutating: true });
    let release!: (d: Decision) => void;
    const gate: GuardGate = { request: () => new Promise<Decision>((r) => (release = r)) };
    const p = guardRunningStep({ run, step, gate, emit });
    expect(step.status).toBe("awaiting_approval");
    expect(run.status).toBe("awaiting_approval");
    expect(events.some((e) => e.type === "approval.requested" && e.index === 1)).toBe(true);
    release("approved");
    const r = await p;
    expect(r.proceed).toBe(true);
    expect(step.status).toBe("running");
    expect(run.status).toBe("running");
    expect(events.at(-1)).toMatchObject({ type: "step" });
  });
  it("approve → rejected → step failed, run not left awaiting_approval", async () => {
    const { step, run, emit } = setup({}, { mutating: true });
    const r = await guardRunningStep({ run, step, gate: gateReturning("rejected"), emit });
    expect(r.proceed).toBe(false);
    expect(step.status).toBe("failed");
    expect(step.note).toBe("rejected by a reviewer");
    expect(run.status).toBe("running");
  });
  it("refuse → failed with read-only note, gate never asked", async () => {
    const { step, run, emit } = setup({ readOnly: true, envKind: "test" }, { mutating: true });
    const gate: GuardGate = { request: async () => { throw new Error("must not be called"); } };
    const r = await guardRunningStep({ run, step, gate, emit });
    expect(r.proceed).toBe(false);
    expect(step.status).toBe("failed");
    expect(step.note).toBe("refused: read-only environment");
  });
  it("abort while pending (cancelRun → rejected) leaves a terminal-reachable state", async () => {
    const { step, run, emit } = setup({}, { mutating: true });
    let cancel!: () => void;
    const gate: GuardGate = { request: () => new Promise<Decision>((r) => (cancel = () => r("rejected"))) };
    const p = guardRunningStep({ run, step, gate, emit });
    expect(run.status).toBe("awaiting_approval");
    cancel();
    const r = await p;
    expect(r.proceed).toBe(false);
    expect(step.status).toBe("failed");
    expect(run.status).not.toBe("awaiting_approval");
  });
});

describe("hookDecision", () => {
  const waiting = [{ index: 1, text: "x", status: "awaiting_approval" } as Step];
  const idle = [{ index: 1, text: "x", status: "running" } as Step];
  it("denies playwright tools while a step awaits approval", () => {
    const d = hookDecision("mcp__playwright__browser_click", waiting);
    expect(d.deny).toBe(true);
    expect(d.reason).toMatch(/wait for human approval/i);
  });
  it("allows playwright tools otherwise", () => expect(hookDecision("mcp__playwright__browser_click", idle).deny).toBe(false));
  it("allows non-playwright tools even while awaiting", () => {
    expect(hookDecision("mcp__workbench__report_step", waiting).deny).toBe(false);
  });
});
