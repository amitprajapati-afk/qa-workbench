import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { findRepoRoot, loadRootEnv, resolveDirs } from "./paths.js";

const tmp = () => mkdtempSync(path.join(tmpdir(), "paths-"));

describe("findRepoRoot", () => {
  it("walks up to the directory holding projects.example.json, independent of cwd", () => {
    const root = tmp();
    writeFileSync(path.join(root, "projects.example.json"), "[]");
    const deep = path.join(root, "services", "agent", "src");
    mkdirSync(deep, { recursive: true });
    expect(findRepoRoot(deep)).toBe(root);
  });
  it("finds the real repo root from this source file", () => {
    const root = findRepoRoot();
    expect(path.basename(root)).not.toBe("agent");
    expect(path.isAbsolute(root)).toBe(true);
  });
});

describe("resolveDirs", () => {
  it("defaults to <root>/runs and <root>/projects", () => {
    expect(resolveDirs({}, "/r")).toEqual({ root: "/r", runsDir: "/r/runs", projectsDir: "/r/projects" });
  });
  it("resolves relative overrides against the root, keeps absolute ones", () => {
    const d = resolveDirs({ RUNS_DIR: "data/runs", PROJECTS_DIR: "/abs/projects" }, "/r");
    expect(d.runsDir).toBe("/r/data/runs");
    expect(d.projectsDir).toBe("/abs/projects");
  });
  it("treats blank overrides as unset", () => {
    expect(resolveDirs({ PROJECTS_DIR: "  " }, "/r").projectsDir).toBe("/r/projects");
  });
});

describe("loadRootEnv", () => {
  it("loads missing variables; real env vars win", () => {
    const root = tmp();
    writeFileSync(path.join(root, ".env"), "A=from-file\nB=from-file\n# c\nC=\"quoted value\"\n");
    const env: Record<string, string | undefined> = { A: "real" };
    const set = loadRootEnv(root, env);
    expect(env).toEqual({ A: "real", B: "from-file", C: "quoted value" });
    expect(set.sort()).toEqual(["B", "C"]);
  });
  it("a variable set to the empty string still wins", () => {
    const root = tmp();
    writeFileSync(path.join(root, ".env"), "A=x\n");
    const env: Record<string, string | undefined> = { A: "" };
    loadRootEnv(root, env);
    expect(env.A).toBe("");
  });
  it("missing .env is fine", () => {
    expect(loadRootEnv(tmp(), {})).toEqual([]);
  });
});
