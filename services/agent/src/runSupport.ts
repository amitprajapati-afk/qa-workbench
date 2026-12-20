import type { BrowserLease, BrowserProvider } from "./browser/provider.js";

const abortError = () => new DOMException("Aborted", "AbortError");

/** Rejects if `p` does not settle within `ms`. `p` itself is left running. */
export function withTimeout<T>(p: Promise<T>, ms: number, label = "operation"): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  p.catch(() => {}); // late rejection after timeout must not be unhandled
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Rejects with AbortError as soon as `signal` aborts. If `p` resolves after the abort,
 * `onLate` receives the value so the caller can clean it up.
 */
export function abortable<T>(p: Promise<T>, signal: AbortSignal, onLate?: (v: T) => void): Promise<T> {
  if (signal.aborted) {
    p.then((v) => onLate?.(v), () => {});
    return Promise.reject(abortError());
  }
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const onAbort = () => {
      done = true;
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        if (done) onLate?.(v);
        else resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        if (!done) reject(e);
      },
    );
  });
}

/** Wraps a lease so release() runs its underlying release at most once; concurrent callers share it. */
export function onceRelease(lease: BrowserLease): BrowserLease {
  let released: Promise<void> | undefined;
  return {
    runId: lease.runId,
    cdpEndpoint: lease.cdpEndpoint,
    release: () => (released ??= Promise.resolve().then(() => lease.release())),
  };
}

/** Tracks in-flight run promises so shutdown can wait for their cleanup. */
export class RunTracker {
  private inflight = new Set<Promise<unknown>>();

  track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    const drop = () => void this.inflight.delete(p);
    p.then(drop, drop);
    return p;
  }

  get size() {
    return this.inflight.size;
  }

  /** Resolves when everything tracked has settled, or after `ms`, whichever is first. */
  async settled(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((r) => (timer = setTimeout(r, ms)));
    await Promise.race([Promise.allSettled([...this.inflight]).then(() => {}), timeout]);
    clearTimeout(timer);
  }
}

export interface Stoppable {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface LeasedBrowserOpts<C extends Stoppable> {
  provider: BrowserProvider;
  runId: string;
  signal: AbortSignal;
  leases: Set<BrowserLease>;
  makeCast: (lease: BrowserLease) => C;
  /** Resolved storageState file to load into the browser before the run (omit = none). */
  storageState?: string;
  cleanupTimeoutMs: number;
}

/**
 * acquire -> screencast.start -> body, with cleanup that cannot be wedged: acquire and start race the
 * abort signal, stop() is time-bounded and the lease is always released (once) independently of it.
 */
export async function withLeasedBrowser<C extends Stoppable, T>(
  o: LeasedBrowserOpts<C>,
  body: (lease: BrowserLease, cast: C) => Promise<T>,
): Promise<T> {
  let lease: BrowserLease | undefined;
  let cast: C | undefined;
  try {
    lease = await abortable(o.provider.acquire(o.runId, o.storageState ? { storageState: o.storageState } : undefined), o.signal, (late) => {
      void onceRelease(late).release().catch(() => {});
    });
    lease = onceRelease(lease);
    o.leases.add(lease);
    cast = o.makeCast(lease);
    await abortable(cast.start(), o.signal);
    return await body(lease, cast);
  } finally {
    try {
      if (cast) await withTimeout(cast.stop(), o.cleanupTimeoutMs, "screencast stop").catch(() => {});
    } finally {
      if (lease) {
        o.leases.delete(lease);
        await withTimeout(lease.release(), o.cleanupTimeoutMs, "lease release").catch(() => {});
      }
    }
  }
}
