import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import WebSocket from "ws";
import { createServer, routes, type ServerDeps, type RunnerFn } from "./app.js";
import { CapExceededError, CostLedger } from "./cost.js";
import { loadIdentityConfig } from "./identity.js";
import type { BrowserLease, BrowserProvider } from "./browser/provider.js";
import type { Run } from "./types.js";

type App = ReturnType<typeof createServer>;

let dir: string;
let projectsDir: string;
let runsDir: string;
let apps: App[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "srv-"));
  projectsDir = join(dir, "projects");
  runsDir = join(dir, "runs");
  await mkdir(join(projectsDir, ".auth"), { recursive: true });
  await writeFile(
    join(projectsDir, "shop.json"),
    JSON.stringify({
      name: "shop",
      repo: "/very/secret/repo",
      credentials: { SHOP_PASS: "SHOP_PASS_VAR" },
      envs: {
        uat: { baseURL: "https://uat.shop.test", kind: "test", storageState: ".auth/shop-uat.json", testPaymentNote: "use 4242" },
        prod: { baseURL: "https://shop.test", kind: "production", readOnly: true },
      },
    }),
  );
});
afterEach(async () => {
  for (const a of apps) {
    await a.shutdown().catch(() => {});
    a.server.closeAllConnections?.();
    await new Promise((r) => a.server.close(r));
  }
  apps = [];
  await rm(dir, { recursive: true, force: true });
});

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

class FakeProvider implements BrowserProvider {
  acquired: { runId: string; storageState?: string }[] = [];
  released = 0;
  async acquire(runId: string, opts: { storageState?: string } = {}): Promise<BrowserLease> {
    this.acquired.push({ runId, storageState: opts.storageState });
    return { runId, cdpEndpoint: "http://127.0.0.1:1", release: async () => void this.released++ };
  }
}

const fakeCast = () => ({ start: async () => {}, stop: async () => {} });

/** Runner that marks the run passed immediately. */
const passingRunner: RunnerFn = async (run, _p, _e, emit) => {
  run.status = "passed";
  emit({ type: "run.status", runId: run.id, status: "passed" });
};

async function start(over: Partial<ServerDeps> = {}) {
  const provider = new FakeProvider();
  const calls: string[] = [];
  const runner: RunnerFn =
    over.runner ??
    (async (run, ...rest) => {
      calls.push(run.id);
      return passingRunner(run, ...rest);
    });
  const app = createServer({
    projectsDir,
    runsDir,
    ledger: new CostLedger(runsDir, 100),
    provider,
    makeCast: fakeCast,
    identity: loadIdentityConfig({}),
    runner,
    env: { SHOP_PASS_VAR: "hunter2-secret" },
    cleanupTimeoutMs: 200,
    shutdownGraceMs: 2000,
    ...over,
  });
  apps.push(app);
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  const port = (app.server.address() as AddressInfo).port;
  const base = `http://127.0.0.1:${port}`;
  const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method,
      headers: method === "POST" ? { "content-type": "application/json", ...headers } : headers,
      body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    });
  return { app, provider, calls, call, base };
}

async function waitFor<T>(fn: () => T | undefined | false, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const getRun = async (call: Awaited<ReturnType<typeof start>>["call"], id: string): Promise<Run | undefined> =>
  ((await (await call("GET", "/runs")).json()) as Run[]).find((r) => r.id === id);
async function settled(call: Awaited<ReturnType<typeof start>>["call"], id: string, status: string): Promise<Run> {
  const end = Date.now() + 3000;
  for (;;) {
    const r = await getRun(call, id);
    if (r?.status === status) return r;
    if (Date.now() > end) throw new Error(`run ${id} never reached ${status}; last ${r?.status}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("GET /projects", () => {
  it("lists projects without repo, storageState, credentials, baseURL or notes", async () => {
    const { call } = await start();
    const res = await call("GET", "/projects");
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      projects: [
        {
          name: "shop",
          envs: [
            { name: "uat", kind: "test", readOnly: false },
            { name: "prod", kind: "production", readOnly: true },
          ],
        },
      ],
      errors: [],
    });
    for (const bad of ["secret", "SHOP_PASS", ".auth", "baseURL", "shop.test", "4242"]) expect(text).not.toContain(bad);
  });
  it("returns an empty list when the projects dir does not exist", async () => {
    const { call } = await start({ projectsDir: join(dir, "nope") });
    expect(await (await call("GET", "/projects")).json()).toEqual({ projects: [], errors: [] });
  });
  it("one bad project file does not hide the good ones; error is generic", async () => {
    await writeFile(join(projectsDir, "bad.json"), '{"name":"bad","envs":"FRAGMENT-xyz"}');
    const { call } = await start();
    const res = await call("GET", "/projects");
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.projects.map((p: { name: string }) => p.name)).toEqual(["shop"]);
    expect(body.errors).toEqual([{ file: "bad.json", message: "invalid project file" }]);
    expect(text).not.toContain("FRAGMENT-xyz");
  });
});

describe("POST /runs", () => {
  it("unknown project -> 400 with the real message", async () => {
    const { call } = await start();
    const res = await call("POST", "/runs", { prompt: "x", project: "ghost" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'unknown project "ghost"' });
  });
  it("unknown env -> 400", async () => {
    const { call } = await start();
    const res = await call("POST", "/runs", { prompt: "x", project: "shop", env: "zzz" });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('unknown env "zzz" for project "shop"');
  });
  it("neither project nor url -> 400", async () => {
    const { call } = await start();
    expect((await call("POST", "/runs", { prompt: "x" })).status).toBe(400);
  });
  it("non-http url -> 400", async () => {
    const { call } = await start();
    const res = await call("POST", "/runs", { prompt: "x", url: "file:///etc/passwd" });
    expect(res.status).toBe(400);
  });
  it("malformed JSON -> 400", async () => {
    const { base } = await start();
    const res = await fetch(base + "/runs", { method: "POST", headers: { "content-type": "application/json" }, body: "{oops" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid JSON" });
  });
  it("url (no project) creates an ad-hoc production run", async () => {
    const { call } = await start();
    const res = await call("POST", "/runs", { prompt: "check it", url: "https://adhoc.test" });
    expect(res.status).toBe(201);
    const run = (await res.json()) as Run;
    expect(run).toMatchObject({ project: "(ad-hoc)", env: "adhoc", envKind: "production", url: "https://adhoc.test" });
  });
  it("returns 429 with the cap message when the cap is reached", async () => {
    const { call } = await start({ ledger: new CostLedger(runsDir, 0) });
    const res = await call("POST", "/runs", { prompt: "x", url: "https://adhoc.test" });
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: "daily cost cap of $0 reached" });
  });
  it("a corrupt cost ledger file returns 503 (fail closed), not an opaque 500", async () => {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    await mkdir(runsDir, { recursive: true });
    await writeFile(join(runsDir, `cost-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.json`), "garbage");
    const { call, calls } = await start();
    const res = await call("POST", "/runs", { prompt: "x", url: "https://adhoc.test" });
    expect(res.status).toBe(503);
    expect((await res.json()).error).toMatch(/ledger/i);
    expect(calls).toEqual([]);
  });
  it("redacts secrets in the 201 body", async () => {
    const { call } = await start();
    const res = await call("POST", "/runs", { prompt: "log in with hunter2-secret now", project: "shop", env: "prod" });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain("hunter2-secret");
    expect(text).toContain("[redacted]");
  });
});

describe("storageState wiring", () => {
  it("passes the resolved storageState path to provider.acquire", async () => {
    await writeFile(join(projectsDir, ".auth", "shop-uat.json"), "{}");
    const { call, provider } = await start();
    const run = (await (await call("POST", "/runs", { prompt: "x", project: "shop", env: "uat" })).json()) as Run;
    await settled(call, run.id, "passed");
    expect(provider.acquired).toEqual([{ runId: run.id, storageState: join(projectsDir, ".auth", "shop-uat.json") }]);
  });
  it("a missing storageState file fails the run clearly and never acquires a browser", async () => {
    const { call, provider, calls } = await start();
    const run = (await (await call("POST", "/runs", { prompt: "x", project: "shop", env: "uat" })).json()) as Run;
    const done = await settled(call, run.id, "error");
    expect(done.error).toContain('project "shop"');
    expect(done.error).toContain('env "uat"');
    expect(done.error).toContain("shop-uat.json");
    expect(done.error).not.toContain(projectsDir);
    expect(provider.acquired).toEqual([]);
    expect(calls).toEqual([]);
  });
  it.each(["", "   "])("a hand-built env with storageState %j fails closed (no acquire, no runner)", async (ss) => {
    const { call, provider, calls } = await start({
      resolveRequest: async () => ({ envName: "x", env: { baseURL: "https://x.test", kind: "test", readOnly: false, storageState: ss } }),
    });
    const run = (await (await call("POST", "/runs", { prompt: "x", url: "https://x.test" })).json()) as Run;
    const done = await settled(call, run.id, "error");
    expect(done.error).toMatch(/not a readable file/);
    expect(provider.acquired).toEqual([]);
    expect(calls).toEqual([]);
  });
  it("envs without storageState acquire with no storageState", async () => {
    const { call, provider } = await start();
    const run = (await (await call("POST", "/runs", { prompt: "x", project: "shop", env: "prod" })).json()) as Run;
    await settled(call, run.id, "passed");
    expect(provider.acquired[0].storageState).toBeUndefined();
  });
});

describe("queue, cap re-check and stop", () => {
  const blockingRunner = (gates: Map<string, ReturnType<typeof deferred>>, started: string[]): RunnerFn =>
    async (run, _p, _e, emit, signal) => {
      started.push(run.id);
      const g = deferred();
      gates.set(run.id, g);
      await Promise.race([g.promise, new Promise((r) => signal.addEventListener("abort", r, { once: true }))]);
      run.status = "passed";
      emit({ type: "run.status", runId: run.id, status: "passed" });
    };

  it("a queued run fails with the cap message when the cap is reached before it starts", async () => {
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const started: string[] = [];
    let capped = false;
    const ledger = {
      add: async () => {},
      assertUnderCap: async () => {
        if (capped) throw new CapExceededError(20);
      },
    };
    const { call } = await start({ maxConcurrent: 1, runner: blockingRunner(gates, started), ledger });
    const r1 = (await (await call("POST", "/runs", { prompt: "a", url: "https://a.test" })).json()) as Run;
    await waitFor(() => started.includes(r1.id));
    const r2 = (await (await call("POST", "/runs", { prompt: "b", url: "https://b.test" })).json()) as Run;
    expect((await getRun(call, r2.id))?.status).toBe("queued");
    capped = true;
    gates.get(r1.id)!.resolve();
    const done = await settled(call, r2.id, "error");
    expect(done.error).toBe("daily cost cap of $20 reached");
    expect(started).toEqual([r1.id]);
  });

  it("stopping a queued run ends it as failed 'stopped before start'", async () => {
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const started: string[] = [];
    const { call } = await start({ maxConcurrent: 1, runner: blockingRunner(gates, started) });
    const r1 = (await (await call("POST", "/runs", { prompt: "a", url: "https://a.test" })).json()) as Run;
    await waitFor(() => started.includes(r1.id));
    const r2 = (await (await call("POST", "/runs", { prompt: "b", url: "https://b.test" })).json()) as Run;
    expect((await call("POST", `/runs/${r2.id}/stop`)).status).toBe(200);
    const done = await settled(call, r2.id, "failed");
    expect(done.error).toBe("stopped before start");
    expect(started).toEqual([r1.id]);
    gates.get(r1.id)!.resolve();
  });

  it("persists the terminal run to the runs dir", async () => {
    const { call } = await start();
    const run = (await (await call("POST", "/runs", { prompt: "x", url: "https://a.test" })).json()) as Run;
    await settled(call, run.id, "passed");
    const end = Date.now() + 3000;
    let saved: Run | undefined;
    while (!saved && Date.now() < end) {
      saved = await readFile(join(runsDir, `${run.id}.json`), "utf8").then((t) => JSON.parse(t) as Run, () => undefined);
      if (saved?.status !== "passed") saved = undefined;
      if (!saved) await new Promise((r) => setTimeout(r, 10));
    }
    expect(saved?.status).toBe("passed");
  });
});

describe("run persistence and end states", () => {
  it("a failing run-file write does not crash, and the final status still gets written", async () => {
    const writes: { id: string; status: string }[] = [];
    let failFirst = true;
    const writeRun = async (_d: string, id: string, body: string) => {
      if (failFirst) {
        failFirst = false;
        throw new Error("EIO");
      }
      writes.push({ id, status: (JSON.parse(body) as Run).status });
    };
    const rejections: unknown[] = [];
    const onRej = (e: unknown) => rejections.push(e);
    process.on("unhandledRejection", onRej);
    try {
      const { call } = await start({ writeRun });
      const run = (await (await call("POST", "/runs", { prompt: "x", url: "https://a.test" })).json()) as Run;
      await settled(call, run.id, "passed");
      await waitFor(() => writes.some((w) => w.id === run.id && w.status === "passed"));
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRej);
    }
  });

  it("a stream that ends without a result is 'agent ended without a result', not 'run stopped'", async () => {
    const runner: RunnerFn = async () => {}; // returns without any terminal status
    const { call } = await start({ runner });
    const run = (await (await call("POST", "/runs", { prompt: "x", url: "https://a.test" })).json()) as Run;
    const done = await settled(call, run.id, "error");
    expect(done.error).toBe("agent ended without a result");
  });
});

describe("terminal status is never overwritten", () => {
  it("a runner that passes and then throws stays passed", async () => {
    const runner: RunnerFn = async (run, _p, _e, emit) => {
      run.status = "passed";
      emit({ type: "run.status", runId: run.id, status: "passed" });
      throw new Error("late boom");
    };
    const { call } = await start({ runner });
    const run = (await (await call("POST", "/runs", { prompt: "x", url: "https://a.test" })).json()) as Run;
    await settled(call, run.id, "passed");
    await new Promise((r) => setTimeout(r, 50));
    const end = await getRun(call, run.id);
    expect(end?.status).toBe("passed");
    expect(end?.error).toBeUndefined();
  });
  it("a runner that passes after the run timeout fired stays passed", async () => {
    const runner: RunnerFn = async (run, _p, _e, emit, signal) => {
      await new Promise((r) => signal.addEventListener("abort", r, { once: true }));
      run.status = "passed";
      emit({ type: "run.status", runId: run.id, status: "passed" });
    };
    const { call } = await start({ runner, runTimeoutMs: 50 });
    const run = (await (await call("POST", "/runs", { prompt: "x", url: "https://a.test" })).json()) as Run;
    await settled(call, run.id, "passed");
    await new Promise((r) => setTimeout(r, 50));
    expect((await getRun(call, run.id))?.status).toBe("passed");
  });
});

describe("secrets typed into the prompt", () => {
  const SECRET = "hunter2-secret";
  it("are redacted on every sink (disk, GET /runs, WS events, 201) while the agent gets the real prompt", async () => {
    const seen: string[] = [];
    const runner: RunnerFn = async (run, _p, _e, emit) => {
      seen.push(run.prompt);
      run.status = "passed";
      emit({ type: "run.status", runId: run.id, status: "passed" });
    };
    const { call, base } = await start({ runner });
    const messages: string[] = [];
    const ws = new WebSocket(base.replace("http", "ws") + "/ws");
    ws.on("message", (m) => messages.push(String(m)));
    await new Promise((r) => ws.once("open", r));
    const res = await call("POST", "/runs", { prompt: `log in with ${SECRET} now`, project: "shop", env: "prod" });
    const body = await res.text();
    const run = JSON.parse(body) as Run;
    await settled(call, run.id, "passed");
    let file = "";
    await waitFor(() => {
      try {
        file = readFileSync(join(runsDir, `${run.id}.json`), "utf8");
      } catch {
        return undefined;
      }
      return file.includes('"status": "passed"') ? true : undefined;
    });
    const list = await (await call("GET", "/runs")).text();
    ws.close();
    expect(seen).toEqual([`log in with ${SECRET} now`]);
    for (const text of [body, file, list, messages.join("\n")]) {
      expect(text).not.toContain(SECRET);
      expect(text).toContain("log in with [redacted] now");
    }
  });
  it("a secret shorter than 4 chars is not redacted (by design)", async () => {
    await writeFile(
      join(projectsDir, "tiny.json"),
      JSON.stringify({ name: "tiny", credentials: { PW: "TINY_VAR" }, envs: { t: { baseURL: "https://t.test", kind: "test" } } }),
    );
    const { call } = await start({ env: { TINY_VAR: "abc" } });
    const res = await call("POST", "/runs", { prompt: "type abc", project: "tiny", env: "t" });
    expect(((await res.json()) as Run).prompt).toBe("type abc");
  });
});

describe("memory bound", () => {
  it("keeps only the most recent finished runs in memory; all stay on disk", async () => {
    const { call, app } = await start({ maxRetainedRuns: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const run = (await (await call("POST", "/runs", { prompt: "x", url: "https://a.test" })).json()) as Run;
      ids.push(run.id);
      await settled(call, run.id, "passed");
      await waitFor(() => readFile(join(runsDir, `${run.id}.json`), "utf8").then((t) => (JSON.parse(t) as Run).status === "passed", () => false));
      await new Promise((r) => setTimeout(r, 5)); // distinct createdAt
    }
    await waitFor(() => app.runs.size <= 2);
    expect([...app.runs.keys()].sort()).toEqual(ids.slice(2).sort());
    const listed = (await (await call("GET", "/runs")).json()) as Run[];
    expect(listed.map((r) => r.id).sort()).toEqual(ids.slice(2).sort());
  });
  it("never evicts a run that is still running", async () => {
    const gates = new Map<string, ReturnType<typeof deferred>>();
    const runner: RunnerFn = async (run, _p, _e, emit) => {
      if (run.prompt === "hold") {
        const g = deferred();
        gates.set(run.id, g);
        await g.promise;
      }
      run.status = "passed";
      emit({ type: "run.status", runId: run.id, status: "passed" });
    };
    const { call, app } = await start({ maxRetainedRuns: 1, runner });
    const held = (await (await call("POST", "/runs", { prompt: "hold", url: "https://a.test" })).json()) as Run;
    await waitFor(() => gates.has(held.id));
    for (let i = 0; i < 3; i++) {
      const r = (await (await call("POST", "/runs", { prompt: "x", url: "https://a.test" })).json()) as Run;
      await settled(call, r.id, "passed");
      await new Promise((r) => setTimeout(r, 5));
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(app.runs.has(held.id)).toBe(true);
    gates.get(held.id)!.resolve();
  });
});

describe("startRun shutdown race", () => {
  it("a shutdown that begins while the request is being resolved yields 503 and no run", async () => {
    const gate = deferred();
    let entered!: () => void;
    const inResolve = new Promise<void>((r) => (entered = r));
    const { call, app, calls } = await start({
      resolveRequest: async (...a) => {
        entered();
        await gate.promise;
        return (await import("./resolveRequest.js")).resolveRequest(...a);
      },
    });
    const pending = call("POST", "/runs", { prompt: "x", url: "https://a.test" });
    await inResolve;
    const down = app.shutdown();
    gate.resolve();
    const res = await pending;
    expect(res.status).toBe(503);
    await down;
    expect(app.runs.size).toBe(0);
    expect(calls).toEqual([]);
  });
});

describe("graceful shutdown", () => {
  it("returns 503 for new runs once shutting down and ends in-flight runs", async () => {
    const started: string[] = [];
    const runner: RunnerFn = async (run, _p, _e, _emit, signal) => {
      started.push(run.id);
      await new Promise((r) => signal.addEventListener("abort", r, { once: true }));
    };
    const { call, app, provider } = await start({ runner });
    const r1 = (await (await call("POST", "/runs", { prompt: "a", url: "https://a.test" })).json()) as Run;
    await waitFor(() => started.includes(r1.id));
    const down = app.shutdown();
    const res = await call("POST", "/runs", { prompt: "b", url: "https://b.test" });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "shutting down" });
    await down;
    expect(provider.released).toBe(1);
    const saved = JSON.parse(await readFile(join(runsDir, `${r1.id}.json`), "utf8")) as Run;
    expect(saved.status).toBe("error");
    expect(saved.error).toBe("run stopped");
  });
});

describe("approve/reject route", () => {
  it("404 when nothing is pending, 400 for a bad index", async () => {
    const { call } = await start();
    expect((await call("POST", "/runs/abc/steps/1/approve")).status).toBe(404);
    expect((await call("POST", "/runs/abc/steps/0/approve")).status).toBe(400);
  });
});

describe("auth on: every route requires the shared secret", () => {
  const SECRET = "s3cret-s3cret-s3cret";
  const startAuth = () =>
    start({ identity: loadIdentityConfig({ AUTH_ENABLED: "true", AGENT_SHARED_SECRET: SECRET }) });

  it("has a route table to iterate", () => {
    expect(routes.length).toBeGreaterThanOrEqual(7);
  });

  it.each(routes.map((r) => [r.method, r.example] as const))("%s %s -> 401 without the secret", async (method, example) => {
    const { call } = await startAuth();
    const res = await call(method, example);
    expect(res.status).toBe(401);
    const wrong = await call(method, example, {}, { "x-workbench-secret": "nope", "x-workbench-user": "u" });
    expect(wrong.status).toBe(401);
  });

  it("unknown paths are 401 too (no unauthenticated route probing)", async () => {
    const { call } = await startAuth();
    expect((await call("GET", "/definitely-not-a-route")).status).toBe(401);
    expect((await call("POST", "/definitely-not-a-route")).status).toBe(401);
  });

  it("with the secret and a user, routes work", async () => {
    const { call } = await startAuth();
    const h = { "x-workbench-secret": SECRET, "x-workbench-user": "alice" };
    expect((await call("GET", "/projects", undefined, h)).status).toBe(200);
    expect((await call("GET", "/health", undefined, h)).status).toBe(200);
  });
});
