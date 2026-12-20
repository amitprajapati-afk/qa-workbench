import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";

export interface IdentityConfig {
  authEnabled: boolean;
  sharedSecret?: string;
  devUser: string;
}

/** Reads identity config from the environment. Fails closed: auth on without a secret is a startup error. */
export function loadIdentityConfig(env: NodeJS.ProcessEnv): IdentityConfig {
  const authEnabled = env.AUTH_ENABLED === "true";
  const sharedSecret = env.AGENT_SHARED_SECRET || undefined;
  if (authEnabled && !sharedSecret) {
    throw new Error("AUTH_ENABLED=true requires AGENT_SHARED_SECRET to be set (refusing to start without it)");
  }
  return { authEnabled, sharedSecret, devUser: env.DEV_USER || "dev" };
}

/** Constant-time string comparison; a length mismatch is a plain rejection, never a throw. */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * The user for this request, or null (→ 401). With auth disabled every request is `devUser`
 * and identity headers are ignored (never trust them from the network).
 */
export function resolveUser(headers: IncomingHttpHeaders, cfg: IdentityConfig): string | null {
  if (!cfg.authEnabled) return cfg.devUser;
  if (!cfg.sharedSecret) return null;
  const secret = headers["x-workbench-secret"];
  const user = headers["x-workbench-user"];
  if (typeof secret !== "string" || typeof user !== "string") return null;
  if (!safeEqual(secret, cfg.sharedSecret)) return null;
  const trimmed = user.trim();
  return trimmed ? trimmed : null;
}

const TICKET_TTL_MS = 30_000;

/** Single-use, short-lived WebSocket tickets (browsers cannot set headers on a WS upgrade). */
export class WsTickets {
  private tickets = new Map<string, { user: string; expires: number }>();

  get size(): number {
    return this.tickets.size;
  }

  issue(user: string, now = Date.now()): string {
    for (const [id, t] of this.tickets) if (t.expires < now) this.tickets.delete(id);
    const id = randomBytes(24).toString("hex");
    this.tickets.set(id, { user, expires: now + TICKET_TTL_MS });
    return id;
  }

  consume(ticket: string, now = Date.now()): string | null {
    const t = this.tickets.get(ticket);
    if (!t) return null;
    this.tickets.delete(ticket);
    return t.expires >= now ? t.user : null;
  }
}

export const DEV_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];

/**
 * CORS headers. Auth on: the browser only talks to the Next.js proxy (server-to-server), so no
 * cross-origin access is granted. Auth off: allow only the local dev web origins, never `*`.
 */
export function corsHeaders(origin: string | undefined, cfg: IdentityConfig): Record<string, string> {
  if (cfg.authEnabled || !origin || !DEV_ORIGINS.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    Vary: "Origin",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  };
}

/** Bind address: loopback unless HOST is set explicitly. */
export const listenHost = (env: NodeJS.ProcessEnv): string => env.HOST || "127.0.0.1";
