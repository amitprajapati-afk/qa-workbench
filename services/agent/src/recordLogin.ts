import path from "node:path";
import { mkdir } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { NAME_RE, getProject } from "./projects.js";
import { findRepoRoot, loadRootEnv, resolveDirs } from "./paths.js";

/** `<projectsDir>/.auth/<project>-<env>.json`; both names must match the project-name regex. */
export function authStatePath(projectsDir: string, project: string, env: string): string {
  for (const [what, v] of [["project", project], ["env", env]] as const) {
    if (!NAME_RE.test(v)) throw new Error(`invalid ${what} name: ${JSON.stringify(v)}`);
  }
  return path.join(projectsDir, ".auth", `${project}-${env}.json`);
}

/** The path as written in a project file: relative to the projects dir, forward slashes. */
export function storageStateRelPath(projectsDir: string, abs: string): string {
  return path.relative(projectsDir, abs).split(path.sep).join("/");
}

async function main() {
  const [project, envName] = process.argv.slice(2);
  if (!project || !envName) {
    console.error("usage: npm run record-login -- <project> <env>");
    process.exit(2);
  }
  const root = findRepoRoot();
  loadRootEnv(root);
  const { projectsDir } = resolveDirs(process.env, root);
  const cfg = await getProject(projectsDir, project);
  const env = cfg.envs[envName];
  if (!env) throw new Error(`unknown env "${envName}" for project "${project}"`);
  const out = authStatePath(projectsDir, project, envName);

  const browser = await chromium.launch({ headless: false });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(env.baseURL);
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    await rl.question("Log in in the browser window, then press Enter here to save the session... ");
    rl.close();
    await mkdir(path.dirname(out), { recursive: true });
    await context.storageState({ path: out });
    const rel = storageStateRelPath(projectsDir, out);
    console.log(`Saved session to ${rel} (relative to the projects dir)`);
    console.log(`Set "storageState": ${JSON.stringify(rel)} on env "${envName}" in ${project}.json`);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
