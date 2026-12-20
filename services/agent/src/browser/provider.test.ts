import { describe, it, expect, afterEach, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm, chmod } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { LocalChromiumProvider, type LocalBrowserLease } from "./provider.js";

const provider = new LocalChromiumProvider();
const leases: LocalBrowserLease[] = [];
const acquire = async (id: string, opts?: { storageState?: string }) => {
  const l = (await provider.acquire(id, opts)) as LocalBrowserLease;
  leases.push(l);
  return l;
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(async () => {
  await Promise.all(leases.splice(0).map((l) => l.release()));
});
const cleanup: Array<() => Promise<void>> = [];
afterAll(async () => {
  for (const c of cleanup) await c();
});

describe("LocalChromiumProvider", () => {
  it("acquire returns a reachable cdpEndpoint", async () => {
    const lease = await acquire("r1");
    const res = await fetch(`${lease.cdpEndpoint}/json/version`);
    expect(res.status).toBe(200);
  }, 30_000);

  it("two leases use different ports and different profile dirs", async () => {
    const [a, b] = await Promise.all([acquire("a"), acquire("b")]);
    expect(a.cdpEndpoint).not.toBe(b.cdpEndpoint);
    expect(a.profileDir).not.toBe(b.profileDir);
  }, 30_000);

  it("release kills the process and removes the temp profile dir", async () => {
    const lease = await acquire("r2");
    expect(alive(lease.pid)).toBe(true);
    expect(existsSync(lease.profileDir)).toBe(true);
    await lease.release();
    expect(alive(lease.pid)).toBe(false);
    expect(existsSync(lease.profileDir)).toBe(false);
  }, 30_000);

  it("release is idempotent, and safe if the browser already died", async () => {
    const lease = await acquire("r3");
    await lease.release();
    await expect(lease.release()).resolves.toBeUndefined();
    const l2 = await acquire("r4");
    process.kill(l2.pid, "SIGKILL");
    await expect(l2.release()).resolves.toBeUndefined();
    expect(existsSync(l2.profileDir)).toBe(false);
  }, 30_000);

  const profiles = () => readdirSync(tmpdir()).filter((n) => n.startsWith("qa-wb-")).sort();
  const procs = () => {
    try {
      return execFileSync("pgrep", ["-f", "qa-wb-"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };

  it("startup that exceeds the readiness timeout kills the child and removes the profile", async () => {
    const dir = await mkdtemp(join(tmpdir(), "fakechrome-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const exe = join(dir, "fake.mjs");
    await writeFile(exe, "#!/usr/bin/env node\nsetTimeout(() => {}, 60000);\n");
    await chmod(exe, 0o755);
    const beforeProfiles = profiles();
    const beforeProcs = procs();
    const bad = new LocalChromiumProvider({ executablePath: exe, startupTimeoutMs: 800 });
    await expect(bad.acquire("slow")).rejects.toThrow(/not ready.*timeout/);
    expect(profiles()).toEqual(beforeProfiles);
    expect(procs()).toEqual(beforeProcs);
  }, 30_000);

  it("a child that exits during startup is reported and cleaned up", async () => {
    const beforeProfiles = profiles();
    const bad = new LocalChromiumProvider({ executablePath: "/bin/sleep", startupTimeoutMs: 5000 });
    await expect(bad.acquire("dead")).rejects.toThrow(/exited during startup/);
    expect(profiles()).toEqual(beforeProfiles);
  }, 30_000);

  it("a hanging storageState step times out and cleans up the browser and profile", async () => {
    // Server accepts connections but never answers, so page.goto hangs.
    const hang: Server = createServer(() => {});
    await new Promise<void>((r) => hang.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise((r) => (hang.closeAllConnections(), hang.close(() => r()))));
    const port = (hang.address() as { port: number }).port;
    const dir = await mkdtemp(join(tmpdir(), "ss-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "state.json");
    await writeFile(
      file,
      JSON.stringify({ cookies: [], origins: [{ origin: `http://127.0.0.1:${port}`, localStorage: [{ name: "k", value: "v" }] }] }),
    );
    const beforeProfiles = profiles();
    const beforeProcs = procs();
    const p = new LocalChromiumProvider({ startupTimeoutMs: 4000 });
    await expect(p.acquire("hang", { storageState: file })).rejects.toThrow(/timed out/);
    expect(profiles()).toEqual(beforeProfiles);
    expect(procs()).toEqual(beforeProcs);
  }, 30_000);

  it("acquire with storageState persists localStorage for a fresh CDP client", async () => {
    const server: Server = createServer((_req, res) => {
      res.setHeader("content-type", "text/html");
      res.end("<html><body>ok</body></html>");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise((r) => server.close(() => r())));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const dir = await mkdtemp(join(tmpdir(), "ss-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "state.json");
    await writeFile(file, JSON.stringify({ cookies: [], origins: [{ origin, localStorage: [{ name: "token", value: "xyz" }] }] }));
    const lease = await acquire("ls", { storageState: file });
    const browser = await chromium.connectOverCDP(lease.cdpEndpoint);
    try {
      const page = await browser.contexts()[0].newPage();
      await page.goto(origin);
      expect(await page.evaluate(() => localStorage.getItem("token"))).toBe("xyz");
    } finally {
      await browser.close().catch(() => {});
    }
  }, 30_000);

  it("acquire with storageState applies its cookies", async () => {
    const server: Server = createServer((req, res) => {
      res.setHeader("content-type", "text/plain");
      res.end(String(req.headers.cookie ?? ""));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise((r) => server.close(() => r())));
    const port = (server.address() as { port: number }).port;
    const dir = await mkdtemp(join(tmpdir(), "ss-"));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, "state.json");
    await writeFile(
      file,
      JSON.stringify({
        cookies: [
          { name: "sid", value: "abc123", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: false, secure: false, sameSite: "Lax" },
        ],
        origins: [],
      }),
    );
    const lease = await acquire("ss", { storageState: file });
    const browser = await chromium.connectOverCDP(lease.cdpEndpoint);
    try {
      const context = browser.contexts()[0];
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${port}/`);
      expect(await page.textContent("body")).toContain("sid=abc123");
    } finally {
      await browser.close().catch(() => {});
    }
  }, 30_000);
});
