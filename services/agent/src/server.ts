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
import { cleanupRuns } from "./retention.js";
import { collectSecrets, redactDeep, sanitizeRunForPersist } from "./redact.js";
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

/** Secret values per live run (collected once per run); every outbound event and persisted run is redacted with them. */
const runSecrets = new Map<string, string[]>();
const secretsFor = (id: string) => runSecrets.get(id) ?? [];

function broadcast(e: WorkbenchEvent) {
  const id = e.type === "run.created" ? e.run.id : e.runId;
  const secrets = secretsFor(id);
  // Frames are JPEG data, not text a secret can leak through: skip the deep copy on the hot path.
  const safe = e.type === "frame" || secrets.length === 0 ? e : redactDeep(e, secrets);
  const payload = JSON.stringify(safe);
  for (const ws of clients) if (ws.readyState === WebSocket.OPEN) ws.send(payload);
}

async function persist(run: Run) {
  await mkdir(RUNS_DIR, { recursive: true });
  const safe = sanitizeRunForPersist(run, secretsFor(run.id));
  await writeFile(path.join(RUNS_DIR, `${run.id}.json`), JSON.stringify(safe, null, 2));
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
    runSecrets.delete(run.id);
    aborts.delete(run.id);
  }
}

async function startRun(req: RunRequest): Promise<Run> {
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
    user: process.env.DEV_USER ?? "dev",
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

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  if (req.method === "OPTIONS") return res.writeHead(204).end();

  if (req.method === "POST" && req.url === "/runs") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const parsed = JSON.parse(body || "{}") as Partial<RunRequest>;
    if (!parsed.prompt?.trim()) return json(res, 400, { error: "prompt is required" });
    try {
      const run = await startRun({
        prompt: parsed.prompt,
        project: parsed.project,
        url: parsed.url,
        env: parsed.env,
      });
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
    const ok = gate.resolve(id, Number(rawIndex), action === "approve" ? "approved" : "rejected");
    return ok ? json(res, 200, { ok: true }) : json(res, 404, { error: "no pending approval" });
  }

  if (req.method === "GET" && req.url === "/runs") {
    return json(
      res,
      200,
      [...runs.values()].sort((a, b) => b.createdAt - a.createdAt).map((r) => redactDeep(r, secretsFor(r.id))),
    );
  }

  if (req.method === "GET" && req.url === "/health") return json(res, 200, { ok: true });

  json(res, 404, { error: "not found" });
});

function json(res: http.ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const wss = new WebSocketServer({ server, path: "/ws" });
wss.on("connection", (ws) => {
  clients.add(ws);
  ws.on("close", () => clients.delete(ws));
});

const RUN_RETENTION_DAYS = envNumber("RUN_RETENTION_DAYS", 30, { min: 1 });
void cleanupRuns(RUNS_DIR, RUN_RETENTION_DAYS)
  .then((n) => n > 0 && console.log(`retention: deleted ${n} run file(s) older than ${RUN_RETENTION_DAYS} days`))
  .catch((e) => console.error("retention cleanup failed", e));

server.listen(PORT, () => console.log(`agent service on :${PORT}`));
