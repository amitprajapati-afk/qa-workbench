import { stepPolicy, type Decision } from "./approvals.js";
import type { EnvKind } from "./projects.js";
import type { Run, Step, WorkbenchEvent } from "./types.js";

export interface GuardGate {
  request(runId: string, index: number): Promise<Decision>;
  /** Identity of whoever made the decision, if known. */
  decidedBy?(runId: string, index: number): string | undefined;
  /** Why the request ended with no human decision (timeout / run cancelled). */
  endReason?(runId: string, index: number): "timeout" | "cancelled" | undefined;
}

/** Per-run guard state (not persisted). `halted` latches after any refusal/rejection. */
export interface GuardState {
  halted: boolean;
  /** Step indexes that went through the guard to `running`. */
  cleared: Set<number>;
}
export const newGuardState = (): GuardState => ({ halted: false, cleared: new Set() });

/** A plan can be set exactly once per run, and never on a halted run. */
export const canSetPlan = (steps: readonly Step[], state?: Pick<GuardState, "halted">) =>
  steps.length === 0 && !state?.halted;

const APPROVED_PREFIX = "approved by ";

export interface GuardResult {
  proceed: boolean;
  message: string;
}

/**
 * Decides what happens when the model reports a step as "running": run it, pause for a human,
 * or refuse. Mutates `step`/`run` and emits events. A step that does not proceed is `failed`,
 * and the run is never left in `awaiting_approval`.
 */
export async function guardRunningStep(o: {
  run: Pick<Run, "id" | "envKind" | "readOnly" | "status"> & { steps?: readonly Step[] };
  step: Step;
  gate: GuardGate;
  emit: (e: WorkbenchEvent) => void;
  state: GuardState;
}): Promise<GuardResult> {
  const { run, step, gate, emit, state } = o;
  if (state.halted) return { proceed: false, message: "run halted: a step was refused or rejected" };
  if (step.status !== "pending" && step.status !== "running") {
    return { proceed: false, message: `step ${step.index} is already ${step.status}` };
  }
  // Steps run strictly one at a time: the browser guard keys off "exactly one running step".
  // A step awaiting approval also occupies the slot (fail closed).
  const other = run.steps?.find((s) => s.index !== step.index && (s.status === "running" || s.status === "awaiting_approval"));
  if (other) return { proceed: false, message: `step ${other.index} is still ${other.status}; report it passed or failed before starting step ${step.index}` };
  const emitStep = () => emit({ type: "step", runId: run.id, step: { ...step } });
  const setRun = (status: Run["status"]) => {
    run.status = status;
    emit({ type: "run.status", runId: run.id, status });
  };
  const fail = (note: string): GuardResult => {
    state.halted = true;
    step.status = "failed";
    step.note = note;
    step.endedAt = Date.now();
    emitStep();
    return { proceed: false, message: note };
  };

  const policy = stepPolicy({ kind: run.envKind, readOnly: run.readOnly }, step);
  if (policy === "refuse") return fail("refused: read-only environment");

  if (policy === "approve") {
    step.status = "awaiting_approval";
    emitStep();
    setRun("awaiting_approval");
    emit({ type: "approval.requested", runId: run.id, index: step.index });
    const decision = await gate.request(run.id, step.index);
    setRun("running"); // never leave the run stuck awaiting_approval
    // Read on BOTH outcomes: the gate forgets the decider as soon as it is read.
    const decider = gate.decidedBy?.(run.id, step.index);
    const reason = gate.endReason?.(run.id, step.index);
    const by = decider ?? "a reviewer";
    if (decision === "rejected") {
      if (!decider && reason === "timeout") return fail("approval timed out");
      if (!decider && reason === "cancelled") return fail("approval cancelled");
      return fail(`rejected by ${by}`);
    }
    step.note = `${APPROVED_PREFIX}${by}`;
  }

  state.cleared.add(step.index);
  step.status = "running";
  step.startedAt = Date.now();
  emitStep();
  return { proceed: true, message: "ok" };
}

/** Handles every report_step transition. Non-running statuses cannot bypass the approval guard. */
export async function guardReportStep(o: {
  run: Pick<Run, "id" | "envKind" | "readOnly" | "status"> & { steps?: readonly Step[] };
  step: Step;
  status: "running" | "passed" | "failed" | "skipped";
  note?: string;
  locator?: string;
  gate: GuardGate;
  emit: (e: WorkbenchEvent) => void;
  state: GuardState;
}): Promise<GuardResult> {
  const { run, step, status, state, emit } = o;
  if (state.halted) return { proceed: false, message: "run halted: a step was refused or rejected" };
  if (status === "running") return guardRunningStep(o);
  if (step.status === "failed") return { proceed: false, message: `step ${step.index} already failed` };
  const needsClearing = stepPolicy({ kind: run.envKind, readOnly: run.readOnly }, step) !== "none";
  if (status !== "failed" && needsClearing && !state.cleared.has(step.index)) {
    state.halted = true;
    step.status = "failed";
    step.note = "mutating step was not approved";
    step.endedAt = Date.now();
    emit({ type: "step", runId: run.id, step: { ...step } });
    return { proceed: false, message: step.note };
  }
  step.status = status;
  if (status === "failed") state.halted = true; // the model cannot continue past a failure it reported itself
  // Keep the approver's identity when the model adds its own note.
  if (o.note) step.note = step.note?.startsWith(APPROVED_PREFIX) ? `${o.note} (${step.note})` : o.note;
  if (o.locator) step.locator = o.locator;
  step.endedAt = Date.now();
  emit({ type: "step", runId: run.id, step: { ...step } });
  return { proceed: true, message: "ok" };
}

export interface HookContext {
  envKind: EnvKind;
  readOnly: boolean;
  halted: boolean;
  cleared: ReadonlySet<number>;
}

const deny = (reason: string) => ({ deny: true, reason });

/** PreToolUse decision for browser tools. */
export function hookDecision(
  toolName: string,
  steps: readonly Step[],
  ctx: HookContext,
): { deny: boolean; reason?: string } {
  if (!toolName.startsWith("mcp__playwright__")) return { deny: false };
  return browserActionAllowed(steps, ctx);
}

/** The shared rule for anything that drives the browser (Playwright MCP tools and fill_secret). */
export function browserActionAllowed(
  steps: readonly Step[],
  ctx: HookContext,
): { deny: boolean; reason?: string } {
  if (ctx.halted) return deny("The run was halted because a step was refused or rejected. Do not use browser tools; end the run.");
  if (steps.some((s) => s.status === "awaiting_approval")) {
    return deny(
      "The current step is awaiting human approval. Do not use browser tools; wait for human approval — report_step will return once a reviewer decides.",
    );
  }
  if (ctx.envKind === "production" || ctx.readOnly) {
    const running = steps.filter((s) => s.status === "running");
    if (running.length !== 1) {
      return deny("Browser tools are denied until exactly one step is reported as running. Call report_step with status \"running\" BEFORE touching the browser.");
    }
    const [cur] = running;
    if (cur.mutating && !ctx.cleared.has(cur.index)) {
      return deny("This mutating step has not been approved. Do not use browser tools.");
    }
  }
  return { deny: false };
}
