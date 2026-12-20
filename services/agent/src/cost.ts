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
