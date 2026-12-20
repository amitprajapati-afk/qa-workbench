import type { Run, RunStatus } from "./useWorkbench";

export interface RunBodyInput {
  mode: "project" | "adhoc";
  prompt: string;
  project: string;
  env: string;
  url: string;
}

/** Body for POST /runs: either {prompt, project, env} or, for an ad-hoc URL, {prompt, url}. */
export function buildRunBody(i: RunBodyInput): Record<string, string> {
  const prompt = i.prompt.trim();
  return i.mode === "adhoc" ? { prompt, url: i.url.trim() } : { prompt, project: i.project, env: i.env };
}

export interface Banner {
  tone: "production" | "readonly";
  text: string;
}

export function banners(run: Pick<Run, "envKind" | "readOnly"> | null): Banner[] {
  if (!run) return [];
  const out: Banner[] = [];
  if (run.envKind === "production") {
    out.push({ tone: "production", text: "PRODUCTION — mutating steps need your approval" });
  }
  if (run.readOnly) out.push({ tone: "readonly", text: "READ-ONLY" });
  return out;
}

export function costLabel(costUsd: number | undefined, estimated: boolean | undefined): string {
  if (!costUsd || costUsd <= 0) return "";
  const amount = costUsd < 0.01 ? `$${costUsd.toFixed(3)}` : `$${costUsd.toFixed(2)}`;
  return estimated ? `~${amount} (estimated)` : amount;
}

export function queueLabel(status: RunStatus, position: number | null): string {
  if (status !== "queued") return "";
  return position ? `queued (#${position})` : "queued";
}

/** The server's `error` message when there is one (cap 429, validation 400), else "<status> <text>". */
export async function errorFromResponse(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === "string" && body.error) return body.error;
  } catch {
    /* not JSON */
  }
  return `${res.status} ${res.statusText}`.trim();
}
