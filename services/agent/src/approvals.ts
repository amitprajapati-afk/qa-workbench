import type { EnvKind } from "./projects.js";

export type Decision = "approved" | "rejected";
export type Policy = "none" | "approve" | "refuse";

/** read-only envs refuse mutating steps; production envs need human approval for them. */
export function stepPolicy(env: { kind: EnvKind; readOnly: boolean }, step: { mutating?: boolean }): Policy {
  if (!step.mutating) return "none";
  if (env.readOnly) return "refuse";
  return env.kind === "production" ? "approve" : "none";
}

interface Pending {
  runId: string;
  settle: (d: Decision) => void;
}

/** Holds steps waiting for a human decision. Timeout and cancel both resolve as "rejected". */
export class ApprovalGate {
  private pending = new Map<string, Pending>();

  constructor(private timeoutMs = 900_000) {}

  private key = (runId: string, index: number) => `${runId}:${index}`;

  request(runId: string, index: number): Promise<Decision> {
    const key = this.key(runId, index);
    this.pending.get(key)?.settle("rejected"); // a re-request supersedes the old one
    return new Promise<Decision>((resolve) => {
      const timer = setTimeout(() => settle("rejected"), this.timeoutMs);
      timer.unref?.();
      const settle = (d: Decision) => {
        clearTimeout(timer);
        if (this.pending.get(key)?.settle === settle) this.pending.delete(key);
        resolve(d);
      };
      this.pending.set(key, { runId, settle });
    });
  }

  hasPending(runId: string, index: number): boolean {
    return this.pending.has(this.key(runId, index));
  }

  resolve(runId: string, index: number, d: Decision): boolean {
    const p = this.pending.get(this.key(runId, index));
    if (!p) return false;
    p.settle(d);
    return true;
  }

  cancelRun(runId: string): void {
    for (const p of [...this.pending.values()]) if (p.runId === runId) p.settle("rejected");
  }
}
