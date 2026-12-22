import http from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { runAgent } from "./agent.js";
import { ApprovalGate, approvalTimeoutFor } from "./approvals.js";
import { Screencast } from "./screencast.js";
import { CapExceededError, LedgerCorruptError, capReachedMessage, type CostSink } from "./cost.js";
import { checkHttp, checkUpgrade, parseJsonBody } from "./requestGuard.js";
import { DEV_ORIGINS, WsTickets, corsHeaders, resolveUser, type IdentityConfig } from "./identity.js";
import { collectSecrets, redactDeep } from "./redact.js";
import { listRunsRedacted, persistRun, safeEvent } from "./sinks.js";
import { SerialWriter, writeRunFileAtomic } from "./persistQueue.js";
import { RunQueue } from "./runQueue.js";
import { RunTracker, withLeasedBrowser, withTimeout, type Stoppable } from "./runSupport.js";
import type { BrowserLease, BrowserProvider } from "./browser/provider.js";
import { loadProjectsLenient, publicProjects, type EnvConfig, type Project } from "./projects.js";
import { RequestError, resolveRequest } from "./resolveRequest.js";
import { resolveStorageState } from "./storageState.js";
import { isTerminal, type Run, type RunRequest, type WorkbenchEvent } from "./types.js";

/** Same shape as runAgent, so tests can swap in a fake that needs neither Chromium nor the model. */
export type RunnerFn = typeof runAgent;

export interface ServerDeps {
  projectsDir: string;
  runsDir: string;
  ledger: CostSink & { assertUnderCap(): Promise<void> };
  provider: BrowserProvider;
  identity: IdentityConfig;
  /** Defaults to the real agent. */
  runner?: RunnerFn;
  /** Defaults to the real Screencast. */
  makeCast?: (lease: BrowserLease, hooks: { onFrame: (b64: string) => void; onLog: (m: string) => void }) => Stoppable;
  /** Request guard options. `port` defaults to the port the server is actually listening on. */
  guard?: { port?: number; allowedOrigins?: string[]; devOrigins?: readonly string[] };
  maxConcurrent?: number;
  runTimeoutMs?: number;
  cleanupTimeoutMs?: number;
  /** Finished runs kept in memory (and in GET /runs); older ones live on disk only. Default 200. */
  maxRetainedRuns?: number;
  /** Defaults to approvalTimeoutFor(runTimeoutMs): strictly below the run timeout. */
  approvalTimeoutMs?: number;
  shutdownGraceMs?: number;
  /** Environment used to look up project credential values (for redaction). Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Test seam: replaces the run-file writer (default: atomic write into runsDir). */
  writeRun?: (dir: string, id: string, body: string) => Promise<void>;
  /** Test seam: replaces project/env/url resolution. */
  resolveRequest?: typeof resolveRequest;
}

class ShuttingDownError extends Error {}

interface RouteCtx {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  user: string;
  match: RegExpMatchArray;
}
export interface Route {
  method: "GET" | "POST";
  pattern: RegExp;
  /** A concrete path for the route-gating test. */
  example: string;
}

/**
 * Every route lives in this table and is dispatched only AFTER the identity check, so a new route
 * cannot be reachable without auth. The route-gating test iterates this table.
 */
const table: (Route & { handler: (c: RouteCtx, app: Internals) => Promise<void> | void })[] = [];
export const routes: readonly Route[] = table;

interface Internals {
  deps: ServerDeps;
  startRun(req: RunRequest, user: string): Promise<Run>;
  runs: Map<string, Run>;
  secretsFor(id: string): string[];
  aborts: Map<string, AbortController>;
  gate: ApprovalGate;
  tickets: WsTickets;
}

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function route(method: "GET" | "POST", pattern: RegExp, example: string, handler: (c: RouteCtx, a: Internals) => Promise<void> | void) {
  table.push({ method, pattern, example, handler });
}

route("POST", /^\/runs$/, "/runs", async ({ req, res, user }, a) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const pb = parseJsonBody(body);
  if (!pb.ok) return json(res, 400, { error: "invalid JSON" });
  const parsed = pb.value as Partial<RunRequest>;
  if (typeof parsed.prompt !== "string" || !parsed.prompt.trim()) return json(res, 400, { error: "prompt is required" });
  try {
    const run = await a.startRun({ prompt: parsed.prompt, project: parsed.project, url: parsed.url, env: parsed.env }, user);
    return json(res, 201, redactDeep(run, a.secretsFor(run.id)));
  } catch (err) {
    if (err instanceof ShuttingDownError) return json(res, 503, { error: err.message });
    if (err instanceof LedgerCorruptError) {
      console.error(err.message);
      return json(res, 503, { error: "cost ledger unavailable; runs are refused until it is repaired" });
    }
    if (err instanceof CapExceededError) return json(res, 429, { error: err.message });
    if (err instanceof RequestError) return json(res, 400, { error: err.message });
    throw err;
  }
});

route("POST", /^\/runs\/([^/]+)\/stop$/, "/runs/abc12345/stop", ({ res, match }, a) => {
  const id = match[1];
  a.aborts.get(id)?.abort();
  a.gate.cancelRun(id);
  json(res, 200, { ok: true });
});

for (const action of ["approve", "reject"] as const) {
  route("POST", new RegExp(`^/runs/([^/]+)/steps/([^/]+)/${action}$`), `/runs/abc12345/steps/1/${action}`, ({ res, user, match }, a) => {
    const [, id, rawIndex] = match;
    if (!/^[1-9]\d*$/.test(rawIndex)) return json(res, 400, { error: "invalid step index" });
    const ok = a.gate.resolve(id, Number(rawIndex), action === "approve" ? "approved" : "rejected", user);
    return ok ? json(res, 200, { ok: true }) : json(res, 404, { error: "no pending approval" });
  });
}

route("GET", /^\/runs$/, "/runs", ({ res }, a) => json(res, 200, listRunsRedacted(a.runs.values(), a.secretsFor)));

route("GET", /^\/projects$/, "/projects", async ({ res }, a) => {
  try {
    const { projects, errors } = await loadProjectsLenient(a.deps.projectsDir, (file, err) =>
      console.error(`project file ${file} is invalid: ${err instanceof Error ? err.message : String(err)}`),
    );
    json(res, 200, { projects: publicProjects(projects), errors });
  } catch (err) {
    console.error("failed to read projects dir", err instanceof Error ? err.message : err);
    json(res, 500, { error: "failed to load projects" });
  }
});

route("GET", /^\/ws-ticket$/, "/ws-ticket", ({ res, user }, a) => json(res, 200, { ticket: a.tickets.issue(user) }));
route("GET", /^\/health$/, "/health", ({ res }) => json(res, 200, { ok: true }));

export function createServer(deps: ServerDeps) {
  const { projectsDir, runsDir, ledger, provider, identity } = deps;
  const runner = deps.runner ?? runAgent;
  const makeCast =
    deps.makeCast ??
    ((lease, h) => new Screencast(lease.cdpEndpoint, h.onFrame, h.onLog));
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const runTimeoutMs = deps.runTimeoutMs ?? 600_000;
  const cleanupTimeoutMs = deps.cleanupTimeoutMs ?? 5000;
  const shutdownGraceMs = deps.shutdownGraceMs ?? 8000;

  const clients = new Set<WebSocket>();
  const runs = new Map<string, Run>();
  const aborts = new Map<string, AbortController>();
  const gate = new ApprovalGate(deps.approvalTimeoutMs ?? approvalTimeoutFor(runTimeoutMs));
  const tickets = new WsTickets();
  const queue = new RunQueue(deps.maxConcurrent ?? 3);
  const tracker = new RunTracker();
  const activeLeases = new Set<BrowserLease>();
  let shuttingDown = false;

  /**
   * Secret values per run, collected once. Kept for as long as the run stays in `runs`; evictFinished()
   * deletes both together so GET /runs stays redacted.
   */
  const runSecrets = new Map<string, string[]>();
  const secretsFor = (id: string) => runSecrets.get(id) ?? [];

  const maxRetainedRuns = deps.maxRetainedRuns ?? 200;
  /** Bounded memory: drop the oldest FINISHED runs beyond the limit (their files stay on disk). */
  function evictFinished() {
    const finished = [...runs.values()].filter((r) => isTerminal(r.status) && !aborts.has(r.id)); // aborts.has: its final write is still pending
    const excess = finished.length - maxRetainedRuns;
    if (excess <= 0) return;
    finished.sort((a, b) => a.createdAt - b.createdAt);
    for (const r of finished.slice(0, excess)) {
      runs.delete(r.id);
      runSecrets.delete(r.id);
    }
  }

  function broadcast(e: WorkbenchEvent) {
    const payload = JSON.stringify(safeEvent(e, secretsFor(e.type === "run.created" ? e.run.id : e.runId)));
    for (const ws of clients) if (ws.readyState === WebSocket.OPEN) ws.send(payload);
  }

  // Writes per run are serialized (tmp file + rename); a failed write is logged, never thrown.
  const writer = new SerialWriter(
    (id, body) => (deps.writeRun ?? writeRunFileAtomic)(runsDir, id, body),
    (id, err) => console.error(`failed to persist run ${id}:`, err instanceof Error ? err.message : err),
  );
  /** Never rejects. Resolves once this snapshot (and every earlier write for the run) is on disk. */
  function persist(run: Run): Promise<void> {
    try {
      return persistRun(run, secretsFor, (id, body) => writer.enqueue(id, body)).catch(() => {});
    } catch (err) {
      console.error(`failed to snapshot run ${run.id}:`, err instanceof Error ? err.message : err);
      return Promise.resolve();
    }
  }

  function setStatus(run: Run, status: Run["status"], error?: string) {
    run.status = status;
    if (error !== undefined) run.error = error;
    if (isTerminal(status)) run.endedAt = now();
    broadcast({ type: "run.status", runId: run.id, status, ...(error !== undefined ? { error } : {}) });
  }

  /**
   * Queue -> lease -> screencast -> agent for one run. Always ends in a terminal status,
   * always releases the lease and frees the queue slot.
   */
  async function executeRun(run: Run, project: Project | undefined, envCfg: EnvConfig, ac: AbortController) {
    try {
      await queue.run(
        async () => {
          let timedOut = false;
          const timer = setTimeout(() => {
            timedOut = true;
            ac.abort();
            gate.cancelRun(run.id);
          }, runTimeoutMs);
          try {
            // Re-check the cap: runs queued before it was crossed must not start after.
            const capMsg = await capReachedMessage(ledger);
            if (capMsg) {
              setStatus(run, "error", capMsg);
              return;
            }
            // Fail closed: a configured session file that cannot be used must never mean "run unauthenticated".
            const storageState = envCfg.storageState !== undefined
              ? await resolveStorageState(projectsDir, envCfg.storageState, { project: run.project, env: run.env })
              : undefined;
            setStatus(run, "planning");
            await withLeasedBrowser(
              {
                provider,
                runId: run.id,
                signal: ac.signal,
                leases: activeLeases,
                cleanupTimeoutMs,
                storageState,
                makeCast: (lease) =>
                  makeCast(lease, {
                    onFrame: (data) => broadcast({ type: "frame", runId: run.id, data }),
                    onLog: (message) => broadcast({ type: "log", runId: run.id, level: "info", message }),
                  }),
              },
              (lease) =>
                runner(run, project, envCfg, (e) => {
                    broadcast(e);
                    void persist(run);
                  }, ac.signal, lease.cdpEndpoint, ledger, gate),
            );
            if (!isTerminal(run.status)) {
              if (timedOut) setStatus(run, "error", "run timed out");
              else setStatus(run, "error", ac.signal.aborted ? "run stopped" : "agent ended without a result");
            }
          } catch (err) {
            // Never overwrite a status the run already reached (e.g. passed, then a late throw).
            if (!isTerminal(run.status)) {
              if (timedOut) setStatus(run, "error", "run timed out");
              else if (ac.signal.aborted) setStatus(run, "error", "run stopped");
              else setStatus(run, "error", err instanceof Error ? err.message : String(err));
            }
          } finally {
            clearTimeout(timer);
            gate.cancelRun(run.id);
          }
        },
        {
          signal: ac.signal,
          onQueued: (position) => broadcast({ type: "run.queued", runId: run.id, position }),
        },
      );
    } catch (err) {
      // Only reachable when the run was stopped while still queued (task never started).
      if (isTerminal(run.status)) {
        /* already ended: keep it */
      } else if (err instanceof DOMException && err.name === "AbortError") {
        setStatus(run, "failed", "stopped before start");
      } else {
        setStatus(run, "error", err instanceof Error ? err.message : String(err));
      }
    } finally {
      await persist(run); // waits for the run's write chain to drain
      aborts.delete(run.id);
      evictFinished(); // after the final write: the snapshot was already redacted with this run's secrets
    }
  }

  async function startRun(req: RunRequest, user: string): Promise<Run> {
    if (shuttingDown) throw new ShuttingDownError("shutting down");
    await ledger.assertUnderCap();
    const { project, envName, env: envCfg } = await (deps.resolveRequest ?? resolveRequest)(projectsDir, req);
    if (shuttingDown) throw new ShuttingDownError("shutting down");
    const run: Run = {
      id: randomUUID().slice(0, 8),
      project: project?.name ?? "(ad-hoc)",
      env: envName,
      envKind: envCfg.kind,
      readOnly: envCfg.readOnly,
      url: envCfg.baseURL,
      user,
      prompt: req.prompt,
      status: "queued",
      steps: [],
      createdAt: now(),
    };
    runs.set(run.id, run);
    runSecrets.set(run.id, collectSecrets(project, env));
    broadcast({ type: "run.created", run });

    const ac = new AbortController();
    aborts.set(run.id, ac);
    void tracker.track(executeRun(run, project, envCfg, ac));
    return run;
  }

  /**
   * Stops accepting runs (503), aborts the in-flight ones, waits for their cleanup, releases leases.
   * Does not close the HTTP server or exit: the entrypoint does that.
   */
  async function shutdown() {
    shuttingDown = true;
    wss.close();
    for (const ac of aborts.values()) ac.abort();
    for (const id of aborts.keys()) gate.cancelRun(id);
    await tracker.settled(shutdownGraceMs); // runs persist their terminal status in their own cleanup
    await Promise.allSettled([...activeLeases].map((l) => withTimeout(l.release(), cleanupTimeoutMs)));
  }

  const internals: Internals = { deps, startRun, runs, secretsFor, aborts, gate, tickets };

  const guardOpts = () => ({
    authEnabled: identity.authEnabled,
    port: deps.guard?.port ?? (server.address() as { port: number } | null)?.port ?? 0,
    devOrigins: deps.guard?.devOrigins ?? DEV_ORIGINS,
    allowedOrigins: deps.guard?.allowedOrigins ?? [],
  });

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const rejected = checkHttp({ method: req.method, headers: req.headers, ...guardOpts() });
    if (rejected) return json(res, rejected.status, { error: rejected.error });
    for (const [k, v] of Object.entries(corsHeaders(req.headers.origin, identity))) res.setHeader(k, v);
    if (req.method === "OPTIONS") return void res.writeHead(204).end();

    // Identity first: nothing below (including 404s) is reachable without it.
    const user = resolveUser(req.headers, identity);
    if (!user) return json(res, 401, { error: "unauthorized" });

    for (const r of table) {
      if (r.method !== req.method) continue;
      const match = req.url?.match(r.pattern);
      if (match) return void (await r.handler({ req, res, user, match }, internals));
    }
    json(res, 404, { error: "not found" });
  }

  const server = http.createServer(async (req, res) => {
    try {
      await handle(req, res);
    } catch (err) {
      console.error("request failed", err instanceof Error ? err.message : err);
      if (!res.headersSent) json(res, 500, { error: "internal error" });
      else res.end();
    }
  });

  const wss = new WebSocketServer({
    server,
    path: "/ws",
    // With auth on, the upgrade must carry a single-use ticket issued to an authenticated user.
    verifyClient: ({ req }, done) => {
      const bad = checkUpgrade({ headers: req.headers, ...guardOpts() });
      if (bad) return done(false, bad.status, bad.error);
      if (!identity.authEnabled) return done(true);
      const ticket = new URL(req.url ?? "", "http://x").searchParams.get("ticket");
      done(!!ticket && tickets.consume(ticket) !== null, 401, "unauthorized");
    },
  });
  wss.on("connection", (ws) => {
    clients.add(ws);
    ws.on("close", () => clients.delete(ws));
  });

  return { server, wss, shutdown, runs, activeLeases };
}
