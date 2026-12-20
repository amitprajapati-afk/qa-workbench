import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CostLedger, CapExceededError, recordRunCost } from "./cost.js";
import type { Run, WorkbenchEvent } from "./types.js";

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), "cost-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("CostLedger", () => {
  it("todayTotal is 0 with no file", async () => {
    expect(await new CostLedger(dir, 10).todayTotal()).toBe(0);
  });
  it("add accumulates and persists across instances", async () => {
    const a = new CostLedger(dir, 10);
    await a.add(1.25);
    await a.add(0.5);
    expect(await new CostLedger(dir, 10).todayTotal()).toBeCloseTo(1.75);
  });
  it("uses cost-YYYY-MM-DD.json with local date", async () => {
    const now = () => new Date(2026, 0, 5, 23, 59);
    await new CostLedger(dir, 10, now).add(1);
    expect(await readdir(dir)).toEqual(["cost-2026-01-05.json"]);
  });
  it("assertUnderCap passes below cap, throws CapExceededError at total >= cap", async () => {
    const l = new CostLedger(dir, 2);
    await l.add(1.99);
    await expect(l.assertUnderCap()).resolves.toBeUndefined();
    await l.add(0.01);
    await expect(l.assertUnderCap()).rejects.toBeInstanceOf(CapExceededError);
  });
  it("cap of 0 blocks everything", async () => {
    await expect(new CostLedger(dir, 0).assertUnderCap()).rejects.toBeInstanceOf(CapExceededError);
  });
  it("a new day starts at 0", async () => {
    let d = new Date(2026, 0, 5, 12);
    const l = new CostLedger(dir, 10, () => d);
    await l.add(5);
    d = new Date(2026, 0, 6, 0, 1);
    expect(await l.todayTotal()).toBe(0);
  });
  it("concurrent add calls do not lose updates", async () => {
    const l = new CostLedger(dir, 100);
    await Promise.all(Array.from({ length: 50 }, () => l.add(0.01)));
    expect(await l.todayTotal()).toBeCloseTo(0.5);
  });
  it("a failed add does not wedge later adds", async () => {
    await writeFile(path.join(dir, "file.txt"), "x");
    const l = new CostLedger(path.join(dir, "file.txt", "nope"), 10);
    await expect(l.add(1)).rejects.toBeDefined();
    await expect(l.add(1)).rejects.toBeDefined(); // still runs (and fails), not hung
  });
});

describe("recordRunCost", () => {
  const mk = () => ({ id: "r1" }) as Run;
  it("sets costUsd, emits run.cost and adds to the ledger", async () => {
    const run = mk();
    const events: WorkbenchEvent[] = [];
    const added: number[] = [];
    await recordRunCost(run, { type: "result", total_cost_usd: 0.42 }, { add: async (n) => void added.push(n) }, (e) => events.push(e));
    expect(run.costUsd).toBe(0.42);
    expect(events).toEqual([{ type: "run.cost", runId: "r1", costUsd: 0.42 }]);
    expect(added).toEqual([0.42]);
  });
  it("ignores missing / invalid / negative cost", async () => {
    for (const m of [{}, { total_cost_usd: "x" }, { total_cost_usd: NaN }, { total_cost_usd: -1 }]) {
      const run = mk();
      const events: WorkbenchEvent[] = [];
      await recordRunCost(run, m, { add: async () => { throw new Error("no"); } }, (e) => events.push(e));
      expect(run.costUsd).toBeUndefined();
      expect(events).toEqual([]);
    }
  });
  it("a ledger failure does not throw", async () => {
    const run = mk();
    await expect(
      recordRunCost(run, { total_cost_usd: 1 }, { add: async () => { throw new Error("disk"); } }, () => {}),
    ).resolves.toBeUndefined();
    expect(run.costUsd).toBe(1);
  });
});
