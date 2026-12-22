import { readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";

const DAY_MS = 86_400_000;

/** Deletes `<id>.json` run files older than `maxAgeDays` (by mtime). Never touches cost-*.json. */
export async function cleanupRuns(dir: string, maxAgeDays: number, now: number = Date.now()): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  const cutoff = now - maxAgeDays * DAY_MS;
  let deleted = 0;
  for (const name of names) {
    if (!name.endsWith(".json") || name.startsWith("cost-")) continue;
    const file = path.join(dir, name);
    try {
      const st = await stat(file);
      if (!st.isFile() || st.mtimeMs >= cutoff) continue;
      await unlink(file);
      deleted++;
    } catch {
      /* raced or unreadable: skip */
    }
  }
  return deleted;
}

/** Deletes leftover `*.json.tmp` files (a crash between write and rename). Call once at startup, before any run writes. */
export async function removeOrphanTmp(dir: string): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let deleted = 0;
  for (const name of names) {
    if (!name.endsWith(".json.tmp")) continue;
    try {
      await unlink(path.join(dir, name));
      deleted++;
    } catch {
      /* raced: skip */
    }
  }
  return deleted;
}
