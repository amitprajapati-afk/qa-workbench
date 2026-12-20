import type { LogLine, Run, WorkbenchEvent } from "./useWorkbench";

/**
 * Pure state for the UI. `run` (and everything run-scoped: frame, log, queue position, pending
 * approval) belongs to MY run only — the one started from this tab. Other users' runs appear only
 * in `others`, as a read-only list.
 */
export interface WorkbenchState {
  run: Run | null;
  frame: string | null;
  log: LogLine[];
  queuePosition: number | null;
  pendingApproval: number | null;
  /** Non-terminal runs started by someone else (or by another tab). Read-only. */
  others: Run[];
  /** Latest queue position seen per runId before that run was adopted (run.queued can beat the POST /runs 201). */
  seenQueue: Record<string, number>;
}

export const initialState: WorkbenchState = {
  run: null,
  frame: null,
  log: [],
  queuePosition: null,
  pendingApproval: null,
  others: [],
  seenQueue: {},
};

const TERMINAL = ["passed", "failed", "error"];
export const isTerminalStatus = (s: Run["status"]) => TERMINAL.includes(s);

/** Fresh state for the run this tab just started (from the POST /runs 201 body). */
export function adoptRun(state: WorkbenchState, run: Run): WorkbenchState {
  const { [run.id]: seen, ...seenQueue } = state.seenQueue;
  return {
    ...state,
    run,
    frame: null,
    log: [],
    seenQueue,
    queuePosition: run.status === "queued" && seen !== undefined ? seen : null,
    pendingApproval: null,
    others: state.others.filter((o) => o.id !== run.id),
  };
}

/**
 * Re-syncs MY run from the server's copy (used once right after starting, to close the window
 * between the server creating the run and this tab adopting it). Only ever touches my own run.
 */
export function syncMine(state: WorkbenchState, runs: Run[], myRunId: string | null): WorkbenchState {
  const server = runs.find((r) => r.id === myRunId);
  if (!server || !state.run || state.run.id !== server.id) return state;
  return { ...state, run: server };
}

/** Seeds the read-only "active runs" list from GET /runs; my own run is never listed there. */
export function hydrateOthers(state: WorkbenchState, runs: Run[], myRunId: string | null): WorkbenchState {
  const fromServer = runs.filter((r) => r.id !== myRunId && !isTerminalStatus(r.status));
  const ids = new Set(fromServer.map((r) => r.id));
  // keep anything that arrived over the socket meanwhile
  return { ...state, others: [...fromServer, ...state.others.filter((o) => !ids.has(o.id) && o.id !== myRunId)] };
}

/**
 * Applies one protocol event. Every run-scoped event is ignored unless `runId === myRunId`;
 * events about other runs only touch the read-only `others` list (created / status).
 */
export function reduceEvent(state: WorkbenchState, e: WorkbenchEvent, myRunId: string | null): WorkbenchState {
  if (e.type === "run.created") {
    if (e.run.id === myRunId) {
      return state.run?.id === e.run.id ? state : adoptRun(state, e.run);
    }
    if (isTerminalStatus(e.run.status) || state.others.some((o) => o.id === e.run.id)) return state;
    return { ...state, others: [...state.others, e.run] };
  }

  if (e.type === "run.queued" && (e.runId !== myRunId || state.run?.id !== e.runId)) {
    return { ...state, seenQueue: { ...state.seenQueue, [e.runId]: e.position } };
  }

  if (e.runId !== myRunId) {
    if (e.type === "run.status") {
      const { [e.runId]: _gone, ...seenQueue } = state.seenQueue;
      state = e.status !== "queued" ? { ...state, seenQueue } : state;
      return {
        ...state,
        others: isTerminalStatus(e.status)
          ? state.others.filter((o) => o.id !== e.runId)
          : state.others.map((o) => (o.id === e.runId ? { ...o, status: e.status } : o)),
      };
    }
    return state;
  }

  const mine = state.run;
  if (!mine || mine.id !== e.runId) return state;

  switch (e.type) {
    case "run.queued":
      return { ...state, queuePosition: e.position };
    case "run.cost":
      return { ...state, run: { ...mine, costUsd: e.costUsd } };
    case "approval.requested":
      return { ...state, pendingApproval: e.index };
    case "run.status":
      return {
        ...state,
        queuePosition: e.status !== "queued" ? null : state.queuePosition,
        pendingApproval: e.status !== "awaiting_approval" ? null : state.pendingApproval,
        run: { ...mine, status: e.status, error: e.error },
      };
    case "plan":
      return { ...state, run: { ...mine, steps: e.steps, status: "running" } };
    case "step":
      return { ...state, run: { ...mine, steps: mine.steps.map((s) => (s.index === e.step.index ? e.step : s)) } };
    case "frame":
      return { ...state, frame: e.data };
    case "agent.text":
      return { ...state, log: [...state.log, { at: Date.now(), kind: "text", body: e.text }] };
    case "agent.tool":
      return { ...state, log: [...state.log, { at: Date.now(), kind: "tool", body: `${e.name} ${compact(e.input)}` }] };
    case "log":
      return { ...state, log: [...state.log, { at: Date.now(), kind: "log", body: e.message }] };
    default:
      return state;
  }
}

function compact(v: unknown) {
  const s = JSON.stringify(v ?? {});
  return s.length > 140 ? s.slice(0, 137) + "..." : s;
}

/** The only run Stop may ever target: the one this tab started. */
export const stopTarget = (myRunId: string | null, run: Pick<Run, "id" | "status"> | null): string | null =>
  myRunId && run && run.id === myRunId && !isTerminalStatus(run.status) ? myRunId : null;

/** busy = my run exists and is not finished. Other users' runs never make this tab busy. */
export const isBusy = (run: Pick<Run, "status"> | null) => !!run && !isTerminalStatus(run.status);

/** A 404 ("no pending approval") that follows a decision we already made successfully is expected. */
export const isStaleDecision404 = (status: number, key: string, decided: ReadonlySet<string>) =>
  status === 404 && decided.has(key);
