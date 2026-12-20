import type { EnvKind } from "./projects.js";

export type Decision = "approved" | "rejected";
export type Policy = "none" | "approve" | "refuse";

/** read-only envs refuse mutating steps; production envs need human approval for them. */
export function stepPolicy(env: { kind: EnvKind; readOnly: boolean }, step: { mutating?: boolean }): Policy {
  if (!step.mutating) return "none";
  if (env.readOnly) return "refuse";
  return env.kind === "production" ? "approve" : "none";
}

/**
 * How long a reviewer has to decide. Strictly below the run timeout (otherwise a late approver
 * loses the whole run): min(15 min, runTimeoutMs - 60 s), floored at 30 s, but never more than
 * runTimeoutMs - 1 ms (min 1 ms) so tiny run timeouts still expire the gate first.
 */
export function approvalTimeoutFor(runTimeoutMs: number): number {
  const ceiling = Math.max(1, runTimeoutMs - 1);
  return Math.min(ceiling, Math.max(30_000, Math.min(900_000, runTimeoutMs - 60_000)));
}

/** Why a request ended without a human decision. */
export type EndReason = "timeout" | "cancelled";

interface Pending {
  runId: string;
  settle: (d: Decision, reason?: EndReason) => void;
}

/** Holds steps waiting for a human decision. Timeout and cancel both resolve as "rejected". */
export class ApprovalGate {
  private pending = new Map<string, Pending>();
  private deciders = new Map<string, string>();
  private reasons = new Map<string, EndReason>();

  constructor(private timeoutMs = 900_000) {}

  private key = (runId: string, index: number) => `${runId}:${index}`;

  request(runId: string, index: number): Promise<Decision> {
    const key = this.key(runId, index);
    this.deciders.delete(key);
    this.reasons.delete(key);
    this.pending.get(key)?.settle("rejected", "cancelled"); // a re-request supersedes the old one
    return new Promise<Decision>((resolve) => {
      const timer = setTimeout(() => settle("rejected", "timeout"), this.timeoutMs);
      timer.unref?.();
      const settle = (d: Decision, reason?: EndReason) => {
        clearTimeout(timer);
        if (reason) this.reasons.set(key, reason);
        if (this.pending.get(key)?.settle === settle) this.pending.delete(key);
        resolve(d);
      };
      this.pending.set(key, { runId, settle });
    });
  }

  hasPending(runId: string, index: number): boolean {
    return this.pending.has(this.key(runId, index));
  }

  /** Who made the decision (read once, right after `request` settles). Undefined for timeout/cancel. */
  decidedBy(runId: string, index: number): string | undefined {
    const key = this.key(runId, index);
    const by = this.deciders.get(key);
    this.deciders.delete(key);
    return by;
  }

  /** Why the request ended without a human decision (read once, like `decidedBy`). */
  endReason(runId: string, index: number): EndReason | undefined {
    const key = this.key(runId, index);
    const r = this.reasons.get(key);
    this.reasons.delete(key);
    return r;
  }

  resolve(runId: string, index: number, d: Decision, by?: string): boolean {
    const key = this.key(runId, index);
    const p = this.pending.get(key);
    if (!p) return false;
    if (by) this.deciders.set(key, by);
    p.settle(d);
    return true;
  }

  cancelRun(runId: string): void {
    for (const p of [...this.pending.values()]) if (p.runId === runId) p.settle("rejected", "cancelled");
  }
}
