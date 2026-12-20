import { describe, it, expect } from "vitest";
import { mkdtemp, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SerialWriter, writeRunFileAtomic } from "./persistQueue.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("SerialWriter", () => {
  it("preserves per-key order even when earlier writes are slower; never overlaps", async () => {
    const log: string[] = [];
    let active = 0;
    let maxActive = 0;
    const w = new SerialWriter(async (k, body) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await sleep(body === "1" ? 30 : 1);
      log.push(`${k}:${body}`);
      active--;
    });
    const ps = [w.enqueue("a", "1"), w.enqueue("a", "2"), w.enqueue("a", "3")];
    await Promise.all(ps);
    expect(log).toEqual(["a:1", "a:2", "a:3"]);
    expect(maxActive).toBe(1);
  });
  it("different keys do not block each other", async () => {
    const log: string[] = [];
    const w = new SerialWriter(async (k) => {
      if (k === "slow") await sleep(40);
      log.push(k);
    });
    const slow = w.enqueue("slow", "x");
    await w.enqueue("fast", "x");
    expect(log).toEqual(["fast"]);
    await slow;
  });
  it("a failing write does not reject, is reported, and later writes still happen", async () => {
    const written: string[] = [];
    const errors: string[] = [];
    const w = new SerialWriter(
      async (_k, body) => {
        if (body === "bad") throw new Error("disk full");
        written.push(body);
      },
      (k, e) => errors.push(`${k}:${(e as Error).message}`),
    );
    const results = await Promise.allSettled([w.enqueue("a", "1"), w.enqueue("a", "bad"), w.enqueue("a", "2")]);
    expect(results.every((r) => r.status === "fulfilled")).toBe(true);
    expect(written).toEqual(["1", "2"]);
    expect(errors).toEqual(["a:disk full"]);
  });
  it("a throwing onError does not break the chain", async () => {
    const w = new SerialWriter(async () => { throw new Error("x"); }, () => { throw new Error("log failed"); });
    await expect(w.enqueue("a", "1")).resolves.toBeUndefined();
  });
  it("the final enqueue (and drain) waits for pending writes", async () => {
    const done: string[] = [];
    const w = new SerialWriter(async (_k, body) => {
      await sleep(20);
      done.push(body);
    });
    void w.enqueue("a", "1");
    void w.enqueue("a", "2");
    const drained = w.drain("a");
    await w.enqueue("a", "final");
    await drained;
    expect(done).toEqual(["1", "2", "final"]);
  });
});

describe("writeRunFileAtomic", () => {
  it("writes <id>.json and leaves no temp file", async () => {
    const dir = path.join(await mkdtemp(path.join(tmpdir(), "runs-")), "nested");
    await writeRunFileAtomic(dir, "abc", '{"a":1}');
    await writeRunFileAtomic(dir, "abc", '{"a":2}');
    expect(await readFile(path.join(dir, "abc.json"), "utf8")).toBe('{"a":2}');
    expect(await readdir(dir)).toEqual(["abc.json"]);
  });
});
