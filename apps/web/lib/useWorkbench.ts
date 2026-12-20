"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { errorFromResponse } from "./runView";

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

type Event =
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

export interface ProjectInfo {
  name: string;
  envs: { name: string; kind: "test" | "production"; readOnly: boolean }[];
}

export function useWorkbench() {
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [frame, setFrame] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [queuePosition, setQueuePosition] = useState<number | null>(null);
  const [costUsd, setCostUsd] = useState(0);
  const [pendingApproval, setPendingApproval] = useState<number | null>(null);
  const [connected, setConnected] = useState(false);
  const socket = useRef<WebSocket | null>(null);

  useEffect(() => {
    let alive = true;
    fetch(`${HTTP}/projects`)
      .then(async (res) => {
        if (!res.ok) throw new Error(await errorFromResponse(res));
        const body = (await res.json()) as { projects: ProjectInfo[] };
        if (alive) setProjects(body.projects);
      })
      .catch((e) => alive && setProjectsError(e instanceof Error ? e.message : String(e)));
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
        const e = JSON.parse(m.data) as Event;
        switch (e.type) {
          case "run.created":
            setRun(e.run);
            setFrame(null);
            setLog([]);
            setQueuePosition(null);
            setCostUsd(0);
            setPendingApproval(null);
            break;
          case "run.queued":
            setQueuePosition(e.position);
            break;
          case "run.cost":
            setCostUsd(e.costUsd);
            setRun((r) => (r && r.id === e.runId ? { ...r, costUsd: e.costUsd } : r));
            break;
          case "approval.requested":
            setPendingApproval(e.index);
            break;
          case "run.status":
            if (e.status !== "queued") setQueuePosition(null);
            if (e.status !== "awaiting_approval") setPendingApproval(null);
            setRun((r) => (r && r.id === e.runId ? { ...r, status: e.status, error: e.error } : r));
            break;
          case "plan":
            setRun((r) => (r && r.id === e.runId ? { ...r, steps: e.steps, status: "running" } : r));
            break;
          case "step":
            setRun((r) =>
              r && r.id === e.runId
                ? { ...r, steps: r.steps.map((s) => (s.index === e.step.index ? e.step : s)) }
                : r,
            );
            break;
          case "frame":
            setFrame(e.data);
            break;
          case "agent.text":
            setLog((l) => [...l, { at: Date.now(), kind: "text", body: e.text }]);
            break;
          case "agent.tool":
            setLog((l) => [
              ...l,
              { at: Date.now(), kind: "tool", body: `${e.name} ${compact(e.input)}` },
            ]);
            break;
          case "log":
            setLog((l) => [...l, { at: Date.now(), kind: "log", body: e.message }]);
            break;
        }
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
  }, []);

  const decide = useCallback(
    async (index: number, action: "approve" | "reject") => {
      if (!run) return;
      const res = await fetch(`${HTTP}/runs/${run.id}/steps/${index}/${action}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!res.ok) throw new Error(await errorFromResponse(res));
    },
    [run],
  );
  const approve = useCallback((index: number) => decide(index, "approve"), [decide]);
  const reject = useCallback((index: number) => decide(index, "reject"), [decide]);

  const stop = useCallback(async () => {
    if (!run) return;
    await fetch(`${HTTP}/runs/${run.id}/stop`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
  }, [run]);

  const busy =
    !!run && !["passed", "failed", "error"].includes(run.status);
  return {
    run, frame, log, connected, queuePosition, costUsd, pendingApproval, busy,
    projects, projectsError, start, stop, approve, reject,
  };
}

function compact(v: unknown) {
  const s = JSON.stringify(v ?? {});
  return s.length > 140 ? s.slice(0, 137) + "..." : s;
}
