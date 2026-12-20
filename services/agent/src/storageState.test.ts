import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm, symlink, chmod, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveStorageState } from "./storageState.js";

let dir: string;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "ss-")));
  await mkdir(join(dir, ".auth"));
  await writeFile(join(dir, ".auth", "a-prod.json"), "{}");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const ctx = { project: "a", env: "prod" };

describe("resolveStorageState", () => {
  it("resolves a relative path against the projects dir", async () => {
    expect(await resolveStorageState(dir, ".auth/a-prod.json", ctx)).toBe(join(dir, ".auth", "a-prod.json"));
  });
  it("accepts an absolute path inside the projects dir", async () => {
    const abs = join(dir, ".auth", "a-prod.json");
    expect(await resolveStorageState(dir, abs, ctx)).toBe(abs);
  });
  it("rejects .. escapes", async () => {
    await expect(resolveStorageState(dir, "../outside.json", ctx)).rejects.toThrow(/outside the projects directory/);
  });
  it("rejects absolute paths outside the projects dir", async () => {
    await expect(resolveStorageState(dir, "/etc/passwd", ctx)).rejects.toThrow(/outside the projects directory/);
  });
  it("rejects a symlink pointing outside", async () => {
    const outside = await mkdtemp(join(tmpdir(), "ss-out-"));
    await writeFile(join(outside, "s.json"), "{}");
    await symlink(join(outside, "s.json"), join(dir, "link.json"));
    await expect(resolveStorageState(dir, "link.json", ctx)).rejects.toThrow(/outside the projects directory/);
    await rm(outside, { recursive: true, force: true });
  });
  it("fails clearly for a missing file, naming project, env and file but not the full path", async () => {
    const err = await resolveStorageState(dir, ".auth/nope.json", ctx).catch((e) => e as Error);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain('project "a"');
    expect((err as Error).message).toContain('env "prod"');
    expect((err as Error).message).toContain("nope.json");
    expect((err as Error).message).not.toContain(dir);
  });
  it("fails for a directory", async () => {
    await expect(resolveStorageState(dir, ".auth", ctx)).rejects.toThrow(/not a readable file/);
  });
  it.skipIf(process.getuid?.() === 0)("fails for an unreadable file", async () => {
    await chmod(join(dir, ".auth", "a-prod.json"), 0o000);
    await expect(resolveStorageState(dir, ".auth/a-prod.json", ctx)).rejects.toThrow(/not a readable file/);
  });
});
