import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { buildToolPolicy, toolAllowed, PLAYWRIGHT_ALLOWED_TOOLS, PLAYWRIGHT_DISALLOWED_TOOLS, PLAYWRIGHT_ALL_TOOL_NAMES, MASKED_OUTPUT } from "./toolPolicy.js";
import { newGuardState } from "./stepGuard.js";
import type { Step } from "./types.js";

describe("toolAllowed", () => {
  it("allows only the workbench and playwright MCP prefixes", () => {
    expect(toolAllowed("mcp__workbench__report_step")).toBe(true);
    expect(toolAllowed("mcp__workbench__fill_secret")).toBe(true);
    expect(toolAllowed("mcp__playwright__browser_click")).toBe(true);
    for (const t of ["Bash", "WebFetch", "Write", "Read", "mcp__other__x", "mcp__workbenchx__y", "Whatever"]) {
      expect(toolAllowed(t)).toBe(false);
    }
  });
});

describe("buildToolPolicy", () => {
  const steps: Step[] = [{ index: 1, text: "x", status: "running" }];
  const policy = buildToolPolicy(() => ({ envKind: "production", readOnly: false, steps, ...newGuardState() }));
  const call = async (tool_name: string) => {
    const out: any = await policy.hooks.PreToolUse[0].hooks[0](
      { hook_event_name: "PreToolUse", tool_name, tool_input: {}, tool_use_id: "t" } as any,
      "t",
      { signal: new AbortController().signal },
    );
    return out?.hookSpecificOutput?.permissionDecision;
  };
  it("disables all built-in tools", () => expect(policy.tools).toEqual([]));
  it("catch-all hook (no matcher) denies Bash/WebFetch/Write/unknown", async () => {
    expect((policy.hooks.PreToolUse[0] as { matcher?: string }).matcher).toBeUndefined();
    for (const t of ["Bash", "WebFetch", "Write", "mystery"]) expect(await call(t)).toBe("deny");
  });
  it("allows the two MCP prefixes (when step conditions are met)", async () => {
    expect(await call("mcp__workbench__report_step")).toBeUndefined();
    expect(await call("mcp__playwright__browser_click")).toBeUndefined();
  });
});

describe("PostToolUse output redaction", () => {
  const S = "fake-s3cret-VALUE";
  const policy = buildToolPolicy(() => ({ envKind: "test", readOnly: false, steps: [], secrets: [S], ...newGuardState() }));
  const post = async (tool_name: string, tool_response: unknown) =>
    (await (policy.hooks.PostToolUse[0].hooks[0] as any)(
      { hook_event_name: "PostToolUse", tool_name, tool_input: {}, tool_response, tool_use_id: "t" },
      "t",
      { signal: new AbortController().signal },
    )) as any;
  it("registers a PostToolUse hook", () => expect(policy.hooks.PostToolUse.length).toBe(1));
  it("rewrites playwright output containing a secret", async () => {
    const out = await post("mcp__playwright__browser_snapshot", [{ type: "text", text: `textbox "Key": ${S}` }]);
    expect(out.hookSpecificOutput.hookEventName).toBe("PostToolUse");
    expect(out.hookSpecificOutput.updatedToolOutput).toEqual([{ type: "text", text: 'textbox "Key": [redacted]' }]);
    expect(out.hookSpecificOutput.updatedMCPToolOutput).toEqual(out.hookSpecificOutput.updatedToolOutput);
  });
  it("leaves clean output and non-playwright tools alone", async () => {
    expect(await post("mcp__playwright__browser_snapshot", [{ type: "text", text: "ok" }])).toEqual({});
    expect(await post("mcp__workbench__report_step", [{ type: "text", text: S }])).toEqual({});
  });
});

describe("explicit Playwright allow-list", () => {
  const steps: Step[] = [{ index: 1, text: "x", status: "running" }];
  const policy = buildToolPolicy(() => ({ envKind: "production", readOnly: false, steps, ...newGuardState() }));
  const call = async (tool_name: string) =>
    ((await policy.hooks.PreToolUse[0].hooks[0](
      { hook_event_name: "PreToolUse", tool_name, tool_input: {}, tool_use_id: "t" } as any,
      "t",
      { signal: new AbortController().signal },
    )) as any)?.hookSpecificOutput?.permissionDecision;

  it("allows exactly the 13 named browser tools", async () => {
    const names = ["navigate", "navigate_back", "snapshot", "click", "type", "fill_form", "select_option", "press_key", "hover", "wait_for", "tabs", "take_screenshot", "console_messages"];
    expect(PLAYWRIGHT_ALLOWED_TOOLS).toEqual(names.map((n) => `mcp__playwright__browser_${n}`));
    for (const n of names) expect(await call(`mcp__playwright__browser_${n}`)).toBeUndefined();
  });
  it.each(["file_upload", "evaluate", "run_code_unsafe", "run_code", "install", "pdf_save", "route", "network_requests", "drag", "cookie_set", "close"])(
    "denies excluded tool browser_%s",
    async (n) => {
      expect(await call(`mcp__playwright__browser_${n}`)).toBe("deny");
    },
  );
  it("denies unknown mcp__playwright__ tools and lookalike prefixes", async () => {
    for (const t of ["mcp__playwright__something_new", "mcp__playwright__", "mcp__playwright__browser_click_x", "mcp__playwrightx__browser_click"]) {
      expect(await call(t)).toBe("deny");
    }
  });
  it("allowedTools has no wildcards and equals the allow-lists", () => {
    expect(policy.allowedTools.some((t) => t.includes("*"))).toBe(false);
    expect(policy.allowedTools).toContain("mcp__workbench__report_step");
    expect(policy.allowedTools).toContain("mcp__playwright__browser_click");
    expect(policy.allowedTools).not.toContain("mcp__playwright__browser_evaluate");
    for (const t of policy.allowedTools) expect(toolAllowed(t)).toBe(true);
  });
});

describe("hooks fail closed", () => {
  it("PreToolUse: a throwing context getter denies with a generic reason", async () => {
    const policy = buildToolPolicy(() => {
      throw new Error("internal detail s3cret");
    });
    const out: any = await policy.hooks.PreToolUse[0].hooks[0](
      { hook_event_name: "PreToolUse", tool_name: "mcp__playwright__browser_click", tool_input: {}, tool_use_id: "t" } as any,
      "t",
      { signal: new AbortController().signal },
    );
    expect(out.hookSpecificOutput.permissionDecision).toBe("deny");
    expect(JSON.stringify(out)).not.toContain("s3cret");
  });
  it("PostToolUse: a throw in redaction returns a fully masked output", async () => {
    const secrets: any = new Proxy([], {
      get(t, k) {
        if (k === "length") return 1;
        throw new Error("boom");
      },
    });
    const policy = buildToolPolicy(() => ({ envKind: "test", readOnly: false, steps: [], secrets, ...newGuardState() }));
    const out: any = await (policy.hooks.PostToolUse[0].hooks[0] as any)(
      { hook_event_name: "PostToolUse", tool_name: "mcp__playwright__browser_snapshot", tool_input: {}, tool_response: [{ type: "text", text: "leaky" }], tool_use_id: "t" },
      "t",
      { signal: new AbortController().signal },
    );
    expect(out.hookSpecificOutput.updatedToolOutput).toEqual(MASKED_OUTPUT);
    expect(out.hookSpecificOutput.updatedMCPToolOutput).toEqual(MASKED_OUTPUT);
    expect(JSON.stringify(out)).not.toContain("leaky");
  });
  it("PostToolUse: a throwing context getter is masked too", async () => {
    const policy = buildToolPolicy(() => {
      throw new Error("x");
    });
    const out: any = await (policy.hooks.PostToolUse[0].hooks[0] as any)(
      { hook_event_name: "PostToolUse", tool_name: "mcp__playwright__browser_snapshot", tool_input: {}, tool_response: "leaky", tool_use_id: "t" },
      "t",
      { signal: new AbortController().signal },
    );
    expect(out.hookSpecificOutput.updatedToolOutput).toEqual(MASKED_OUTPUT);
  });
});

describe("disallowedTools", () => {
  const o = buildToolPolicy(() => ({ envKind: "test", readOnly: false, halted: false, cleared: new Set<number>(), steps: [] }));
  it("hides every non-allowed playwright tool and never an allowed one", () => {
    expect(o.disallowedTools).toContain("mcp__playwright__browser_evaluate");
    expect(o.disallowedTools).toContain("mcp__playwright__browser_file_upload");
    for (const t of PLAYWRIGHT_ALLOWED_TOOLS) expect(o.disallowedTools).not.toContain(t);
    expect(o.disallowedTools.length).toBe(PLAYWRIGHT_ALL_TOOL_NAMES.length - PLAYWRIGHT_ALLOWED_TOOLS.length);
    expect(PLAYWRIGHT_DISALLOWED_TOOLS.every((t) => !toolAllowed(t))).toBe(true);
  });
  it("covers every tool defined by the installed @playwright/mcp (drift check)", () => {
    const pkg = createRequire(import.meta.url).resolve("@playwright/mcp/package.json");
    const core = path.join(path.dirname(pkg), "node_modules", "playwright-core", "lib", "coreBundle.js");
    const defined = [...readFileSync(core, "utf8").matchAll(/name: "(browser_[a-z_]+)"/g)].map((m) => m[1]);
    expect(defined.length).toBeGreaterThan(50);
    expect(defined.filter((n) => !PLAYWRIGHT_ALL_TOOL_NAMES.includes(n))).toEqual([]);
    expect(path.basename(core)).toBe("coreBundle.js");
  });
});
