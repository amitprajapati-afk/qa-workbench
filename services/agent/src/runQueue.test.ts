import { describe, it, expect } from "vitest";
import { RunQueue } from "./runQueue.js";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("RunQueue", () => {
  it("runs up to max tasks concurrently and queues the rest in order", async () => {
    const q = new RunQueue(2);
    const started: string[] = [];
    const gates = { a: deferred(), b: deferred(), c: deferred(), d: deferred() };
    const mk = (name: keyof typeof gates) =>
      q.run(
        async () => {
          started.push(name);
          await gates[name].promise;
        },
        { signal: new AbortController().signal },
      );
    const ps = [mk("a"), mk("b"), mk("c"), mk("d")];
    await tick();
    expect(started).toEqual(["a", "b"]);
    gates.a.resolve();
    await tick();
    expect(started).toEqual(["a", "b", "c"]);
    gates.b.resolve();
    await tick();
    expect(started).toEqual(["a", "b", "c", "d"]);
    gates.c.resolve();
    gates.d.resolve();
    await Promise.all(ps);
  });

  it("onQueued reports 1-based position", async () => {
    const q = new RunQueue(1);
    const gate = deferred();
    const positions: number[] = [];
    const sig = new AbortController().signal;
    const first = q.run(() => gate.promise, { signal: sig, onQueued: (p) => positions.push(p) });
    const second = q.run(async () => {}, { signal: sig, onQueued: (p) => positions.push(p) });
    const third = q.run(async () => {}, { signal: sig, onQueued: (p) => positions.push(p) });
    await tick();
    expect(positions).toEqual([1, 2]);
    gate.resolve();
    await Promise.all([first, second, third]);
  });

  it("a queued task aborted before start rejects with AbortError, never calls its task, and does not block later tasks", async () => {
    const q = new RunQueue(1);
    const gate = deferred();
    const first = q.run(() => gate.promise, { signal: new AbortController().signal });
    const ac = new AbortController();
    let called = false;
    const second = q.run(
      async () => {
        called = true;
      },
      { signal: ac.signal },
    );
    let thirdRan = false;
    const third = q.run(
      async () => {
        thirdRan = true;
      },
      { signal: new AbortController().signal },
    );
    await tick();
    ac.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    gate.resolve();
    await Promise.all([first, third]);
    expect(called).toBe(false);
    expect(thirdRan).toBe(true);
  });

  it("rejects immediately when already aborted", async () => {
    const q = new RunQueue(1);
    const ac = new AbortController();
    ac.abort();
    let called = false;
    await expect(
      q.run(async () => void (called = true), { signal: ac.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(called).toBe(false);
  });

  it("a task that throws frees its slot", async () => {
    const q = new RunQueue(1);
    const sig = new AbortController().signal;
    const bad = q.run(async () => {
      throw new Error("boom");
    }, { signal: sig });
    const good = q.run(async () => "ok", { signal: sig });
    await expect(bad).rejects.toThrow("boom");
    await expect(good).resolves.toBe("ok");
  });
});

describe("RunQueue abort at slot handoff", () => {
  it("a waiter aborted right as it receives the slot does not run, and the slot is passed on", async () => {
    const q = new RunQueue(1);
    const live = new AbortController();
    let release!: () => void;
    const first = q.run(() => new Promise<void>((r) => (release = r)), { signal: live.signal });
    // Fake signal: the abort lands exactly when the queue detaches its listener (the handoff).
    const state = { aborted: false };
    const fake = {
      get aborted() { return state.aborted; },
      addEventListener: () => {},
      removeEventListener: () => { state.aborted = true; },
    } as unknown as AbortSignal;
    const ran: string[] = [];
    const second = q.run(async () => void ran.push("second"), { signal: fake });
    const third = q.run(async () => void ran.push("third"), { signal: live.signal });
    release();
    await first;
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
    await third;
    expect(ran).toEqual(["third"]);
  });
});
