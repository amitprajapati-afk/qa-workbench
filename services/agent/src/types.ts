export type StepStatus = "pending" | "running" | "passed" | "failed" | "skipped";

export interface Step {
  index: number;
  text: string;
  status: StepStatus;
  note?: string;
  locator?: string;
  screenshot?: string; // base64 jpeg, captured at step end
  startedAt?: number;
  endedAt?: number;
}

export interface RunRequest {
  prompt: string;
  client: string;
  env: string;
}

export interface Run {
  id: string;
  client: string;
  env: string;
  prompt: string;
  status: "planning" | "running" | "passed" | "failed" | "error";
  steps: Step[];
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
  | { type: "log"; runId: string; level: "info" | "warn" | "error"; message: string };
