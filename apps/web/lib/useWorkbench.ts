"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorFromResponse } from "./runView";
import { adoptRun, hydrateOthers, initialState, isBusy, isStaleDecision404, reduceEvent, stopTarget, syncMine, type WorkbenchState } from "./runState";

export type StepStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "passed"
  | "failed"
  | "skipped";
export interface Step {
  index: number;
  text: string;
  status: StepStatus;
  note?: string;
  locator?: string;
  mutating?: boolean;
}
export type RunStatus =
  | "queued"
  | "planning"
  | "running"
  | "awaiting_approval"
  | "passed"
  | "failed"
  | "error";
export interface Run {
  id: string;
  project: string;
  env: string;
  envKind: "test" | "production";
  readOnly: boolean;
  url: string;
  user: string;
  prompt: string;
  status: RunStatus;
  steps: Step[];
  costUsd?: number;
  costEstimated?: boolean;
  createdAt: number;
  endedAt?: number;
  error?: string;
}
export interface LogLine {
  at: number;
  kind: "text" | "tool" | "log";
  body: string;
}

export type WorkbenchEvent =
  | { type: "run.created"; run: Run }
  | { type: "run.status"; runId: string; status: RunStatus; error?: string }
  | { type: "plan"; runId: string; steps: Step[] }
  | { type: "step"; runId: string; step: Step }
  | { type: "frame"; runId: string; data: string }
  | { type: "agent.text"; runId: string; text: string }
  | { type: "agent.tool"; runId: string; name: string; input: unknown }
  | { type: "run.queued"; runId: string; position: number }
  | { type: "run.cost"; runId: string; costUsd: number }
  | { type: "approval.requested"; runId: string; index: number }
  | { type: "log"; runId: string; level: string; message: string };

// With NEXT_PUBLIC_AUTH_ENABLED=true the browser only talks to the same-origin proxy and gets a
// single-use ticket for the WebSocket; otherwise it talks to the agent directly (local dev).
const AUTH = process.env.NEXT_PUBLIC_AUTH_ENABLED === "true";
const HTTP = AUTH ? "/api/agent" : (process.env.NEXT_PUBLIC_AGENT_HTTP ?? "http://localhost:4000");
const WS = process.env.NEXT_PUBLIC_AGENT_WS ?? "ws://localhost:4000/ws";

async function wsUrl(): Promise<string> {
  if (!AUTH) return WS;
  const res = await fetch(`${HTTP}/ws-ticket`);
  if (res.status === 401 && typeof window !== "undefined") window.location.href = "/api/auth/signin";
  if (!res.ok) throw new Error(`ws-ticket failed: ${res.status}`);
  const { ticket } = (await res.json()) as { ticket: string };
  return `${WS}?ticket=${encodeURIComponent(ticket)}`;
}

export interface ProjectFileError {
  file: string;
  message: string;
}

export interface ProjectInfo {
  name: string;
  envs: { name: string; kind: "test" | "production"; readOnly: boolean }[];
}

export function useWorkbench() {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectFileErrors, setProjectFileErrors] = useState<ProjectFileError[]>([]);
  const [state, setState] = useState<WorkbenchState>(initialState);
  const [connected, setConnected] = useState(false);
  const socket = useRef<WebSocket | null>(null);
  // The run THIS tab started. A ref so the socket handler always sees the current value.
  const myRunId = useRef<string | null>(null);
  const decided = useRef<Set<string>>(new Set());

  useEffect(() => {
    let alive = true;
    fetch(`${HTTP}/projects`)
      .then(async (res) => {
        if (!res.ok) throw new Error(await errorFromResponse(res));
        const body = (await res.json()) as { projects: ProjectInfo[]; errors?: ProjectFileError[] };
        if (!alive) return;
        setProjects(body.projects);
        setProjectFileErrors(body.errors ?? []);
      })
      .catch((e) => alive && setProjectsError(e instanceof Error ? e.message : String(e)));
    fetch(`${HTTP}/runs`)
      .then(async (res) => (res.ok ? ((await res.json()) as Run[]) : []))
      .then((runs) => alive && setState((s) => hydrateOthers(s, runs, myRunId.current)))
      .catch(() => {});
    let retry = 0;
    const connect = async () => {
      let url: string;
      try {
        url = await wsUrl();
      } catch {
        if (alive) setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
        return;
      }
      if (!alive) return;
      const ws = new WebSocket(url);
      socket.current = ws;
      ws.onopen = () => {
        retry = 0;
        setConnected(true);
      };
      ws.onclose = () => {
        setConnected(false);
        if (alive) setTimeout(connect, Math.min(8000, 500 * 2 ** retry++));
      };
      ws.onmessage = (m) => {
        const e = JSON.parse(m.data) as WorkbenchEvent;
        setState((s) => reduceEvent(s, e, myRunId.current));
      };
    };
    void connect();
    return () => {
      alive = false;
      socket.current?.close();
    };
  }, []);

  /** `body` comes from buildRunBody: {prompt, project, env} or {prompt, url}. */
  const start = useCallback(async (body: Record<string, string>) => {
    const res = await fetch(`${HTTP}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await errorFromResponse(res));
    // The 201 body is the run this tab owns. The WS run.created may already have been dropped
    // (it can arrive before this response), so adopt from the body.
    const run = (await res.json()) as Run;
    myRunId.current = run.id;
    setState((s) => adoptRun(s, run));
    fetch(`${HTTP}/runs`)
      .then(async (r) => (r.ok ? ((await r.json()) as Run[]) : []))
      .then((runs) => setState((s) => syncMine(s, runs, myRunId.current)))
      .catch(() => {});
  }, []);

  const runId = state.run?.id ?? null;
  const decide = useCallback(
    async (index: number, action: "approve" | "reject") => {
      if (!runId || runId !== myRunId.current) return;
      const key = `${runId}:${index}`;
      const res = await fetch(`${HTTP}/runs/${runId}/steps/${index}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (res.ok) {
        decided.current.add(key);
        return;
      }
      if (isStaleDecision404(res.status, key, decided.current)) return;
      throw new Error(await errorFromResponse(res));
    },
    [runId],
  );
  const approve = useCallback((index: number) => decide(index, "approve"), [decide]);
  const reject = useCallback((index: number) => decide(index, "reject"), [decide]);

  const stop = useCallback(async () => {
    const id = stopTarget(myRunId.current, state.run);
    if (!id) return;
    await fetch(`${HTTP}/runs/${id}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  }, [state.run]);

  return {
    run: state.run,
    frame: state.frame,
    log: state.log,
    queuePosition: state.queuePosition,
    pendingApproval: state.pendingApproval,
    otherRuns: state.others,
    connected,
    busy: isBusy(state.run),
    projects, projectsError, projectFileErrors, start, stop, approve, reject,
  };
}
