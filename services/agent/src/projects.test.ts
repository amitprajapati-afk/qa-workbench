import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseProject, loadProjects, getProject, publicProjects } from "./projects.js";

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

describe("storageState validation", () => {
  it("rejects an empty storageState", () => {
    expect(() =>
      parseProject({ name: "a", envs: { prod: { baseURL: "https://x.test", storageState: "" } } }),
    ).toThrow(/storageState/);
  });
  it("a project file with an empty storageState fails loading, naming the file", async () => {
    await writeFile(join(dir, "a.json"), JSON.stringify({ name: "a", envs: { prod: { baseURL: "https://x.test", storageState: "" } } }));
    await expect(getProject(dir, "a")).rejects.toThrow(/a\.json/);
  });
});

describe("project loading errors", () => {
  it("loadProjects propagates non-ENOENT readdir errors", async () => {
    const f = join(dir, "afile");
    await writeFile(f, "x");
    await expect(loadProjects(f)).rejects.toThrow();
  });
  it("a malformed project file produces an error naming the file", async () => {
    await writeFile(join(dir, "bad.json"), "{ nope");
    await expect(loadProjects(dir)).rejects.toThrow(/bad\.json/);
    await expect(getProject(dir, "bad")).rejects.toThrow(/bad\.json/);
  });
  it("a schema-invalid project file produces an error naming the file", async () => {
    await writeFile(join(dir, "bad.json"), JSON.stringify({ name: "bad", envs: { prod: {} } }));
    await expect(getProject(dir, "bad")).rejects.toThrow(/bad\.json/);
  });
  it("a missing project keeps its ENOENT code", async () => {
    await expect(getProject(dir, "ghost")).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("publicProjects", () => {
  it("exposes only name, env names, kind and readOnly", () => {
    const p = parseProject({
      name: "shop",
      repo: "/secret/repo",
      conventions: "c",
      credentials: { PASS: "SHOP_PASS" },
      envs: {
        prod: { baseURL: "https://x.test", kind: "production", readOnly: true, storageState: ".auth/x.json", testPaymentNote: "n" },
      },
    });
    const out = publicProjects([p]);
    expect(out).toEqual([{ name: "shop", envs: [{ name: "prod", kind: "production", readOnly: true }] }]);
    const s = JSON.stringify(out);
    for (const bad of ["secret", "SHOP_PASS", ".auth", "baseURL", "x.test", "testPaymentNote"]) expect(s).not.toContain(bad);
  });
});

describe("loadProjectsLenient", () => {
  it("returns good projects plus a generic error per bad file, logging detail separately", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { loadProjectsLenient } = await import("./projects.js");
    const dir = await mkdtemp(join(tmpdir(), "proj-"));
    await writeFile(join(dir, "good.json"), JSON.stringify({ name: "good", envs: { a: { baseURL: "https://x.example" } } }));
    await writeFile(join(dir, "bad.json"), '{"name":"bad","envs":{"a":{"baseURL":"SECRET-FRAGMENT"}},"credentials":5}');
    const logged: string[] = [];
    const r = await loadProjectsLenient(dir, (f, e) => logged.push(`${f}:${String(e)}`));
    expect(r.projects.map((p) => p.name)).toEqual(["good"]);
    expect(r.errors).toEqual([{ file: "bad.json", message: "invalid project file" }]);
    expect(JSON.stringify(r.errors)).not.toContain("SECRET-FRAGMENT");
    expect(logged).toHaveLength(1);
  });
  it("missing dir yields nothing", async () => {
    const { loadProjectsLenient } = await import("./projects.js");
    expect(await loadProjectsLenient("/nonexistent-dir-xyz")).toEqual({ projects: [], errors: [] });
  });
});
