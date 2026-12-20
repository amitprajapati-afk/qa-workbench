import { describe, expect, it } from "vitest";
import { checkHttp, checkUpgrade, parseAllowedOrigins, parseJsonBody } from "./requestGuard.js";

const devOrigins = ["http://localhost:3000", "http://127.0.0.1:3000"];
const base = { port: 4000, devOrigins };
const h = (o: Record<string, string> = {}) => ({ host: "localhost:4000", ...o });
const post = (headers: Record<string, string>, authEnabled = false) =>
  checkHttp({ method: "POST", headers, authEnabled, ...base });

describe("checkHttp", () => {
  it("rejects a foreign Origin with 403 (auth off and on)", () => {
    expect(post(h({ origin: "https://evil.com", "content-type": "application/json" }))?.status).toBe(403);
    expect(post(h({ origin: "null", "content-type": "application/json" }))?.status).toBe(403);
    expect(post({ origin: "http://localhost:3000", "content-type": "application/json" }, true)?.status).toBe(403);
    expect(checkHttp({ method: "GET", headers: h({ origin: "https://evil.com" }), authEnabled: false, ...base })?.status).toBe(403);
  });
  it("allows dev origins and absent Origin", () => {
    expect(post(h({ origin: "http://localhost:3000", "content-type": "application/json" }))).toBeNull();
    expect(post(h({ origin: "http://127.0.0.1:3000", "content-type": "application/json" }))).toBeNull();
    expect(post(h({ "content-type": "application/json" }))).toBeNull();
  });
  it("requires application/json on every POST (415), charset ok", () => {
    expect(post(h({ "content-type": "text/plain" }))?.status).toBe(415);
    expect(post(h())?.status).toBe(415);
    expect(post(h({ "content-type": "application/json; charset=utf-8" }))).toBeNull();
    expect(post(h({ "content-type": "Application/JSON" }))).toBeNull();
    expect(post({ "content-type": "text/plain" }, true)?.status).toBe(415);
  });
  it("GET and OPTIONS are unaffected by the content-type rule", () => {
    expect(checkHttp({ method: "GET", headers: h(), authEnabled: false, ...base })).toBeNull();
    expect(checkHttp({ method: "OPTIONS", headers: h({ origin: "http://localhost:3000" }), authEnabled: false, ...base })).toBeNull();
  });
  it("accepts only localhost/127.0.0.1 with the configured port when auth is off", () => {
    const g = (host?: string) =>
      checkHttp({ method: "GET", headers: host ? { host } : {}, authEnabled: false, ...base });
    expect(g("localhost:4000")).toBeNull();
    expect(g("127.0.0.1:4000")).toBeNull();
    expect(g("LocalHost:4000")).toBeNull();
    expect(g("evil.com:4000")?.status).toBe(421);
    expect(g("localhost:5000")?.status).toBe(421);
    expect(g("localhost")?.status).toBe(421);
    expect(g("localhost:4000.evil.com")?.status).toBe(421);
    expect(g(undefined)?.status).toBe(421);
  });
  it("does not check Host when auth is on (hosted)", () => {
    expect(checkHttp({ method: "GET", headers: { host: "qa.example.com" }, authEnabled: true, ...base })).toBeNull();
  });
});

describe("checkUpgrade", () => {
  it("rejects foreign Origin, allows dev/absent", () => {
    expect(checkUpgrade({ headers: h({ origin: "https://evil.com" }), authEnabled: false, ...base })?.status).toBe(403);
    expect(checkUpgrade({ headers: h({ origin: "http://localhost:3000" }), authEnabled: false, ...base })).toBeNull();
    expect(checkUpgrade({ headers: h(), authEnabled: false, ...base })).toBeNull();
  });
  it("rejects bad Host (auth off) and any Origin with auth on", () => {
    expect(checkUpgrade({ headers: { host: "evil.com" }, authEnabled: false, ...base })?.status).toBe(421);
    expect(checkUpgrade({ headers: { host: "x" }, authEnabled: true, ...base })).toBeNull();
  });
});

describe("auth on + ALLOWED_ORIGINS", () => {
  const hosted = "https://workbench.example.com";
  const on = { authEnabled: true, ...base, allowedOrigins: [hosted] };
  it("upgrade: allow-listed origin ok, foreign 403, absent ok", () => {
    expect(checkUpgrade({ headers: { host: "x", origin: hosted }, ...on })).toBeNull();
    expect(checkUpgrade({ headers: { host: "x", origin: "https://evil.com" }, ...on })?.status).toBe(403);
    expect(checkUpgrade({ headers: { host: "x" }, ...on })).toBeNull();
  });
  it("http: allow-listed origin ok, foreign 403 (dev origins not trusted with auth on)", () => {
    const j = { "content-type": "application/json" };
    expect(checkHttp({ method: "POST", headers: { ...j, origin: hosted }, ...on })).toBeNull();
    expect(checkHttp({ method: "POST", headers: { ...j, origin: "https://evil.com" }, ...on })?.status).toBe(403);
    expect(checkHttp({ method: "GET", headers: { origin: "http://localhost:3000" }, ...on })?.status).toBe(403);
  });
  it("empty/unset list fails closed for every browser Origin", () => {
    for (const allowedOrigins of [[], undefined]) {
      const o = { authEnabled: true, ...base, allowedOrigins };
      expect(checkUpgrade({ headers: { host: "x", origin: hosted }, ...o })?.status).toBe(403);
      expect(checkHttp({ method: "GET", headers: { origin: hosted }, ...o })?.status).toBe(403);
      expect(checkUpgrade({ headers: { host: "x" }, ...o })).toBeNull();
    }
  });
});

describe("parseAllowedOrigins", () => {
  it("trims, drops empties, handles unset", () => {
    expect(parseAllowedOrigins(" https://a.com , ,https://b.com,, ")).toEqual(["https://a.com", "https://b.com"]);
    expect(parseAllowedOrigins(undefined)).toEqual([]);
    expect(parseAllowedOrigins("")).toEqual([]);
  });
});

describe("extra probes", () => {
  it("content-type lookalikes are 415", () => {
    expect(post(h({ "content-type": "application/jsonx" }))?.status).toBe(415);
    expect(post(h({ "content-type": "text/plain; application/json" }))?.status).toBe(415);
  });
  it("IPv6 and trailing-dot hosts are rejected", () => {
    const g = (host: string) => checkHttp({ method: "GET", headers: { host }, authEnabled: false, ...base });
    expect(g("[::1]:4000")?.status).toBe(421);
    expect(g("localhost.:4000")?.status).toBe(421);
  });
});

describe("parseJsonBody", () => {
  it("parses objects, treats empty as {}, flags invalid", () => {
    expect(parseJsonBody('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonBody("")).toEqual({ ok: true, value: {} });
    expect(parseJsonBody("{nope").ok).toBe(false);
    expect(parseJsonBody("null").ok).toBe(false);
    expect(parseJsonBody("[1]").ok).toBe(false);
  });
});
