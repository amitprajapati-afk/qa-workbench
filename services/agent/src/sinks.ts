import { redactDeep, sanitizeRunForPersist } from "./redact.js";
import type { Run, WorkbenchEvent } from "./types.js";

/** Event as it may leave the process. Frames are JPEG data and skip the deep copy (hot path). */
export function safeEvent(e: WorkbenchEvent, secrets: string[]): WorkbenchEvent {
  if (e.type === "frame" || secrets.length === 0) return e;
  return redactDeep(e, secrets);
}

/**
 * Persists a run. The redacted snapshot (secrets read + deep copy) is taken synchronously, BEFORE
 * the first await, so later mutation of the live run or of the secrets table cannot leak into the file.
 */
export function persistRun(
  run: Run,
  secretsFor: (id: string) => string[],
  write: (id: string, json: string) => Promise<void>,
): Promise<void> {
  const json = JSON.stringify(sanitizeRunForPersist(run, secretsFor(run.id)), null, 2);
  return write(run.id, json);
}

/** Redacted copies of every run, newest first (for GET /runs). */
export function listRunsRedacted(runs: Iterable<Run>, secretsFor: (id: string) => string[]): Run[] {
  return [...runs].sort((a, b) => b.createdAt - a.createdAt).map((r) => redactDeep(r, secretsFor(r.id)));
}
