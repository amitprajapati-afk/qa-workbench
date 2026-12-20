import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const MARKER = "projects.example.json";

/**
 * The repo root, derived from this source file's location (never from the process cwd).
 * Walks up from `startDir` to the nearest directory containing `projects.example.json`; this
 * works from `src/` (tsx) and from `dist/` (built). Falls back to three levels up from `src/`.
 */
export function findRepoRoot(startDir: string = path.dirname(fileURLToPath(import.meta.url))): string {
  let dir = path.resolve(startDir);
  for (;;) {
    if (existsSync(path.join(dir, MARKER))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir, "../../..");
}

/** An absolute path, or a relative one resolved against the repo root. */
export const resolveFromRoot = (root: string, p: string) => path.resolve(root, p);

export interface ResolvedDirs {
  root: string;
  runsDir: string;
  projectsDir: string;
}

/** `RUNS_DIR` / `PROJECTS_DIR` override the defaults (`<root>/runs`, `<root>/projects`); relative values resolve against the repo root. */
export function resolveDirs(env: Record<string, string | undefined>, root: string = findRepoRoot()): ResolvedDirs {
  const pick = (name: string, fallback: string) => {
    const v = env[name];
    return resolveFromRoot(root, v !== undefined && v.trim() !== "" ? v.trim() : fallback);
  };
  return { root, runsDir: pick("RUNS_DIR", "runs"), projectsDir: pick("PROJECTS_DIR", "projects") };
}

/**
 * Loads `<root>/.env` into `env` (default process.env). Variables that are already set
 * (including to the empty string) win over the file. Returns the keys that were set; a missing
 * file is fine.
 */
export function loadRootEnv(root: string = findRepoRoot(), env: Record<string, string | undefined> = process.env): string[] {
  const file = path.join(root, ".env");
  if (!existsSync(file)) return [];
  const parsed = parseEnv(readFileSync(file, "utf8"));
  const set: string[] = [];
  for (const [k, v] of Object.entries(parsed)) {
    if (env[k] === undefined) {
      env[k] = v;
      set.push(k);
    }
  }
  return set;
}
