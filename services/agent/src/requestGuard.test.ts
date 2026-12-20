import { describe, expect, it } from "vitest";
import { checkHttp, checkUpgrade, parseJsonBody } from "./requestGuard.js";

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
    expect(checkUpgrade({ headers: { host: "x", origin: "http://localhost:3000" }, authEnabled: true, ...base })?.status).toBe(403);
    expect(checkUpgrade({ headers: { host: "x" }, authEnabled: true, ...base })).toBeNull();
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
