import { describe, it, expect } from "vitest";
import { buildToolPolicy, toolAllowed } from "./toolPolicy.js";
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
