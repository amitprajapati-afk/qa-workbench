import { createRequire } from "node:module";
import path from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";

/** Default model for test runs; override with AGENT_MODEL. The operator's personal Claude Code settings never choose it. */
export const DEFAULT_AGENT_MODEL = "claude-sonnet-5-5";

export const agentModel = (env: Record<string, string | undefined>) => env.AGENT_MODEL?.trim() || DEFAULT_AGENT_MODEL;

/** Absolute path of the pinned @playwright/mcp CLI (installed as an exact-version dependency). */
export function playwrightMcpCli(): string {
  const pkg = createRequire(import.meta.url).resolve("@playwright/mcp/package.json");
  return path.join(path.dirname(pkg), "cli.js");
}

/** The Playwright MCP server gets only what a browser driver needs: no API keys, shared secrets or credentials. */
export function minimalMcpEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["PATH", "HOME"]) {
    const v = env[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Optional pass-through vars the Claude CLI may need (proxy / TLS / alternate auth endpoint). */
const CLI_ENV_KEYS = [
  "PATH", "HOME", "TMPDIR", "LANG", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN",
  "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE",
];

/** The Claude Code subprocess gets only what it needs: never AGENT_SHARED_SECRET, OAuth secrets, etc. */
export function minimalCliEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of CLI_ENV_KEYS) {
    const v = env[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/**
 * Everything about the SDK session except the prompt/system prompt/tool policy, as a pure function
 * so a unit test can assert the lockdown. Isolation: no user/project/local settings (so no plugins,
 * hooks, `model`/`env` overrides or CLAUDE.md of the operator), only the MCP servers listed here,
 * no plugins, skills or sub-agents.
 *
 * NOTE: the live smoke run should check the SDK `system`/`init` message (agent.ts logs its
 * tools, mcp_servers, plugins, permissionMode and model server-side) to confirm lockdown.
 */
export function buildSessionOptions(o: {
  cdpEndpoint: string;
  env: Record<string, string | undefined>;
  mcpServers: Record<string, unknown>;
  abortController: AbortController;
}): Pick<
  Options,
  | "settingSources" | "strictMcpConfig" | "plugins" | "skills" | "agents" | "permissionMode"
  | "model" | "maxTurns" | "abortController" | "mcpServers" | "env"
> {
  return {
    settingSources: [],
    env: minimalCliEnv(o.env),
    strictMcpConfig: true,
    plugins: [],
    skills: [],
    agents: {},
    // dontAsk: tools in allowedTools run without a prompt, everything else is denied (no prompt).
    // The PreToolUse hook still runs first. Not bypassPermissions (needs allowDangerouslySkipPermissions).
    permissionMode: "dontAsk",
    model: agentModel(o.env),
    maxTurns: 80,
    abortController: o.abortController,
    mcpServers: {
      ...(o.mcpServers as Options["mcpServers"]),
      playwright: {
        command: process.execPath,
        args: [playwrightMcpCli(), "--cdp-endpoint", o.cdpEndpoint],
        env: minimalMcpEnv(o.env),
      },
    },
  };
}
