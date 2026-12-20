import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Serializes writes per key (run id): writes to one run happen strictly in call order, a failing
 * write is reported to `onError` and never rejects or blocks later writes, and `enqueue`'s
 * promise settles only once that write (and every earlier one for the key) is done.
 */
export class SerialWriter {
  private tails = new Map<string, Promise<void>>();

  constructor(
    private write: (key: string, body: string) => Promise<void>,
    private onError: (key: string, err: unknown) => void = () => {},
  ) {}

  enqueue(key: string, body: string): Promise<void> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(async () => {
      try {
        await this.write(key, body);
      } catch (err) {
        try {
          this.onError(key, err);
        } catch {
          /* logging must never throw */
        }
      }
    });
    this.tails.set(key, next);
    void next.then(() => {
      if (this.tails.get(key) === next) this.tails.delete(key);
    });
    return next;
  }

  /** Resolves when every write queued so far for `key` has finished (never rejects). */
  drain(key: string): Promise<void> {
    return this.tails.get(key) ?? Promise.resolve();
  }
}

/** Writes `<dir>/<id>.json` via a temp file + rename so readers never see a half-written file. */
export async function writeRunFileAtomic(dir: string, id: string, body: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  const tmp = `${file}.tmp`; // not "*.json": retention never mistakes it for a run file
  await writeFile(tmp, body);
  await rename(tmp, file);
}
