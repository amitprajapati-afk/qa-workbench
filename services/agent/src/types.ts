import type { EnvKind } from "./projects.js";

export type RunStatus =
  | "queued"
  | "planning"
  | "running"
  | "awaiting_approval"
  | "passed"
  | "failed"
  | "error";
export type StepStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "passed"
  | "failed"
  | "skipped";

export const isTerminal = (s: RunStatus) => ["passed", "failed", "error"].includes(s);

export interface Step {
  index: number;
  text: string;
  status: StepStatus;
  note?: string;
  locator?: string;
  screenshot?: string; // base64 jpeg, captured at step end
  startedAt?: number;
  endedAt?: number;
  mutating?: boolean;
}

export interface RunRequest {
  prompt: string;
  project?: string;
  url?: string;
  env?: string;
}

export interface Run {
  id: string;
  project: string;
  env: string;
  envKind: EnvKind;
  readOnly: boolean;
  url: string;
  user: string;
  prompt: string;
  status: RunStatus;
  steps: Step[];
  costUsd?: number;
  /** true when costUsd is an estimate from token usage (run ended without an SDK result). */
  costEstimated?: boolean;
  createdAt: number;
  endedAt?: number;
  error?: string;
}

/** Everything the UI can receive over the WebSocket. */
export type WorkbenchEvent =
  | { type: "run.created"; run: Run }
  | { type: "run.status"; runId: string; status: Run["status"]; error?: string }
  | { type: "plan"; runId: string; steps: Step[] }
  | { type: "step"; runId: string; step: Step }
  | { type: "frame"; runId: string; data: string } // base64 jpeg screencast frame
  | { type: "agent.text"; runId: string; text: string }
  | { type: "agent.tool"; runId: string; name: string; input: unknown }
  | { type: "run.queued"; runId: string; position: number }
  | { type: "run.cost"; runId: string; costUsd: number }
  | { type: "approval.requested"; runId: string; index: number }
  | { type: "log"; runId: string; level: "info" | "warn" | "error"; message: string };
