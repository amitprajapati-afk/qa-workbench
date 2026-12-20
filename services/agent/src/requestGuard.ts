import type { IncomingHttpHeaders } from "node:http";

export interface Rejection {
  status: number;
  error: string;
}
interface Common {
  headers: IncomingHttpHeaders;
  authEnabled: boolean;
  port: number;
  devOrigins: readonly string[];
  /** Auth on: browser origins allowed to call us / open the WS (ALLOWED_ORIGINS). Empty = none. */
  allowedOrigins?: readonly string[];
}

/** Parses ALLOWED_ORIGINS: comma-separated, trimmed, empty entries dropped, exact match later. */
export const parseAllowedOrigins = (raw: string | undefined): string[] =>
  (raw ?? "").split(",").map((o) => o.trim()).filter(Boolean);

function originAndHost({ headers, authEnabled, port, devOrigins, allowedOrigins = [] }: Common): Rejection | null {
  const origin = headers.origin;
  // Absent Origin = non-browser (the server-side proxy, curl). A browser Origin must be allow-listed:
  // dev origins with auth off, ALLOWED_ORIGINS with auth on (the hosted UI opens the WS directly).
  if (origin !== undefined) {
    const list = authEnabled ? allowedOrigins : devOrigins;
    const allowed = typeof origin === "string" && list.includes(origin);
    if (!allowed) return { status: 403, error: "forbidden origin" };
  }
  // Auth off: only loopback hostnames, defeating DNS rebinding.
  if (!authEnabled) {
    const host = typeof headers.host === "string" ? headers.host.toLowerCase() : "";
    if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`) {
      return { status: 421, error: "bad host" };
    }
  }
  return null;
}

/** Pure request admission check, run before routing. null = proceed. */
export function checkHttp(o: Common & { method?: string }): Rejection | null {
  const r = originAndHost(o);
  if (r) return r;
  if (o.method === "POST") {
    const ct = String(o.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    // Forces browsers to preflight, so a cross-site page cannot send a "simple" request.
    if (ct !== "application/json") return { status: 415, error: "content-type must be application/json" };
  }
  return null;
}

export const checkUpgrade = (o: Common): Rejection | null => originAndHost(o);

export function parseJsonBody(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false } {
  if (!raw.trim()) return { ok: true, value: {} };
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? { ok: true, value: v as Record<string, unknown> } : { ok: false };
  } catch {
    return { ok: false };
  }
}
