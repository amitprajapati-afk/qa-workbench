interface Waiter {
  start: () => void;
}

const abortError = () => new DOMException("Aborted", "AbortError");

/** Bounded-concurrency FIFO queue. Aborting a waiting task removes it without ever running it. */
export class RunQueue {
  private active = 0;
  private waiting: Waiter[] = [];

  constructor(private readonly max: number) {
    if (!Number.isInteger(max) || max < 1) throw new Error("RunQueue max must be an integer >= 1");
  }

  async run<T>(
    task: () => Promise<T>,
    opts: { signal: AbortSignal; onQueued?: (position: number) => void },
  ): Promise<T> {
    const { signal } = opts;
    if (signal.aborted) throw abortError();

    if (this.active >= this.max) {
      await new Promise<void>((resolve, reject) => {
        const waiter: Waiter = {
          start: () => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          },
        };
        const onAbort = () => {
          const i = this.waiting.indexOf(waiter);
          if (i >= 0) this.waiting.splice(i, 1);
          reject(abortError());
        };
        signal.addEventListener("abort", onAbort, { once: true });
        this.waiting.push(waiter);
        try {
          opts.onQueued?.(this.waiting.length);
        } catch {
          /* a faulty observer must not wedge the queue */
        }
      });
    } else {
      this.active++;
    }
    // Slot is ours here (handed over directly by release() when we waited). An abort that landed
    // after the hand-off must not start the task: pass the slot on and fail as aborted.
    if (signal.aborted) {
      this.release();
      throw abortError();
    }
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  private release() {
    const next = this.waiting.shift();
    if (next) next.start(); // slot transfers to next waiter; active unchanged
    else this.active--;
  }
}
