import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

export type EnvKind = "test" | "production";
export interface EnvConfig {
  baseURL: string;
  kind: EnvKind;
  readOnly: boolean;
  storageState?: string;
  testPaymentNote?: string;
}
export interface Project {
  name: string;
  envs: Record<string, EnvConfig>;
  repo?: string;
  conventions?: string;
  testIdAttribute: string;
  /** secretName → ENV VAR NAME holding the secret */
  credentials: Record<string, string>;
}

export const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/i;

const EnvSchema = z.object({
  baseURL: z.string().min(1),
  kind: z.enum(["test", "production"]).default("production"),
  readOnly: z.boolean().default(false),
  storageState: z.string().min(1).optional(),
  testPaymentNote: z.string().optional(),
});

const ProjectSchema = z.object({
  name: z.string().regex(NAME_RE, "invalid project name"),
  envs: z.record(z.string(), EnvSchema),
  repo: z.string().optional(),
  conventions: z.string().optional(),
  testIdAttribute: z.string().default("data-testid"),
  credentials: z.record(z.string(), z.string()).default({}),
});

export function parseProject(raw: unknown): Project {
  return ProjectSchema.parse(raw) as Project;
}

/**
 * Loads every `<name>.json` in `dir`. A missing dir yields []; any other failure propagates.
 * One bad project file makes the whole call throw, with an error naming that file (fail loudly
 * rather than silently hiding a project).
 */
export async function loadProjects(dir: string): Promise<Project[]> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return []; // no projects dir yet is fine
    throw err;
  }
  const out: Project[] = [];
  for (const f of files.sort()) {
    if (!f.endsWith(".json") || f === "projects.example.json") continue;
    const name = f.slice(0, -".json".length);
    if (!NAME_RE.test(name)) continue;
    out.push(await getProject(dir, name));
  }
  return out;
}

export interface ProjectLoadError {
  file: string;
  /** Generic on purpose: no file fragments reach clients. The detail is logged server-side. */
  message: string;
}

/**
 * Like loadProjects, but one bad file does not hide the good ones: returns the projects that
 * loaded plus a generic error entry per bad file. `onError` receives the detail (server-side log).
 */
export async function loadProjectsLenient(
  dir: string,
  onError: (file: string, err: unknown) => void = () => {},
): Promise<{ projects: Project[]; errors: ProjectLoadError[] }> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { projects: [], errors: [] };
    throw err;
  }
  const projects: Project[] = [];
  const errors: ProjectLoadError[] = [];
  for (const f of files.sort()) {
    if (!f.endsWith(".json") || f === "projects.example.json") continue;
    const name = f.slice(0, -".json".length);
    if (!NAME_RE.test(name)) continue;
    try {
      projects.push(await getProject(dir, name));
    } catch (err) {
      onError(f, err);
      errors.push({ file: f, message: "invalid project file" });
    }
  }
  return { projects, errors };
}

export async function getProject(dir: string, name: string): Promise<Project> {
  if (!NAME_RE.test(name)) throw new Error(`invalid project name: ${JSON.stringify(name)}`);
  let project: Project;
  try {
    const raw = JSON.parse(await readFile(join(dir, `${name}.json`), "utf8"));
    project = parseProject(raw);
  } catch (err) {
    // A missing file keeps its ENOENT error (callers map it to "unknown project").
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw err;
    throw new Error(`${name}.json: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
  if (project.name !== name) {
    throw new Error(`project name "${project.name}" does not match file name "${name}.json"`);
  }
  return project;
}

export interface PublicProject {
  name: string;
  envs: { name: string; kind: EnvKind; readOnly: boolean }[];
}

/** What GET /projects may expose: names, kinds and readOnly only. Never paths, credentials or notes. */
export function publicProjects(projects: Project[]): PublicProject[] {
  return projects.map((p) => ({
    name: p.name,
    envs: Object.entries(p.envs).map(([name, e]) => ({ name, kind: e.kind, readOnly: e.readOnly })),
  }));
}
