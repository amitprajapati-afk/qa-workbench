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
  storageState: z.string().optional(),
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

export async function loadProjects(dir: string): Promise<Project[]> {
  let files: string[];
  try {
    files = await readdir(dir);
  } catch {
    return [];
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

export async function getProject(dir: string, name: string): Promise<Project> {
  if (!NAME_RE.test(name)) throw new Error(`invalid project name: ${JSON.stringify(name)}`);
  const raw = JSON.parse(await readFile(join(dir, `${name}.json`), "utf8"));
  const project = parseProject(raw);
  if (project.name !== name) {
    throw new Error(`project name "${project.name}" does not match file name "${name}.json"`);
  }
  return project;
}
