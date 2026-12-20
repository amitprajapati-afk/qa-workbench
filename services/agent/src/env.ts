/** Read a numeric env var; empty / NaN / non-finite / below `min` falls back to `fallback`. */
export function envNumber(
  name: string,
  fallback: number,
  opts: { min?: number } = {},
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  if (opts.min !== undefined && n < opts.min) return fallback;
  return n;
}
