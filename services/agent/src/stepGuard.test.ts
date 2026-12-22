import { describe, it, expect } from "vitest";
import type { Decision } from "./approvals.js";
import { canSetPlan, guardReportStep, guardRunningStep, hookDecision, newGuardState, type GuardGate } from "./stepGuard.js";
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
    const r = await guardRunningStep({ run, step, gate: gateReturning("approved"), emit, state: newGuardState() });
    expect(r.proceed).toBe(true);
    expect(step.status).toBe("running");
    expect(step.startedAt).toBeTypeOf("number");
    expect(run.status).toBe("running");
  });
  it("approve → awaiting_approval while pending, then approved → running", async () => {
    const { step, run, events, emit } = setup({}, { mutating: true });
    let release!: (d: Decision) => void;
    const gate: GuardGate = { request: () => new Promise<Decision>((r) => (release = r)) };
    const p = guardRunningStep({ run, step, gate, emit, state: newGuardState() });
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
    const r = await guardRunningStep({ run, step, gate: gateReturning("rejected"), emit, state: newGuardState() });
    expect(r.proceed).toBe(false);
    expect(step.status).toBe("failed");
    expect(step.note).toBe("rejected by a reviewer");
    expect(run.status).toBe("running");
  });
  it("refuse → failed with read-only note, gate never asked", async () => {
    const { step, run, emit } = setup({ readOnly: true, envKind: "test" }, { mutating: true });
    const gate: GuardGate = { request: async () => { throw new Error("must not be called"); } };
    const r = await guardRunningStep({ run, step, gate, emit, state: newGuardState() });
    expect(r.proceed).toBe(false);
    expect(step.status).toBe("failed");
    expect(step.note).toBe("refused: read-only environment");
  });
  it("abort while pending (cancelRun → rejected) leaves a terminal-reachable state", async () => {
    const { step, run, emit } = setup({}, { mutating: true });
    let cancel!: () => void;
    const gate: GuardGate = { request: () => new Promise<Decision>((r) => (cancel = () => r("rejected"))) };
    const p = guardRunningStep({ run, step, gate, emit, state: newGuardState() });
    expect(run.status).toBe("awaiting_approval");
    cancel();
    const r = await p;
    expect(r.proceed).toBe(false);
    expect(step.status).toBe("failed");
    expect(run.status).not.toBe("awaiting_approval");
  });
});

describe("hookDecision", () => {
  const mk = (status: Step["status"], mutating = false, index = 1) => ({ index, text: "x", status, mutating }) as Step;
  const prod = { envKind: "production", readOnly: false } as const;
  const test = { envKind: "test", readOnly: false } as const;
  const ctx = (env: { envKind: "test" | "production"; readOnly: boolean }, o: { halted?: boolean; cleared?: number[] } = {}) => ({
    ...env,
    halted: o.halted ?? false,
    cleared: new Set(o.cleared ?? []),
  });
  const click = "mcp__playwright__browser_click";
  it("denies playwright tools while a step awaits approval", () => {
    const d = hookDecision(click, [mk("awaiting_approval", true)], ctx(test));
    expect(d.deny).toBe(true);
    expect(d.reason).toMatch(/wait for human approval/i);
  });
  it("allows non-playwright tools even while awaiting", () =>
    expect(hookDecision("mcp__workbench__report_step", [mk("awaiting_approval", true)], ctx(prod)).deny).toBe(false));
  it("test env: allows with no running step", () => expect(hookDecision(click, [mk("pending")], ctx(test)).deny).toBe(false));
  it("production: no running step → deny", () => expect(hookDecision(click, [mk("pending")], ctx(prod)).deny).toBe(true));
  it("production: running non-mutating → allow", () => expect(hookDecision(click, [mk("running")], ctx(prod)).deny).toBe(false));
  it("production: running mutating not cleared → deny", () =>
    expect(hookDecision(click, [mk("running", true)], ctx(prod)).deny).toBe(true));
  it("production: running mutating cleared → allow", () =>
    expect(hookDecision(click, [mk("running", true)], ctx(prod, { cleared: [1] })).deny).toBe(false));
  it("production: two running steps → deny", () =>
    expect(hookDecision(click, [mk("running", false, 1), mk("running", false, 2)], ctx(prod)).deny).toBe(true));
  it("readOnly test env also requires a running step", () =>
    expect(hookDecision(click, [mk("pending")], ctx({ envKind: "test", readOnly: true })).deny).toBe(true));
  it("halted denies everything playwright, even on test env", () =>
    expect(hookDecision(click, [mk("running")], ctx(test, { halted: true })).deny).toBe(true));
});

describe("halting latch and report guard", () => {
  it("rejection halts the run", async () => {
    const { step, run, emit } = setup({}, { mutating: true });
    const state = newGuardState();
    await guardRunningStep({ run, step, gate: gateReturning("rejected"), emit, state });
    expect(state.halted).toBe(true);
    expect(hookDecision("mcp__playwright__x", [step], { ...run, ...state }).deny).toBe(true);
  });
  it("refusal halts the run", async () => {
    const { step, run, emit } = setup({ readOnly: true }, { mutating: true });
    const state = newGuardState();
    await guardRunningStep({ run, step, gate: gateReturning("approved"), emit, state });
    expect(state.halted).toBe(true);
  });
  it("running on an already failed step is an error and never asks the gate", async () => {
    const { step, run, emit } = setup({}, { mutating: true, status: "failed" });
    const gate: GuardGate = { request: async () => { throw new Error("no"); } };
    const r = await guardReportStep({ run, step, status: "running", gate, emit, state: newGuardState() });
    expect(r.proceed).toBe(false);
  });
  it("halted run: any report_step is an error", async () => {
    const { step, run, emit } = setup();
    const state = newGuardState();
    state.halted = true;
    const r = await guardReportStep({ run, step, status: "passed", gate: gateReturning("approved"), emit, state });
    expect(r.proceed).toBe(false);
  });
  it("passed on an uncleared flagged step is refused, step failed, run halted", async () => {
    const { step, run, emit } = setup({}, { mutating: true });
    const state = newGuardState();
    const r = await guardReportStep({ run, step, status: "passed", gate: gateReturning("approved"), emit, state });
    expect(r.proceed).toBe(false);
    expect(step.status).toBe("failed");
    expect(step.note).toBe("mutating step was not approved");
    expect(state.halted).toBe(true);
  });
  it("skipped on an uncleared flagged step is refused too", async () => {
    const { step, run, emit } = setup({}, { mutating: true });
    const r = await guardReportStep({ run, step, status: "skipped", gate: gateReturning("approved"), emit, state: newGuardState() });
    expect(r.proceed).toBe(false);
  });
  it("passed works on a non-flagged step and on a cleared flagged step", async () => {
    const a = setup({}, { mutating: false });
    const ra = await guardReportStep({ run: a.run, step: a.step, status: "passed", gate: gateReturning("approved"), emit: a.emit, state: newGuardState() });
    expect(ra.proceed).toBe(true);
    expect(a.step.status).toBe("passed");
    const b = setup({}, { mutating: true });
    const state = newGuardState();
    await guardReportStep({ run: b.run, step: b.step, status: "running", gate: gateReturning("approved"), emit: b.emit, state });
    const rb = await guardReportStep({ run: b.run, step: b.step, status: "passed", note: "done", gate: gateReturning("approved"), emit: b.emit, state });
    expect(rb.proceed).toBe(true);
    expect(b.step.status).toBe("passed");
  });
  it("failed on an uncleared flagged step is allowed (it is a failure anyway)", async () => {
    const { step, run, emit } = setup({}, { mutating: true });
    const r = await guardReportStep({ run, step, status: "failed", gate: gateReturning("approved"), emit, state: newGuardState() });
    expect(r.proceed).toBe(true);
    expect(step.status).toBe("failed");
  });
  it("canSetPlan: only once per run", () => {
    expect(canSetPlan([])).toBe(true);
    expect(canSetPlan([{ index: 1, text: "x", status: "pending" }])).toBe(false);
  });
  it("canSetPlan: a halted run cannot set a plan, even with no steps", () => {
    expect(canSetPlan([], { ...newGuardState(), halted: true })).toBe(false);
    expect(canSetPlan([], newGuardState())).toBe(true);
  });
});

describe("browserActionAllowed", () => {
  const ctx = { envKind: "production" as const, readOnly: false, halted: false, cleared: new Set<number>() };
  it("matches hookDecision's rules without a tool-name check", async () => {
    const { browserActionAllowed } = await import("./stepGuard.js");
    expect(browserActionAllowed([], ctx).deny).toBe(true);
    expect(browserActionAllowed([{ index: 1, text: "a", status: "running" }], ctx).deny).toBe(false);
    expect(browserActionAllowed([], { ...ctx, envKind: "test" }).deny).toBe(false);
    expect(browserActionAllowed([], { ...ctx, envKind: "test", halted: true }).deny).toBe(true);
  });
});

describe("rejection identity", () => {
  it("puts the approver's identity in the step note", async () => {
    const { run, step, emit } = setup({}, { mutating: true });
    const gate: GuardGate = { request: async () => "rejected", decidedBy: () => "a@example.com" };
    const r = await guardRunningStep({ run, step, gate, emit, state: newGuardState() });
    expect(r.proceed).toBe(false);
    expect(step.note).toBe("rejected by a@example.com");
  });
});

describe("rejection without a decider", () => {
  const run = async (reason?: "timeout" | "cancelled") => {
    const { run, step, emit } = setup({}, { mutating: true });
    const gate: GuardGate = { request: async () => "rejected", endReason: () => reason };
    await guardRunningStep({ run, step, gate, emit, state: newGuardState() });
    return step.note;
  };
  it("timeout → approval timed out", async () => expect(await run("timeout")).toBe("approval timed out"));
  it("cancel → approval cancelled", async () => expect(await run("cancelled")).toBe("approval cancelled"));
  it("unknown → rejected by a reviewer", async () => expect(await run()).toBe("rejected by a reviewer"));
});

describe("approval identity (approve path)", () => {
  it("reads decidedBy on approve and records it in the step note", async () => {
    const { run, step, emit } = setup({}, { mutating: true });
    let reads = 0;
    const gate: GuardGate = { request: async () => "approved", decidedBy: () => (reads++, "b@example.com") };
    const r = await guardRunningStep({ run, step, gate, emit, state: newGuardState() });
    expect(r.proceed).toBe(true);
    expect(reads).toBe(1);
    expect(step.note).toBe("approved by b@example.com");
  });
  it("falls back to 'a reviewer' when the identity is unknown", async () => {
    const { run, step, emit } = setup({}, { mutating: true });
    await guardRunningStep({ run, step, gate: gateReturning("approved"), emit, state: newGuardState() });
    expect(step.note).toBe("approved by a reviewer");
  });
  it("keeps the approver when the model later reports the step passed with its own note", async () => {
    const { run, step, emit } = setup({}, { mutating: true });
    const state = newGuardState();
    const gate: GuardGate = { request: async () => "approved", decidedBy: () => "b@example.com" };
    await guardRunningStep({ run, step, gate, emit, state });
    await guardReportStep({ run, step, status: "passed", note: "order placed", gate, emit, state });
    expect(step.note).toBe("order placed (approved by b@example.com)");
  });
});

describe("one running step at a time", () => {
  it("a second step cannot move to running while another is running", async () => {
    const a = setup({ envKind: "test" } as Partial<Run>, { status: "running" });
    const second: Step = { index: 2, text: "next", status: "pending" };
    a.run.steps = [a.step, second];
    const state = newGuardState();
    const r = await guardReportStep({ run: a.run, step: second, status: "running", gate: gateReturning("approved"), emit: a.emit, state });
    expect(r.proceed).toBe(false);
    expect(r.message).toMatch(/step 1.*running/);
    expect(second.status).toBe("pending");
    expect(state.halted).toBe(false);
    expect(a.events).toEqual([]);
  });
  it("a step awaiting approval also blocks starting another step", async () => {
    const a = setup({ envKind: "test" } as Partial<Run>, { status: "awaiting_approval" });
    const second: Step = { index: 2, text: "next", status: "pending" };
    a.run.steps = [a.step, second];
    const r = await guardReportStep({ run: a.run, step: second, status: "running", gate: gateReturning("approved"), emit: a.emit, state: newGuardState() });
    expect(r.proceed).toBe(false);
    expect(second.status).toBe("pending");
  });
  it("re-reporting the same step as running is still allowed; after it passes the next may start", async () => {
    const a = setup({ envKind: "test" } as Partial<Run>, { status: "running" });
    const second: Step = { index: 2, text: "next", status: "pending" };
    a.run.steps = [a.step, second];
    const state = newGuardState();
    const gate = gateReturning("approved");
    expect((await guardReportStep({ run: a.run, step: a.step, status: "running", gate, emit: a.emit, state })).proceed).toBe(true);
    await guardReportStep({ run: a.run, step: a.step, status: "passed", gate, emit: a.emit, state });
    expect((await guardReportStep({ run: a.run, step: second, status: "running", gate, emit: a.emit, state })).proceed).toBe(true);
  });
});

describe("model-reported failure halts the run", () => {
  it("failed latches halted; later reports and browser tools are refused", async () => {
    const a = setup({ envKind: "test" } as Partial<Run>, { status: "running" });
    const state = newGuardState();
    const r = await guardReportStep({ run: a.run, step: a.step, status: "failed", note: "boom", gate: gateReturning("approved"), emit: a.emit, state });
    expect(r.proceed).toBe(true);
    expect(state.halted).toBe(true);
    const next: Step = { index: 2, text: "next", status: "pending" };
    const r2 = await guardReportStep({ run: a.run, step: next, status: "running", gate: gateReturning("approved"), emit: a.emit, state });
    expect(r2.proceed).toBe(false);
    expect(next.status).toBe("pending");
    expect(hookDecision("mcp__playwright__browser_click", [a.step], { ...a.run, ...state }).deny).toBe(true);
  });
  it("passed/skipped do not halt", async () => {
    const a = setup({ envKind: "test" } as Partial<Run>, { status: "running" });
    const state = newGuardState();
    await guardReportStep({ run: a.run, step: a.step, status: "passed", gate: gateReturning("approved"), emit: a.emit, state });
    expect(state.halted).toBe(false);
  });
});
