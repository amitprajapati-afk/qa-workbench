import http from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { runAgent } from "./agent.js";
import { ApprovalGate } from "./approvals.js";
import { Screencast } from "./screencast.js";
import { CostLedger, CapExceededError, capReachedMessage } from "./cost.js";
import { envNumber } from "./env.js";
import { checkHttp, checkUpgrade, parseAllowedOrigins, parseJsonBody } from "./requestGuard.js";
import { DEV_ORIGINS, WsTickets, corsHeaders, listenHost, loadIdentityConfig, resolveUser } from "./identity.js";
import { cleanupRuns } from "./retention.js";
import { collectSecrets } from "./redact.js";
import { listRunsRedacted, persistRun, safeEvent } from "./sinks.js";
import { RunQueue } from "./runQueue.js";
import { RunTracker, withLeasedBrowser, withTimeout } from "./runSupport.js";
import { LocalChromiumProvider, type BrowserLease } from "./browser/provider.js";
import { getProject, type EnvConfig, type Project } from "./projects.js";
import { isTerminal, type Run, type RunRequest, type WorkbenchEvent } from "./types.js";

const PORT = Number(process.env.PORT ?? 4000);
const PROJECTS_DIR = path.resolve(process.env.PROJECTS_DIR ?? "projects");
const RUNS_DIR = path.resolve("runs");

const clients = new Set<WebSocket>();
const runs = new Map<string, Run>();
const aborts = new Map<string, AbortController>();
const gate = new ApprovalGate();
const identity = loadIdentityConfig(process.env); // throws (refuses to start) if auth is on without a secret
const tickets = new WsTickets();

/**
 * Secret values per run, collected once. Kept for as long as the run stays in `runs` (which is
 * forever today; delete both together if eviction is ever added) so GET /runs stays redacted.
 */
const runSecrets = new Map<string, string[]>();
const secretsFor = (id: string) => runSecrets.get(id) ?? [];

function broadcast(e: WorkbenchEvent) {
  const payload = JSON.stringify(safeEvent(e, secretsFor(e.type === "run.created" ? e.run.id : e.runId)));
  for (const ws of clients) if (ws.readyState === WebSocket.OPEN) ws.send(payload);
}

async function persist(run: Run) {
  await persistRun(run, secretsFor, async (id, json) => {
    await mkdir(RUNS_DIR, { recursive: true });
    await writeFile(path.join(RUNS_DIR, `${id}.json`), json);
  });
}

class RequestError extends Error {}
class ShuttingDownError extends Error {}

async function resolveRequest(
  req: RunRequest,
): Promise<{ project?: Project; envName: string; env: EnvConfig }> {
  if (req.project) {
    let project: Project;
    try {
      project = await getProject(PROJECTS_DIR, req.project);
    } catch {
      throw new RequestError(`unknown project "${req.project}"`);
    }
    const envName = req.env ?? Object.keys(project.envs)[0];
    const env = envName ? project.envs[envName] : undefined;
    if (!env) throw new RequestError(`unknown env "${req.env}" for project "${project.name}"`);
    return { project, envName, env };
  }
  if (req.url) {
    return {
      envName: "adhoc",
      env: { baseURL: req.url, kind: "production", readOnly: false },
    };
  }
  throw new RequestError("project or url is required");
}

const ledger = new CostLedger(RUNS_DIR, envNumber("DAILY_COST_CAP_USD", 20, { min: 0 }));
const queue = new RunQueue(envNumber("MAX_CONCURRENT_RUNS", 3, { min: 1 }));
const provider = new LocalChromiumProvider();
const RUN_TIMEOUT_MS = envNumber("RUN_TIMEOUT_MS", 600_000, { min: 1 });
const activeLeases = new Set<BrowserLease>();
const tracker = new RunTracker();
const CLEANUP_TIMEOUT_MS = 5000;
const SHUTDOWN_GRACE_MS = 8000;
const SHUTDOWN_FORCE_MS = 12000;
let shuttingDown = false;

function setStatus(run: Run, status: Run["status"], error?: string) {
  run.status = status;
  if (error !== undefined) run.error = error;
  if (isTerminal(status)) run.endedAt = Date.now();
  broadcast({ type: "run.status", runId: run.id, status, ...(error !== undefined ? { error } : {}) });
}

/**
 * Queue -> lease -> screencast -> agent for one run. Always ends in a terminal status,
 * always releases the lease and frees the queue slot.
 */
async function executeRun(run: Run, project: Project | undefined, env: EnvConfig, ac: AbortController) {
  try {
    await queue.run(
      async () => {
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          ac.abort();
          gate.cancelRun(run.id);
        }, RUN_TIMEOUT_MS);
        try {
          // Re-check the cap: runs queued before it was crossed must not start after.
          const capMsg = await capReachedMessage(ledger);
          if (capMsg) {
            setStatus(run, "error", capMsg);
            return;
          }
          setStatus(run, "planning");
          await withLeasedBrowser(
            {
              provider,
              runId: run.id,
              signal: ac.signal,
              leases: activeLeases,
              cleanupTimeoutMs: CLEANUP_TIMEOUT_MS,
              makeCast: (lease) =>
                new Screencast(
                  lease.cdpEndpoint,
                  (data) => broadcast({ type: "frame", runId: run.id, data }),
                  (message) => broadcast({ type: "log", runId: run.id, level: "info", message }),
                ),
            },
            (lease) =>
              runAgent(
                run,
                project,
                env,
                (e) => void (broadcast(e), persist(run)),
                ac.signal,
                lease.cdpEndpoint,
                ledger,
                gate,
              ),
          );
          if (timedOut) setStatus(run, "error", "run timed out");
          else if (!isTerminal(run.status)) setStatus(run, "error", "run stopped");
        } catch (err) {
          if (timedOut) setStatus(run, "error", "run timed out");
          else if (ac.signal.aborted) setStatus(run, "error", "run stopped");
          else setStatus(run, "error", err instanceof Error ? err.message : String(err));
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
    if (err instanceof DOMException && err.name === "AbortError") {
      setStatus(run, "failed", "stopped before start");
    } else {
      setStatus(run, "error", err instanceof Error ? err.message : String(err));
    }
  } finally {
    await persist(run).catch(() => {});
    aborts.delete(run.id);
  }
}

async function startRun(req: RunRequest, user: string): Promise<Run> {
  if (shuttingDown) throw new ShuttingDownError("shutting down");
  await ledger.assertUnderCap();
  const { project, envName, env } = await resolveRequest(req);
  const run: Run = {
    id: randomUUID().slice(0, 8),
    project: project?.name ?? "(ad-hoc)",
    env: envName,
    envKind: env.kind,
    readOnly: env.readOnly,
    url: env.baseURL,
    user,
    prompt: req.prompt,
    status: "queued",
    steps: [],
    createdAt: Date.now(),
  };
  runs.set(run.id, run);
  runSecrets.set(run.id, collectSecrets(project, process.env));
  broadcast({ type: "run.created", run });

  const ac = new AbortController();
  aborts.set(run.id, ac);
  void tracker.track(executeRun(run, project, env, ac));
  return run;
}

async function shutdown() {
  if (shuttingDown) process.exit(1); // second signal: leave immediately
  shuttingDown = true;
  setTimeout(() => process.exit(1), SHUTDOWN_FORCE_MS).unref();
  server.close();
  wss.close();
  for (const ac of aborts.values()) ac.abort();
  for (const id of aborts.keys()) gate.cancelRun(id);
  await tracker.settled(SHUTDOWN_GRACE_MS); // runs persist their terminal status in their own cleanup
  await Promise.allSettled([...activeLeases].map((l) => withTimeout(l.release(), CLEANUP_TIMEOUT_MS)));
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

const guardOpts = { authEnabled: identity.authEnabled, port: PORT, devOrigins: DEV_ORIGINS, allowedOrigins: parseAllowedOrigins(process.env.ALLOWED_ORIGINS) };

const server = http.createServer(async (req, res) => {
  try {
    await handle(req, res);
  } catch (err) {
    console.error("request failed", err instanceof Error ? err.message : err);
    if (!res.headersSent) json(res, 500, { error: "internal error" });
    else res.end();
  }
});

async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
  const rejected = checkHttp({ method: req.method, headers: req.headers, ...guardOpts });
  if (rejected) return json(res, rejected.status, { error: rejected.error });
  for (const [k, v] of Object.entries(corsHeaders(req.headers.origin, identity))) res.setHeader(k, v);
  if (req.method === "OPTIONS") return res.writeHead(204).end();

  const user = resolveUser(req.headers, identity);
  if (!user) return json(res, 401, { error: "unauthorized" });

  if (req.method === "POST" && req.url === "/runs") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const pb = parseJsonBody(body);
    if (!pb.ok) return json(res, 400, { error: "invalid JSON" });
    const parsed = pb.value as Partial<RunRequest>;
    if (!parsed.prompt?.trim()) return json(res, 400, { error: "prompt is required" });
    try {
      const run = await startRun({
        prompt: parsed.prompt,
        project: parsed.project,
        url: parsed.url,
        env: parsed.env,
      }, user);
      return json(res, 201, run);
    } catch (err) {
      if (err instanceof ShuttingDownError) return json(res, 503, { error: err.message });
      if (err instanceof CapExceededError) return json(res, 429, { error: err.message });
      if (err instanceof RequestError) return json(res, 400, { error: err.message });
      throw err;
    }
  }

  if (req.method === "POST" && req.url?.match(/^\/runs\/[^/]+\/stop$/)) {
    const id = req.url.split("/")[2];
    aborts.get(id)?.abort();
    gate.cancelRun(id);
    return json(res, 200, { ok: true });
  }

  const decide = req.method === "POST" ? req.url?.match(/^\/runs\/([^/]+)\/steps\/([^/]+)\/(approve|reject)$/) : null;
  if (decide) {
    const [, id, rawIndex, action] = decide;
    if (!/^[1-9]\d*$/.test(rawIndex)) return json(res, 400, { error: "invalid step index" });
    const ok = gate.resolve(id, Number(rawIndex), action === "approve" ? "approved" : "rejected", user);
    return ok ? json(res, 200, { ok: true }) : json(res, 404, { error: "no pending approval" });
  }

  if (req.method === "GET" && req.url === "/runs") {
    return json(res, 200, listRunsRedacted(runs.values(), secretsFor));
  }

  if (req.method === "GET" && req.url === "/ws-ticket") {
    return json(res, 200, { ticket: tickets.issue(user) });
  }

  if (req.method === "GET" && req.url === "/health") return json(res, 200, { ok: true });

  json(res, 404, { error: "not found" });
}

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const wss = new WebSocketServer({
  server,
  path: "/ws",
  // With auth on, the upgrade must carry a single-use ticket issued to an authenticated user.
  verifyClient: ({ req }, done) => {
    const bad = checkUpgrade({ headers: req.headers, ...guardOpts });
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

const RUN_RETENTION_DAYS = envNumber("RUN_RETENTION_DAYS", 30, { min: 1 });
void cleanupRuns(RUNS_DIR, RUN_RETENTION_DAYS)
  .then((n) => n > 0 && console.log(`retention: deleted ${n} run file(s) older than ${RUN_RETENTION_DAYS} days`))
  .catch((e) => console.error("retention cleanup failed", e));

const HOST = listenHost(process.env);
server.listen(PORT, HOST, () =>
  console.log(`agent service on ${HOST}:${PORT} (auth ${identity.authEnabled ? "on" : "off"})`),
);
