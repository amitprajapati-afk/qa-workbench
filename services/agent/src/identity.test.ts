import { describe, expect, it } from "vitest";
import { WsTickets, resolveUser, type IdentityConfig } from "./identity.js";

const off: IdentityConfig = { authEnabled: false, devUser: "dev" };
const on: IdentityConfig = { authEnabled: true, sharedSecret: "s3cret-value", devUser: "dev" };

describe("resolveUser", () => {
  it("returns devUser when auth disabled", () => {
    expect(resolveUser({}, off)).toBe("dev");
  });
  it("ignores identity headers from the network when auth disabled", () => {
    expect(resolveUser({ "x-workbench-user": "evil@x.com", "x-workbench-secret": "s3cret-value" }, off)).toBe("dev");
  });
  it("returns the x-workbench-user header when enabled and x-workbench-secret matches", () => {
    expect(resolveUser({ "x-workbench-user": "a@devxlabs.ai", "x-workbench-secret": "s3cret-value" }, on)).toBe("a@devxlabs.ai");
  });
  it("returns null when enabled and the secret is missing or wrong", () => {
    expect(resolveUser({ "x-workbench-user": "a@devxlabs.ai" }, on)).toBeNull();
    expect(resolveUser({ "x-workbench-user": "a@devxlabs.ai", "x-workbench-secret": "wrong" }, on)).toBeNull();
    expect(resolveUser({ "x-workbench-user": "a@devxlabs.ai", "x-workbench-secret": "s3cret-value-longer" }, on)).toBeNull();
    expect(resolveUser({ "x-workbench-user": "a@devxlabs.ai", "x-workbench-secret": ["s3cret-value"] }, on)).toBeNull();
  });
  it("returns null when enabled and the user header is missing or empty", () => {
    expect(resolveUser({ "x-workbench-secret": "s3cret-value" }, on)).toBeNull();
    expect(resolveUser({ "x-workbench-user": "  ", "x-workbench-secret": "s3cret-value" }, on)).toBeNull();
  });
  it("fails closed when enabled with no configured secret", () => {
    const cfg: IdentityConfig = { authEnabled: true, devUser: "dev" };
    expect(resolveUser({ "x-workbench-user": "a@b.c", "x-workbench-secret": "" }, cfg)).toBeNull();
    expect(resolveUser({ "x-workbench-user": "a@b.c" }, { ...cfg, sharedSecret: "" })).toBeNull();
  });
});

describe("WsTickets", () => {
  it("consume returns the user once, then null", () => {
    const t = new WsTickets();
    const id = t.issue("a@devxlabs.ai", 1000);
    expect(t.consume(id, 1001)).toBe("a@devxlabs.ai");
    expect(t.consume(id, 1002)).toBeNull();
  });
  it("ticket expires after 30 s", () => {
    const t = new WsTickets();
    const id = t.issue("a@devxlabs.ai", 1000);
    expect(t.consume(id, 1000 + 30_001)).toBeNull();
    const id2 = t.issue("a@devxlabs.ai", 1000);
    expect(t.consume(id2, 1000 + 30_000)).toBe("a@devxlabs.ai");
  });
  it("unknown tickets are rejected and tickets are unguessable and unique", () => {
    const t = new WsTickets();
    expect(t.consume("nope")).toBeNull();
    const a = t.issue("u"), b = t.issue("u");
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(32);
  });
  it("prunes expired tickets on issue", () => {
    const t = new WsTickets();
    t.issue("u", 0);
    t.issue("u", 100_000);
    expect(t.size).toBe(1);
  });
});

import { corsHeaders, listenHost, loadIdentityConfig } from "./identity.js";

describe("loadIdentityConfig", () => {
  it("refuses to start with auth enabled and no secret", () => {
    expect(() => loadIdentityConfig({ AUTH_ENABLED: "true" })).toThrow(/AGENT_SHARED_SECRET/);
    expect(() => loadIdentityConfig({ AUTH_ENABLED: "true", AGENT_SHARED_SECRET: "" })).toThrow(/AGENT_SHARED_SECRET/);
  });
  it("defaults: auth off, devUser dev", () => {
    expect(loadIdentityConfig({})).toEqual({ authEnabled: false, sharedSecret: undefined, devUser: "dev" });
    expect(loadIdentityConfig({ AUTH_ENABLED: "true", AGENT_SHARED_SECRET: "x", DEV_USER: "me" }).authEnabled).toBe(true);
  });
});

describe("corsHeaders / listenHost", () => {
  it("never sends *; allows only local web origins when auth is off", () => {
    expect(corsHeaders("http://localhost:3000", off)["Access-Control-Allow-Origin"]).toBe("http://localhost:3000");
    expect(corsHeaders("http://127.0.0.1:3000", off)["Access-Control-Allow-Origin"]).toBe("http://127.0.0.1:3000");
    expect(corsHeaders("https://evil.com", off)).toEqual({});
    expect(corsHeaders(undefined, off)).toEqual({});
  });
  it("sends no CORS headers when auth is on", () => {
    expect(corsHeaders("http://localhost:3000", on)).toEqual({});
  });
  it("binds loopback unless HOST is set", () => {
    expect(listenHost({})).toBe("127.0.0.1");
    expect(listenHost({ HOST: "0.0.0.0" })).toBe("0.0.0.0");
  });
});
