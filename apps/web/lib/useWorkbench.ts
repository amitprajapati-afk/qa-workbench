"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export type StepStatus = "pending" | "running" | "passed" | "failed" | "skipped";
export interface Step {
  index: number;
  text: string;
  status: StepStatus;
  note?: string;
  locator?: string;
}
export type RunStatus = "planning" | "running" | "passed" | "failed" | "error";
export interface Run {
  id: string;
  client: string;
  env: string;
  prompt: string;
  status: RunStatus;
  steps: Step[];
  createdAt: number;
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
  | { type: "log"; runId: string; level: string; message: string };

const HTTP = process.env.NEXT_PUBLIC_AGENT_HTTP ?? "http://localhost:4000";
const WS = process.env.NEXT_PUBLIC_AGENT_WS ?? "ws://localhost:4000/ws";

export function useWorkbench() {
  const [run, setRun] = useState<Run | null>(null);
  const [frame, setFrame] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [connected, setConnected] = useState(false);
  const socket = useRef<WebSocket | null>(null);

  useEffect(() => {
    let alive = true;
    let retry = 0;
    const connect = () => {
      const ws = new WebSocket(WS);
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
            break;
          case "run.status":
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
    connect();
    return () => {
      alive = false;
      socket.current?.close();
    };
  }, []);

  const start = useCallback(async (prompt: string, client: string, env: string) => {
    const res = await fetch(`${HTTP}/runs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt, client, env }),
    });
    if (!res.ok) throw new Error((await res.json()).error ?? res.statusText);
  }, []);

  const stop = useCallback(async () => {
    if (!run) return;
    await fetch(`${HTTP}/runs/${run.id}/stop`, { method: "POST" });
  }, [run]);

  const busy = run?.status === "planning" || run?.status === "running";
  return { run, frame, log, connected, busy, start, stop };
}

function compact(v: unknown) {
  const s = JSON.stringify(v ?? {});
  return s.length > 140 ? s.slice(0, 137) + "..." : s;
}
