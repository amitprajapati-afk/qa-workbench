import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, rm, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { CostLedger, CapExceededError, LedgerCorruptError, recordRunCost, capReachedMessage, estimateCostUsd, RunCostTracker } from "./cost.js";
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

describe("CostLedger hardening", () => {
  it("add rejects NaN, Infinity and negative amounts and leaves the file untouched", async () => {
    const l = new CostLedger(dir, 10);
    await l.add(1);
    for (const bad of [NaN, Infinity, -1]) await expect(l.add(bad)).rejects.toThrow(/invalid cost/);
    expect(await l.todayTotal()).toBe(1);
  });
  it("a corrupt (non-JSON) ledger file fails closed with LedgerCorruptError", async () => {
    const l = new CostLedger(dir, 10, () => new Date(2026, 0, 5));
    await writeFile(path.join(dir, "cost-2026-01-05.json"), "{not json");
    await expect(l.assertUnderCap()).rejects.toBeInstanceOf(LedgerCorruptError);
    await expect(l.add(1)).rejects.toBeInstanceOf(LedgerCorruptError);
  });
  it("valid JSON with a bad totalUsd fails closed instead of resetting to 0", async () => {
    const l = new CostLedger(dir, 10, () => new Date(2026, 0, 5));
    for (const body of ['{"totalUsd":"5"}', '{"totalUsd":-3}', "{}", "null", '{"totalUsd":null}']) {
      await writeFile(path.join(dir, "cost-2026-01-05.json"), body);
      await expect(l.assertUnderCap()).rejects.toBeInstanceOf(LedgerCorruptError);
    }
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

describe("capReachedMessage", () => {
  it("undefined under cap, message at cap, rethrows other errors", async () => {
    const l = new CostLedger(dir, 1);
    expect(await capReachedMessage(l)).toBeUndefined();
    await l.add(1);
    expect(await capReachedMessage(l)).toBe("daily cost cap of $1 reached");
    await expect(capReachedMessage({ assertUnderCap: async () => { throw new Error("io"); } })).rejects.toThrow("io");
  });
});

describe("RunCostTracker", () => {
  const rates = { inputPerMTok: 3, outputPerMTok: 15 };
  const setup = () => {
    const run = { id: "r1" } as Run;
    const events: WorkbenchEvent[] = [];
    const added: number[] = [];
    const t = new RunCostTracker(run, rates, { add: async (n) => void added.push(n) }, (e) => events.push(e));
    return { run, events, added, t };
  };
  it("estimate: sums input/output and prices cache at 10% / 125%", () => {
    expect(estimateCostUsd({ input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheCreate: 0 }, rates)).toBeCloseTo(18);
    expect(estimateCostUsd({ input: 0, output: 0, cacheRead: 1_000_000, cacheCreate: 1_000_000 }, rates)).toBeCloseTo(0.3 + 3.75);
  });
  it("no usage -> nothing recorded", async () => {
    const { run, events, added, t } = setup();
    await t.finish();
    expect(added).toEqual([]);
    expect(events).toEqual([]);
    expect(run.costUsd).toBeUndefined();
  });
  it("abort path records the summed estimate exactly once, flagged estimated", async () => {
    const { run, events, added, t } = setup();
    t.addUsage({ input_tokens: 500_000, output_tokens: 100_000 });
    t.addUsage({ input_tokens: 500_000, output_tokens: 100_000, cache_read_input_tokens: 1_000_000 });
    await t.finish();
    await t.finish();
    expect(added).toHaveLength(1);
    expect(added[0]).toBeCloseTo(6.3, 5); // 1M in*3 + 0.2M out*15 + 1M cacheRead*0.3
    expect(run.costEstimated).toBe(true);
    expect(run.costUsd).toBeCloseTo(added[0]);
    expect(events).toEqual([{ type: "run.cost", runId: "r1", costUsd: run.costUsd }]);
  });
  it("result seen records the SDK cost exactly once and no estimate", async () => {
    const { run, added, t } = setup();
    t.addUsage({ input_tokens: 1_000_000 });
    await t.onResult({ type: "result", total_cost_usd: 0.5 });
    await t.onResult({ type: "result", total_cost_usd: 0.5 });
    await t.finish();
    expect(added).toEqual([0.5]);
    expect(run.costEstimated).toBeUndefined();
  });
  it("result with total_cost_usd 0 is recorded as 0 and suppresses the estimate", async () => {
    const { run, added, t } = setup();
    t.addUsage({ output_tokens: 1_000_000 });
    await t.onResult({ type: "result", total_cost_usd: 0 });
    await t.finish();
    expect(run.costUsd).toBe(0);
    expect(added).toEqual([0]);
    expect(run.costEstimated).toBeUndefined();
  });
  it("usage from assistant messages sharing a message id is counted once (latest wins)", async () => {
    const { added, t } = setup();
    t.addUsage({ input_tokens: 100, output_tokens: 1 }, "msg_1");
    t.addUsage({ input_tokens: 100, output_tokens: 1_000_000 }, "msg_1");
    t.addUsage({ input_tokens: 100, output_tokens: 1_000_000 }, "msg_1");
    t.addUsage({ output_tokens: 1_000_000 }, "msg_2");
    t.addUsage({ output_tokens: 1_000_000 }); // no id: always counted
    await t.finish();
    expect(added[0]).toBeCloseTo(45 + 100 / 1_000_000 * 3, 6);
  });
  it("result without a valid cost falls back to the estimate", async () => {
    const { added, t } = setup();
    t.addUsage({ output_tokens: 1_000_000 });
    await t.onResult({ type: "result" });
    await t.finish();
    expect(added).toEqual([15]);
  });
  it("NaN / negative / non-number token counts are ignored", async () => {
    const { added, t } = setup();
    t.addUsage({ input_tokens: NaN, output_tokens: -5, cache_read_input_tokens: "x", cache_creation_input_tokens: Infinity });
    t.addUsage(undefined);
    await t.finish();
    expect(added).toEqual([]);
  });
});
