import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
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
export function buildToolPolicy(getCtx: () => HookContext & { steps: readonly Step[] }) {
  const cb: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    let reason: string | undefined;
    if (!toolAllowed(input.tool_name)) reason = `Tool ${input.tool_name} is not available in this workbench.`;
    else {
      const { steps, ...ctx } = getCtx();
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
  return {
    tools: [] as string[],
    allowedTools: ["mcp__workbench__*", "mcp__playwright__*"],
    hooks: { PreToolUse: [{ hooks: [cb] }] },
  };
}
