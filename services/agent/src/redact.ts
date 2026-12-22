import type { Project } from "./projects.js";
import type { Run } from "./types.js";

const MASK = "[redacted]";

/** Secrets shorter than this are not redacted: a 1-3 char value would shred ordinary text and base64 images. */
export const MIN_SECRET_LENGTH = 4;

/**
 * Values of the env vars named in project.credentials; unset/empty ones are skipped, and so are
 * values shorter than MIN_SECRET_LENGTH (a warning names the secret NAME, never the value).
 */
export function collectSecrets(
  project: Project | undefined,
  env: NodeJS.ProcessEnv,
  warn: (message: string) => void = console.warn,
): string[] {
  const out: string[] = [];
  for (const [secretName, varName] of Object.entries(project?.credentials ?? {})) {
    const v = env[varName];
    if (!v) continue;
    if (v.length < MIN_SECRET_LENGTH) {
      warn(`secret "${secretName}" is shorter than ${MIN_SECRET_LENGTH} characters and will NOT be redacted`);
      continue;
    }
    out.push(v);
  }
  return out;
}

/** Replaces every secret occurrence (longest first, literal match) with "[redacted]". */
export function redact(text: string, secrets: string[]): string {
  const ordered = [...new Set(secrets.filter((s) => s.length >= MIN_SECRET_LENGTH))].sort((a, b) => b.length - a.length);
  let out = text;
  for (const s of ordered) out = out.split(s).join(MASK);
  return out;
}

/** Fields that hold base64 image data: never rewritten (a match would corrupt the image). */
function isImageField(key: string, parent: object): boolean {
  if (key === "screenshot") return true;
  const type = (parent as { type?: unknown }).type;
  return key === "data" && (type === "image" || type === "frame");
}

/** Deep copy of `value` with every string passed through `redact`, except image fields. Never mutates the input. */
export function redactDeep<T>(value: T, secrets: string[]): T {
  if (typeof value === "string") return redact(value, secrets) as T;
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, secrets)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = isImageField(k, value) ? v : redactDeep(v, secrets);
    return out as T;
  }
  return value;
}

/** Copy of the run that is safe to write to disk: redacted, screenshots dropped when the run passed. */
export function sanitizeRunForPersist(run: Run, secrets: string[]): Run {
  const copy = redactDeep(run, secrets);
  if (copy.status === "passed") {
    for (const step of copy.steps) delete step.screenshot;
  }
  return copy;
}

/**
 * Rewrites an MCP tool response so secrets never reach the model. Text is redacted; image blocks
 * ({type:"image"}) pass through untouched (screenshots are an inherent limit: pixels are not redacted).
 * `changed` is false when nothing needed rewriting.
 */
export function redactToolOutput(output: unknown, secrets: string[]): { changed: boolean; output: unknown } {
  let changed = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") {
      const r = redact(v, secrets);
      if (r !== v) changed = true;
      return r;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      if ((v as { type?: unknown }).type === "image") return v;
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  const result = walk(output);
  return changed ? { changed, output: result } : { changed, output };
}
