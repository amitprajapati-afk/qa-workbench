import { describe, it, expect, afterEach, afterAll } from "vitest";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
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

  it("a failed startup kills the child and removes the profile", async () => {
    const bad = new LocalChromiumProvider({ executablePath: "/bin/sleep", startupTimeoutMs: 500 });
    const before = (await import("node:fs")).readdirSync(tmpdir()).filter((n) => n.startsWith("qa-wb-"));
    await expect(bad.acquire("bad")).rejects.toThrow();
    const after = (await import("node:fs")).readdirSync(tmpdir()).filter((n) => n.startsWith("qa-wb-"));
    expect(after.sort()).toEqual(before.sort());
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
