import type { HookCallback } from "@anthropic-ai/claude-agent-sdk";
import { redactToolOutput } from "./redact.js";
import { hookDecision, type HookContext } from "./stepGuard.js";
import type { Step } from "./types.js";

const PLAYWRIGHT_PREFIX = "mcp__playwright__";

/**
 * The only Playwright MCP tools the model may call (names as defined by the pinned
 * @playwright/mcp). Deliberately excluded: browser_file_upload, browser_evaluate,
 * browser_run_code_unsafe, the network, route and unroute tools, cookie/storage tools, browser_drag,
 * browser_close, and everything else. Unknown or future tools are denied.
 */
export const PLAYWRIGHT_ALLOWED_TOOLS = [
  "browser_navigate",
  "browser_navigate_back",
  "browser_snapshot",
  "browser_click",
  "browser_type",
  "browser_fill_form",
  "browser_select_option",
  "browser_press_key",
  "browser_hover",
  "browser_wait_for",
  "browser_tabs",
  "browser_take_screenshot",
  "browser_console_messages",
].map((n) => PLAYWRIGHT_PREFIX + n);

/** The in-process reporter server's tools. */
export const WORKBENCH_TOOLS = ["report_plan", "report_step", "fill_secret"].map((n) => `mcp__workbench__${n}`);

const ALLOWED = new Set<string>([...WORKBENCH_TOOLS, ...PLAYWRIGHT_ALLOWED_TOOLS]);

/** Exact allow-list: the workbench reporter tools and the explicit Playwright set. */
export const toolAllowed = (name: string) => ALLOWED.has(name);

export const isPlaywrightTool = (name: string) => name.startsWith(PLAYWRIGHT_PREFIX);

export const MASKED_OUTPUT = [{ type: "text", text: "[output withheld: redaction failed]" }];

/**
 * SDK options that lock the model to the guarded tools: no built-ins (`tools: []`) plus a
 * catch-all PreToolUse hook (no matcher) denying anything outside the explicit allow-list and
 * applying the step guard to browser tools.
 */
export function buildToolPolicy(getCtx: () => HookContext & { steps: readonly Step[]; secrets?: string[] }) {
  const denyOutput = (reason: string) => ({
    hookSpecificOutput: {
      hookEventName: "PreToolUse" as const,
      permissionDecision: "deny" as const,
      permissionDecisionReason: reason,
    },
  });
  // Fail closed: if anything in the decision throws, the call is denied.
  const cb: HookCallback = async (input) => {
    try {
      if (input.hook_event_name !== "PreToolUse") return {};
      let reason: string | undefined;
      if (!toolAllowed(input.tool_name)) reason = `Tool ${input.tool_name} is not available in this workbench.`;
      else {
        const { steps, secrets: _s, ...ctx } = getCtx();
        const d = hookDecision(input.tool_name, steps, ctx);
        if (d.deny) reason = d.reason;
      }
      return reason ? denyOutput(reason) : {};
    } catch {
      return denyOutput("Tool call denied: the workbench policy check failed.");
    }
  };
  // Secrets filled into plain fields show up in Playwright snapshots; scrub them before the model sees them.
  // Fail closed: if redaction throws, the whole output is withheld.
  const post: HookCallback = async (input) => {
    try {
      if (input.hook_event_name !== "PostToolUse" || !isPlaywrightTool(input.tool_name)) return {};
      const secrets = getCtx().secrets ?? [];
      if (secrets.length === 0) return {};
      const r = redactToolOutput(input.tool_response, secrets);
      if (!r.changed) return {};
      return {
        hookSpecificOutput: {
          hookEventName: "PostToolUse" as const,
          updatedToolOutput: r.output,
          updatedMCPToolOutput: r.output,
        },
      };
    } catch {
      return {
        hookSpecificOutput: {
          hookEventName: "PostToolUse" as const,
          updatedToolOutput: MASKED_OUTPUT,
          updatedMCPToolOutput: MASKED_OUTPUT,
        },
      };
    }
  };
  return {
    tools: [] as string[],
    allowedTools: [...WORKBENCH_TOOLS, ...PLAYWRIGHT_ALLOWED_TOOLS],
    hooks: { PreToolUse: [{ hooks: [cb] }], PostToolUse: [{ hooks: [post] }] },
  };
}
