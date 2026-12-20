import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Run, WorkbenchEvent } from "./types.js";

export class CapExceededError extends Error {
  constructor(public readonly capUsd: number) {
    super(`daily cost cap of $${capUsd} reached`);
  }
}

/** The slice of the ledger that runAgent needs. */
export interface CostSink {
  add(usd: number): Promise<void>;
}

function localDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Daily spend, persisted to `<dir>/cost-YYYY-MM-DD.json` (local date). Writes are serialized in-process. */
export class CostLedger implements CostSink {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dir: string,
    private readonly capUsd: number,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private file(): string {
    return path.join(this.dir, `cost-${localDate(this.now())}.json`);
  }

  private async read(file: string): Promise<number> {
    try {
      const data = JSON.parse(await readFile(file, "utf8")) as { totalUsd?: unknown };
      return typeof data.totalUsd === "number" && Number.isFinite(data.totalUsd) ? data.totalUsd : 0;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
      throw err;
    }
  }

  todayTotal(): Promise<number> {
    return this.read(this.file());
  }

  add(usd: number): Promise<void> {
    const next = this.chain.then(async () => {
      const file = this.file();
      const total = (await this.read(file)) + usd;
      await mkdir(this.dir, { recursive: true });
      const tmp = `${file}.tmp`;
      await writeFile(tmp, JSON.stringify({ totalUsd: total }));
      await rename(tmp, file);
    });
    this.chain = next.catch(() => {});
    return next;
  }

  async assertUnderCap(): Promise<void> {
    await this.chain; // let in-flight adds land first
    if ((await this.todayTotal()) >= this.capUsd) throw new CapExceededError(this.capUsd);
  }
}

/**
 * Record the cost carried by an SDK `result` message: set run.costUsd, emit run.cost, add to the ledger.
 * A missing/invalid cost is ignored; a ledger failure is logged and never fails the run.
 */
export async function recordRunCost(
  run: Run,
  msg: { type?: string; total_cost_usd?: unknown },
  ledger: CostSink,
  emit: (e: WorkbenchEvent) => void,
): Promise<void> {
  const cost = msg.total_cost_usd;
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0) return;
  run.costUsd = cost;
  emit({ type: "run.cost", runId: run.id, costUsd: cost });
  try {
    await ledger.add(cost);
  } catch (err) {
    console.error(`cost ledger write failed for run ${run.id}:`, err);
  }
}

/**
 * Returns the cap message if the daily cap is reached, else undefined. Used both at submit
 * time and again when a queued run dequeues. Non-cap errors propagate.
 */
export async function capReachedMessage(ledger: { assertUnderCap(): Promise<void> }): Promise<string | undefined> {
  try {
    await ledger.assertUnderCap();
    return undefined;
  } catch (err) {
    if (err instanceof CapExceededError) return err.message;
    throw err;
  }
}

export interface UsageTally {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreate: number;
}

export interface CostRates {
  inputPerMTok: number;
  outputPerMTok: number;
}

/**
 * APPROXIMATE placeholder rates (USD per million tokens), used only when a run ends without an
 * SDK `result` message (abort/timeout). Cache reads are priced at 10% of the input rate and
 * cache creation at 125%. Override via COST_INPUT_PER_MTOK / COST_OUTPUT_PER_MTOK.
 */
export function estimateCostUsd(t: UsageTally, r: CostRates): number {
  return (
    (t.input * r.inputPerMTok +
      t.output * r.outputPerMTok +
      t.cacheRead * r.inputPerMTok * 0.1 +
      t.cacheCreate * r.inputPerMTok * 1.25) /
    1_000_000
  );
}

const tokens = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Tracks one run's cost so exactly one record reaches the ledger: the SDK-reported total when a
 * `result` message arrives, otherwise an estimate from accumulated assistant-message usage.
 */
export class RunCostTracker {
  private tally: UsageTally = { input: 0, output: 0, cacheRead: 0, cacheCreate: 0 };
  private done = false;

  constructor(
    private readonly run: Run,
    private readonly rates: CostRates,
    private readonly ledger: CostSink,
    private readonly emit: (e: WorkbenchEvent) => void,
  ) {}

  addUsage(usage: unknown): void {
    const u = (usage ?? {}) as Record<string, unknown>;
    this.tally.input += tokens(u.input_tokens);
    this.tally.output += tokens(u.output_tokens);
    this.tally.cacheRead += tokens(u.cache_read_input_tokens);
    this.tally.cacheCreate += tokens(u.cache_creation_input_tokens);
  }

  async onResult(msg: { type?: string; total_cost_usd?: unknown }): Promise<void> {
    if (this.done) return;
    await recordRunCost(this.run, msg, this.ledger, this.emit);
    if (this.run.costUsd !== undefined) this.done = true;
  }

  /** Call from a `finally`. Records an estimate only if no SDK cost was recorded. Zero usage records nothing. */
  async finish(): Promise<void> {
    if (this.done) return;
    this.done = true;
    const est = estimateCostUsd(this.tally, this.rates);
    if (!(est > 0)) return;
    this.run.costEstimated = true;
    await recordRunCost(this.run, { total_cost_usd: est }, this.ledger, this.emit);
  }
}
