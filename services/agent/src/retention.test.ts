import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, utimes, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { cleanupRuns, removeOrphanTmp } from "./retention.js";

const DAY = 86_400_000;
let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), "ret-")); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function touch(name: string, ageDays: number, now: number) {
  const p = path.join(dir, name);
  await writeFile(p, "{}");
  const t = new Date(now - ageDays * DAY);
  await utimes(p, t, t);
}

describe("cleanupRuns", () => {
  it("deletes run files older than N days, keeps newer ones, never deletes cost-*.json", async () => {
    const now = Date.now();
    await touch("old1.json", 31, now);
    await touch("new1.json", 5, now);
    await touch("cost-2020-01-01.json", 400, now);
    await touch("notes.txt", 400, now);
    expect(await cleanupRuns(dir, 30, now)).toBe(1);
    expect((await readdir(dir)).sort()).toEqual(["cost-2020-01-01.json", "new1.json", "notes.txt"]);
  });
  it("on a missing dir returns 0", async () => {
    expect(await cleanupRuns(path.join(dir, "nope"), 30)).toBe(0);
  });
});

describe("removeOrphanTmp", () => {
  it("deletes *.json.tmp files only", async () => {
    const now = Date.now();
    await touch("abc.json.tmp", 0, now);
    await touch("cost-2026-01-01.json.tmp", 0, now);
    await touch("abc.json", 0, now);
    await touch("notes.txt", 0, now);
    expect(await removeOrphanTmp(dir)).toBe(2);
    expect((await readdir(dir)).sort()).toEqual(["abc.json", "notes.txt"]);
  });
  it("on a missing dir returns 0", async () => {
    expect(await removeOrphanTmp(path.join(dir, "nope"))).toBe(0);
  });
});
