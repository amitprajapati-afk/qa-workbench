import http from "node:http";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import { runAgent } from "./agent.js";
import { Screencast } from "./screencast.js";
import type { Run, RunRequest, WorkbenchEvent } from "./types.js";

const PORT = Number(process.env.PORT ?? 4000);
const CDP = process.env.CDP_ENDPOINT ?? "http://localhost:9222";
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

async function startRun(req: RunRequest): Promise<Run> {
  const run: Run = {
    id: randomUUID().slice(0, 8),
    client: req.client,
    env: req.env,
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
      await runAgent(run, (e) => void (broadcast(e), persist(run)), ac.signal);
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
    const client = parsed.client || process.env.DEFAULT_CLIENT;
    if (!client) return json(res, 400, { error: "client is required (no clients configured)" });
    const run = await startRun({
      prompt: parsed.prompt,
      client,
      env: parsed.env ?? process.env.DEFAULT_ENV ?? "uat",
    });
    return json(res, 201, run);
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
