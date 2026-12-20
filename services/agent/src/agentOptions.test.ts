import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { DEFAULT_AGENT_MODEL, agentModel, buildSessionOptions, minimalCliEnv, minimalMcpEnv, playwrightMcpCli } from "./agentOptions.js";
import { logInit } from "./agent.js";

const SECRET_ENV = {
  PATH: "/usr/bin",
  HOME: "/home/x",
  ANTHROPIC_API_KEY: "sk-ant-secret",
  AGENT_SHARED_SECRET: "shh",
  GOOGLE_CLIENT_SECRET: "g",
  NEXTAUTH_SECRET: "n",
  SHOP_PASS_VAR: "hunter2",
};
const opts = (env: Record<string, string | undefined> = SECRET_ENV) =>
  buildSessionOptions({ cdpEndpoint: "http://127.0.0.1:9", env, mcpServers: { workbench: { type: "sdk" } }, abortController: new AbortController() });

describe("buildSessionOptions isolation", () => {
  it("loads no user/project/local settings, only explicit MCP servers, no plugins/skills/agents", () => {
    const o = opts();
    expect(o.settingSources).toEqual([]);
    expect(o.strictMcpConfig).toBe(true);
    expect(o.plugins).toEqual([]);
    expect(o.skills).toEqual([]);
    expect(o.agents).toEqual({});
  });
  it("uses dontAsk, never bypassPermissions", () => {
    const o = opts() as Record<string, unknown>;
    expect(o.permissionMode).toBe("dontAsk");
    expect(o.allowDangerouslySkipPermissions).toBeUndefined();
  });
  it("sets the model explicitly (default, AGENT_MODEL override, blank ignored)", () => {
    expect(opts().model).toBe(DEFAULT_AGENT_MODEL);
    expect(DEFAULT_AGENT_MODEL).toBe("claude-sonnet-5-5");
    expect(opts({ AGENT_MODEL: "claude-opus-5-5" }).model).toBe("claude-opus-5-5");
    expect(agentModel({ AGENT_MODEL: "  " })).toBe(DEFAULT_AGENT_MODEL);
  });
  it("keeps the workbench server and adds a pinned, local Playwright MCP with a minimal env", () => {
    const o = opts();
    const servers = o.mcpServers as Record<string, any>;
    expect(Object.keys(servers).sort()).toEqual(["playwright", "workbench"]);
    const pw = servers.playwright;
    expect(pw.command).toBe(process.execPath);
    expect(pw.args).toEqual([playwrightMcpCli(), "--cdp-endpoint", "http://127.0.0.1:9"]);
    expect(pw.args.join(" ")).not.toMatch(/npx|@latest/);
    expect(existsSync(pw.args[0])).toBe(true);
  });
  it("Playwright MCP env contains no secrets", () => {
    const pw = (opts().mcpServers as Record<string, any>).playwright;
    expect(Object.keys(pw.env).sort()).toEqual(["HOME", "PATH"]);
    expect(JSON.stringify(pw)).not.toMatch(/sk-ant|shh|hunter2|ANTHROPIC|SECRET|GOOGLE/);
    expect(minimalMcpEnv({ ANTHROPIC_API_KEY: "x" })).toEqual({});
  });
});

describe("logInit", () => {
  it("logs names only, defensively", () => {
    const lines: string[] = [];
    logInit("r1", { model: "m", permissionMode: "dontAsk", tools: ["a"], mcp_servers: [{ name: "w", status: "connected" }], plugins: [{ name: "p", path: "/secret/path" }], apiKeySource: "ANTHROPIC_API_KEY" }, (l) => lines.push(l));
    expect(lines[0]).toContain('"permissionMode":"dontAsk"');
    expect(lines[0]).toContain('"plugins":["p"]');
    expect(lines[0]).not.toContain("/secret/path");
    expect(() => logInit("r1", undefined, () => {})).not.toThrow();
  });
});

describe("Claude CLI subprocess env", () => {
  it("keeps the API key and basics, drops the workbench's own secrets", () => {
    const e = (opts().env ?? {}) as Record<string, string>;
    expect(e.ANTHROPIC_API_KEY).toBe("sk-ant-secret");
    expect(e.PATH).toBe("/usr/bin");
    expect(e.HOME).toBe("/home/x");
    for (const k of ["AGENT_SHARED_SECRET", "GOOGLE_CLIENT_SECRET", "NEXTAUTH_SECRET", "SHOP_PASS_VAR"]) expect(e).not.toHaveProperty(k);
    expect(JSON.stringify(e)).not.toMatch(/shh|hunter2/);
  });
  it("passes proxy/CA/base-url vars when present", () => {
    const e = minimalCliEnv({ HTTPS_PROXY: "p", NODE_EXTRA_CA_CERTS: "c", ANTHROPIC_BASE_URL: "u", TMPDIR: "/t", LANG: "C", X: "1" });
    expect(e).toEqual({ HTTPS_PROXY: "p", NODE_EXTRA_CA_CERTS: "c", ANTHROPIC_BASE_URL: "u", TMPDIR: "/t", LANG: "C" });
  });
});
