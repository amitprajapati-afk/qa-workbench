import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProject, loadProjects, getProject } from "./projects.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "projects-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const sample = (name: string) => ({ name, envs: { prod: { baseURL: "https://example.com" } } });

describe("parseProject", () => {
  it("defaults kind to production and readOnly to false", () => {
    const p = parseProject(sample("a"));
    expect(p.envs.prod.kind).toBe("production");
    expect(p.envs.prod.readOnly).toBe(false);
  });
  it("rejects an env without baseURL", () => {
    expect(() => parseProject({ name: "a", envs: { prod: {} } })).toThrow();
  });
  it("defaults testIdAttribute to data-testid", () => {
    const p = parseProject(sample("a"));
    expect(p.testIdAttribute).toBe("data-testid");
    expect(p.credentials).toEqual({});
  });
});

describe("loadProjects", () => {
  it("returns [] for an empty or missing dir", async () => {
    expect(await loadProjects(dir)).toEqual([]);
    expect(await loadProjects(join(dir, "nope"))).toEqual([]);
  });
  it("skips projects.example.json and non-json files", async () => {
    await writeFile(join(dir, "projects.example.json"), "[]");
    await writeFile(join(dir, "notes.txt"), "x");
    await writeFile(join(dir, "a.json"), JSON.stringify(sample("a")));
    const ps = await loadProjects(dir);
    expect(ps.map((p) => p.name)).toEqual(["a"]);
  });
});

describe("getProject", () => {
  it.each(["../x", "a/b", "", ".hidden"])("rejects name %j before touching the filesystem", async (n) => {
    await expect(getProject(join(dir, "nope"), n)).rejects.toThrow(/invalid project name/);
  });
  it("loads projects/<name>.json", async () => {
    await writeFile(join(dir, "shop.json"), JSON.stringify(sample("shop")));
    const p = await getProject(dir, "shop");
    expect(p.name).toBe("shop");
  });
  it("rejects when name field differs from file name", async () => {
    await writeFile(join(dir, "shop.json"), JSON.stringify(sample("other")));
    await expect(getProject(dir, "shop")).rejects.toThrow();
  });
});
