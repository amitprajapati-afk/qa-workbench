import type { Run, Step } from "./types.js";

/**
 * A run passes only if the model reported a plan AND every step finished passed or skipped.
 * Stopping early (steps still pending/running), reporting no steps, a failed step or an SDK
 * error all make the run `failed`.
 */
export function finalStatus(
  steps: readonly Pick<Step, "status">[],
  isError: boolean,
): { status: Extract<Run["status"], "passed" | "failed">; error?: string } {
  if (steps.some((s) => s.status === "failed")) return { status: "failed", error: "a step failed" };
  if (isError) return { status: "failed", error: "the agent ended with an error" };
  if (steps.length === 0) return { status: "failed", error: "no steps were reported" };
  if (!steps.every((s) => s.status === "passed" || s.status === "skipped")) {
    return { status: "failed", error: "run ended with steps not completed" };
  }
  return { status: "passed" };
}
