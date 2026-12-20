import { getProject, type EnvConfig, type Project } from "./projects.js";
import type { RunRequest } from "./types.js";

/** A problem with the caller's request (HTTP 400). */
export class RequestError extends Error {}

export interface ResolvedRequest {
  project?: Project;
  envName: string;
  env: EnvConfig;
}

const MAX_URL_LENGTH = 2048;

export async function resolveRequest(projectsDir: string, req: RunRequest): Promise<ResolvedRequest> {
  if (req.project) {
    let project: Project;
    try {
      project = await getProject(projectsDir, req.project);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new RequestError(`unknown project "${req.project}"`);
      throw new RequestError(err instanceof Error ? err.message : String(err)); // the real reason
    }
    const envName = req.env ?? Object.keys(project.envs)[0];
    const env = envName ? project.envs[envName] : undefined;
    if (!env) throw new RequestError(`unknown env "${req.env}" for project "${project.name}"`);
    return { project, envName, env };
  }
  if (req.url) {
    if (req.url.length > MAX_URL_LENGTH) throw new RequestError(`url is too long (max ${MAX_URL_LENGTH} characters)`);
    let u: URL;
    try {
      u = new URL(req.url);
    } catch {
      throw new RequestError("url must be an http(s) URL");
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new RequestError("url must be an http(s) URL");
    if (u.username || u.password) throw new RequestError("url must not contain credentials (user:pass@)");
    return { envName: "adhoc", env: { baseURL: req.url, kind: "production", readOnly: false } };
  }
  throw new RequestError("project or url is required");
}
