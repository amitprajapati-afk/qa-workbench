import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

const inside = (root: string, p: string) => p === root || p.startsWith(root + path.sep);

/**
 * Resolves an env's `storageState` to an absolute file inside the projects dir.
 * Relative paths resolve against `projectsDir`; `..` escapes, absolute paths outside it and
 * symlinks pointing outside are rejected. A missing/unreadable file throws: the caller must fail
 * the run rather than silently run unauthenticated. Messages name project/env/file, never full paths.
 */
export async function resolveStorageState(
  projectsDir: string,
  file: string,
  ctx: { project: string; env: string },
): Promise<string> {
  const label = `storageState for project "${ctx.project}" env "${ctx.env}" (${JSON.stringify(path.basename(file))})`;
  const root = path.resolve(projectsDir);
  const candidate = path.resolve(root, file);
  if (!inside(root, candidate)) throw new Error(`${label} is outside the projects directory`);
  let real: string;
  try {
    real = await realpath(candidate);
    const realRoot = await realpath(root);
    if (!inside(realRoot, real)) throw new Error(`${label} is outside the projects directory`);
    if (!(await stat(real)).isFile()) throw new Error("not a file");
    await access(real, constants.R_OK);
  } catch (err) {
    if (err instanceof Error && err.message.endsWith("outside the projects directory")) throw err;
    throw new Error(`${label} is missing or not a readable file`);
  }
  return candidate;
}
