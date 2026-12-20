import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

export interface BrowserLease {
  runId: string;
  cdpEndpoint: string;
  release(): Promise<void>;
}

export interface BrowserProvider {
  acquire(runId: string, opts?: { storageState?: string }): Promise<BrowserLease>;
}

/** Lease of a local Chromium; pid/profileDir exposed for diagnostics and tests. */
export interface LocalBrowserLease extends BrowserLease {
  pid: number;
  profileDir: string;
}

export interface LocalChromiumOptions {
  executablePath?: string;
  headless?: boolean;
  startupTimeoutMs?: number;
}

/** Chromium launch args. Mock keychain + basic password store prevent macOS keychain pop-ups. */
export function buildChromiumArgs(o: { port: number; profileDir: string; headless: boolean }): string[] {
  return [
    `--remote-debugging-port=${o.port}`,
    `--user-data-dir=${o.profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--use-mock-keychain",
    "--password-store=basic",
    "--window-size=1366,850",
    ...(o.headless ? ["--headless=new"] : []),
  ];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function hasExited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function killChild(child: ChildProcess): Promise<void> {
  if (hasExited(child)) return;
  const exited = new Promise<void>((r) => child.once("exit", () => r()));
  try {
    child.kill("SIGTERM");
  } catch {
    /* already gone */
  }
  const timer = new Promise<"timeout">((r) => setTimeout(() => r("timeout"), 3000));
  if ((await Promise.race([exited, timer])) === "timeout") {
    try {
      child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    await exited;
  }
}

interface StorageState {
  cookies?: Parameters<import("playwright-core").BrowserContext["addCookies"]>[0];
  origins?: Array<{ origin: string; localStorage?: Array<{ name: string; value: string }> }>;
}

async function applyStorageState(endpoint: string, file: string, budgetMs: number): Promise<void> {
  const state = JSON.parse(await readFile(file, "utf8")) as StorageState;
  const work = (async () => {
    const browser = await chromium.connectOverCDP(endpoint, { timeout: budgetMs });
    try {
      const context = browser.contexts()[0] ?? (await browser.newContext());
      if (state.cookies?.length) await context.addCookies(state.cookies);
      // localStorage must live in the browser profile itself: init scripts die with this CDP client.
      for (const o of state.origins ?? []) {
        if (!o.localStorage?.length) continue;
        const page = await context.newPage();
        try {
          await page.goto(o.origin, { waitUntil: "domcontentloaded", timeout: budgetMs });
          await page.evaluate((items) => {
            for (const { name, value } of items) localStorage.setItem(name, value);
          }, o.localStorage);
        } finally {
          await page.close().catch(() => {});
        }
      }
    } finally {
      // Disconnects the CDP client only; the browser process keeps running.
      await browser.close().catch(() => {});
    }
  })();
  work.catch(() => {}); // a late rejection after timeout must not be unhandled
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`applying storageState timed out after ${budgetMs}ms`)), budgetMs);
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export class LocalChromiumProvider implements BrowserProvider {
  constructor(private readonly opts: LocalChromiumOptions = {}) {}

  async acquire(runId: string, opts: { storageState?: string } = {}): Promise<LocalBrowserLease> {
    const port = await freePort();
    const profileDir = await mkdtemp(join(tmpdir(), "qa-wb-"));
    const headless = this.opts.headless ?? true;
    const args = buildChromiumArgs({ port, profileDir, headless });
    const child = spawn(this.opts.executablePath ?? chromium.executablePath(), args, {
      detached: false,
      stdio: "ignore",
    });
    let spawnError: Error | undefined;
    child.once("error", (e) => (spawnError = e));

    const cdpEndpoint = `http://127.0.0.1:${port}`;
    let released: Promise<void> | undefined;
    const release = () =>
      (released ??= (async () => {
        await killChild(child);
        await rm(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      })());

    try {
      const deadline = Date.now() + (this.opts.startupTimeoutMs ?? 10_000);
      for (;;) {
        if (spawnError) throw spawnError;
        if (hasExited(child)) throw new Error(`Chromium exited during startup (code ${child.exitCode})`);
        try {
          const res = await fetch(`${cdpEndpoint}/json/version`);
          if (res.ok) break;
        } catch {
          /* not ready yet */
        }
        if (Date.now() > deadline) throw new Error(`Chromium not ready on port ${port} within timeout`);
        await sleep(100);
      }
      if (opts.storageState) {
        await applyStorageState(cdpEndpoint, opts.storageState, Math.max(1000, deadline - Date.now()));
      }
    } catch (e) {
      await release();
      throw e;
    }

    return { runId, cdpEndpoint, pid: child.pid!, profileDir, release };
  }
}
