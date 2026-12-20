import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { redactToolOutput } from "./redact.js";
import { hookDecision, type HookContext } from "./stepGuard.js";
import type { Step } from "./types.js";

/** Only the workbench reporter and Playwright MCP servers may be used by the model. */
export const toolAllowed = (name: string) =>
  name.startsWith("mcp__workbench__") || name.startsWith("mcp__playwright__");

/**
 * SDK options that lock the model to the guarded tools: no built-ins (`tools: []`) plus a
 * catch-all PreToolUse hook (no matcher) denying anything outside the two MCP prefixes and
 * applying the step guard to browser tools.
 */
export function buildToolPolicy(getCtx: () => HookContext & { steps: readonly Step[]; secrets?: string[] }) {
  const cb: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    let reason: string | undefined;
    if (!toolAllowed(input.tool_name)) reason = `Tool ${input.tool_name} is not available in this workbench.`;
    else {
      const { steps, secrets: _s, ...ctx } = getCtx();
      const d = hookDecision(input.tool_name, steps, ctx);
      if (d.deny) reason = d.reason;
    }
    if (!reason) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    };
  };
  // Secrets filled into plain fields show up in Playwright snapshots; scrub them before the model sees them.
  const post: HookCallback = async (input) => {
    if (input.hook_event_name !== "PostToolUse" || !input.tool_name.startsWith("mcp__playwright__")) return {};
    const secrets = getCtx().secrets ?? [];
    if (secrets.length === 0) return {};
    const r = redactToolOutput(input.tool_response, secrets);
    if (!r.changed) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        updatedToolOutput: r.output,
        updatedMCPToolOutput: r.output,
      },
    };
  };
  return {
    tools: [] as string[],
    allowedTools: ["mcp__workbench__*", "mcp__playwright__*"],
    hooks: { PreToolUse: [{ hooks: [cb] }], PostToolUse: [{ hooks: [post] }] },
  };
}
