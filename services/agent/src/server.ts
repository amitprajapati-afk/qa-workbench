import http from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { runAgent } from "./agent.js";
import { Screencast } from "./screencast.js";
import { getProject, type EnvConfig, type Project } from "./projects.js";
import type { Run, RunRequest, WorkbenchEvent } from "./types.js";

const PORT = Number(process.env.PORT ?? 4000);
const CDP = process.env.CDP_ENDPOINT ?? "http://localhost:9222";
const PROJECTS_DIR = path.resolve(process.env.PROJECTS_DIR ?? "projects");
const RUNS_DIR = path.resolve("runs");

const clients = new Set<WebSocket>();
const runs = new Map<string, Run>();
const aborts = new Map<string, AbortController>();

function broadcast(e: WorkbenchEvent) {
  const payload = JSON.stringify(e);
  for (const ws of clients) if (ws.readyState === WebSocket.OPEN) ws.send(payload);
}

async function persist(run: Run) {
  await mkdir(RUNS_DIR, { recursive: true });
  await writeFile(path.join(RUNS_DIR, `${run.id}.json`), JSON.stringify(run, null, 2));
}

class RequestError extends Error {}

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

async function startRun(req: RunRequest): Promise<Run> {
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
    status: "planning",
    steps: [],
    createdAt: Date.now(),
  };
  runs.set(run.id, run);
  broadcast({ type: "run.created", run });

  const ac = new AbortController();
  aborts.set(run.id, ac);

  const cast = new Screencast(
    CDP,
    (data) => broadcast({ type: "frame", runId: run.id, data }),
    (message) => broadcast({ type: "log", runId: run.id, level: "info", message }),
  );

  (async () => {
    try {
      await cast.start();
      await runAgent(run, project, env, (e) => void (broadcast(e), persist(run)), ac.signal);
    } catch (err) {
      run.status = "error";
      run.error = err instanceof Error ? err.message : String(err);
      run.endedAt = Date.now();
      broadcast({ type: "run.status", runId: run.id, status: "error", error: run.error });
    } finally {
      await cast.stop();
      await persist(run);
      aborts.delete(run.id);
    }
  })();

  return run;
}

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
      if (err instanceof RequestError) return json(res, 400, { error: err.message });
      throw err;
    }
  }

  if (req.method === "POST" && req.url?.match(/^\/runs\/[^/]+\/stop$/)) {
    const id = req.url.split("/")[2];
    aborts.get(id)?.abort();
    return json(res, 200, { ok: true });
  }

  if (req.method === "GET" && req.url === "/runs") {
    return json(res, 200, [...runs.values()].sort((a, b) => b.createdAt - a.createdAt));
  }

  if (req.method === "GET" && req.url === "/health") return json(res, 200, { ok: true, cdp: CDP });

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

server.listen(PORT, () => console.log(`agent service on :${PORT}, cdp=${CDP}`));
