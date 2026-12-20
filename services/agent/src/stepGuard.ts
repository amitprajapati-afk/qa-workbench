import { stepPolicy, type Decision } from "./approvals.js";
import type { Run, Step, WorkbenchEvent } from "./types.js";

export interface GuardGate {
  request(runId: string, index: number): Promise<Decision>;
}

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
  run: Pick<Run, "id" | "envKind" | "readOnly" | "status">;
  step: Step;
  gate: GuardGate;
  emit: (e: WorkbenchEvent) => void;
}): Promise<GuardResult> {
  const { run, step, gate, emit } = o;
  const emitStep = () => emit({ type: "step", runId: run.id, step: { ...step } });
  const setRun = (status: Run["status"]) => {
    run.status = status;
    emit({ type: "run.status", runId: run.id, status });
  };
  const fail = (note: string): GuardResult => {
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
    if (decision === "rejected") return fail("rejected by a reviewer");
  }

  step.status = "running";
  step.startedAt = Date.now();
  emitStep();
  return { proceed: true, message: "ok" };
}

/** PreToolUse decision: browser tools are blocked while any step awaits human approval. */
export function hookDecision(toolName: string, steps: readonly Step[]): { deny: boolean; reason?: string } {
  if (!toolName.startsWith("mcp__playwright__")) return { deny: false };
  if (!steps.some((s) => s.status === "awaiting_approval")) return { deny: false };
  return {
    deny: true,
    reason:
      "The current step is awaiting human approval. Do not use browser tools; wait for human approval — report_step will return once a reviewer decides.",
  };
}
