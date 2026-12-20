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

/**
 * Every tool name defined by the pinned @playwright/mcp 0.0.88 (extracted from its bundled
 * playwright-core, no browser needed) that is NOT in the allow-list. Passed as `disallowedTools`
 * so the model never sees them; the PreToolUse deny remains the backstop (and covers tools added
 * by a future version; a test fails if the installed package defines names not listed here).
 */
export const PLAYWRIGHT_ALL_TOOL_NAMES = `browser_annotate browser_check browser_click browser_close browser_console_clear
browser_console_messages browser_cookie_clear browser_cookie_delete browser_cookie_get browser_cookie_list browser_cookie_set
browser_drag browser_drop browser_emulate_media browser_evaluate browser_file_upload browser_fill_form browser_find
browser_generate_locator browser_get_config browser_handle_dialog browser_hide_highlight browser_highlight browser_hover
browser_keydown browser_keyup browser_localstorage_clear browser_localstorage_delete browser_localstorage_get
browser_localstorage_list browser_localstorage_set browser_mouse_click_xy browser_mouse_down browser_mouse_drag_xy
browser_mouse_move_xy browser_mouse_up browser_mouse_wheel browser_navigate browser_navigate_back browser_navigate_forward
browser_network_clear browser_network_request browser_network_requests browser_network_state_set browser_pdf_save
browser_press_key browser_press_sequentially browser_reload browser_resize browser_resume browser_route browser_route_list
browser_run_code_unsafe browser_select_option browser_sessionstorage_clear browser_sessionstorage_delete
browser_sessionstorage_get browser_sessionstorage_list browser_sessionstorage_set browser_set_storage_state browser_snapshot
browser_start_recording browser_start_tracing browser_start_video browser_stop_recording browser_stop_tracing
browser_stop_video browser_storage_state browser_tabs browser_take_screenshot browser_type browser_uncheck browser_unroute
browser_verify_element_visible browser_verify_list_visible browser_verify_text_visible browser_verify_value
browser_video_chapter browser_video_hide_actions browser_video_show_actions browser_wait_for browser_webmcp_call
browser_webmcp_list`.split(/\s+/).filter(Boolean);

export const PLAYWRIGHT_DISALLOWED_TOOLS = PLAYWRIGHT_ALL_TOOL_NAMES.map((n) => PLAYWRIGHT_PREFIX + n).filter(
  (n) => !PLAYWRIGHT_ALLOWED_TOOLS.includes(n),
);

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
    disallowedTools: [...PLAYWRIGHT_DISALLOWED_TOOLS],
    hooks: { PreToolUse: [{ hooks: [cb] }], PostToolUse: [{ hooks: [post] }] },
  };
}
