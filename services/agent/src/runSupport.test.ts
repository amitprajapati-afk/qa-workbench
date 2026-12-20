import { describe, it, expect } from "vitest";
import type { BrowserLease, BrowserProvider } from "./browser/provider.js";
import { RunTracker, abortable, onceRelease, withLeasedBrowser, withTimeout } from "./runSupport.js";

const never = () => new Promise<never>(() => {});
const tick = (ms = 5) => new Promise<void>((r) => setTimeout(r, ms));

function fakeLease(onRelease: () => Promise<void> = async () => {}): BrowserLease & { calls: number } {
  const l = { runId: "r", cdpEndpoint: "http://x", calls: 0, release: async () => (l.calls++, onRelease()) };
  return l;
}

describe("withTimeout", () => {
  it("rejects when the promise hangs", async () => {
    await expect(withTimeout(never(), 20, "x")).rejects.toThrow("x timed out");
  });
  it("passes through the result", async () => {
    await expect(withTimeout(Promise.resolve(1), 20)).resolves.toBe(1);
  });
});

describe("onceRelease", () => {
  it("runs the underlying release once for concurrent callers", async () => {
    const l = fakeLease(() => tick());
    const w = onceRelease(l);
    await Promise.all([w.release(), w.release()]);
    await w.release();
    expect(l.calls).toBe(1);
  });
});

describe("abortable", () => {
  it("rejects on abort and hands a late value to onLate", async () => {
    const ac = new AbortController();
    let resolve!: (v: number) => void;
    const p = new Promise<number>((r) => (resolve = r));
    const late: number[] = [];
    const a = abortable(p, ac.signal, (v) => late.push(v));
    ac.abort();
    await expect(a).rejects.toMatchObject({ name: "AbortError" });
    resolve(7);
    await tick();
    expect(late).toEqual([7]);
  });
});

describe("RunTracker", () => {
  it("settled waits for tracked runs, bounded by timeout", async () => {
    const t = new RunTracker();
    t.track(tick(20));
    expect(t.size).toBe(1);
    await t.settled(500);
    expect(t.size).toBe(0);
    t.track(never());
    const start = Date.now();
    await t.settled(30);
    expect(Date.now() - start).toBeLessThan(300);
  });
});

describe("withLeasedBrowser", () => {
  const mk = (lease: BrowserLease | Promise<BrowserLease>): BrowserProvider => ({ acquire: async () => lease });

  it("releases the lease even if screencast stop hangs, and frees the set", async () => {
    const lease = fakeLease();
    const leases = new Set<BrowserLease>();
    const cast = { start: async () => {}, stop: never };
    await withLeasedBrowser(
      { provider: mk(lease), runId: "r", signal: new AbortController().signal, leases, makeCast: () => cast, cleanupTimeoutMs: 20 },
      async () => {},
    );
    expect(lease.calls).toBe(1);
    expect(leases.size).toBe(0);
  });

  it("releases when cast.start or the body throws", async () => {
    for (const mode of ["start", "body"]) {
      const lease = fakeLease();
      const cast = { start: async () => { if (mode === "start") throw new Error("boom"); }, stop: async () => {} };
      await expect(
        withLeasedBrowser(
          { provider: mk(lease), runId: "r", signal: new AbortController().signal, leases: new Set(), makeCast: () => cast, cleanupTimeoutMs: 20 },
          async () => { throw new Error("boom"); },
        ),
      ).rejects.toThrow("boom");
      expect(lease.calls).toBe(1);
    }
  });

  it("abort interrupts a hung acquire and releases the lease if it resolves later", async () => {
    const lease = fakeLease();
    let resolve!: (l: BrowserLease) => void;
    const provider: BrowserProvider = { acquire: () => new Promise((r) => (resolve = r)) };
    const ac = new AbortController();
    const p = withLeasedBrowser(
      { provider, runId: "r", signal: ac.signal, leases: new Set(), makeCast: () => ({ start: async () => {}, stop: async () => {} }), cleanupTimeoutMs: 20 },
      async () => {},
    );
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    resolve(lease);
    await tick();
    expect(lease.calls).toBe(1);
  });

  it("abort interrupts a hung cast.start and still cleans up", async () => {
    const lease = fakeLease();
    let stopped = false;
    const ac = new AbortController();
    const p = withLeasedBrowser(
      { provider: mk(lease), runId: "r", signal: ac.signal, leases: new Set(), makeCast: () => ({ start: never, stop: async () => void (stopped = true) }), cleanupTimeoutMs: 20 },
      async () => {},
    );
    await tick();
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(stopped).toBe(true);
    expect(lease.calls).toBe(1);
  });

  it("a hung lease release does not hang the run", async () => {
    const lease = fakeLease(never);
    await withLeasedBrowser(
      { provider: mk(lease), runId: "r", signal: new AbortController().signal, leases: new Set(), makeCast: () => ({ start: async () => {}, stop: async () => {} }), cleanupTimeoutMs: 20 },
      async () => {},
    );
    expect(lease.calls).toBe(1);
  });
});
