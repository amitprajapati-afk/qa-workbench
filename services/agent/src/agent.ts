import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Run, Step, WorkbenchEvent } from "./types.js";

type Emit = (e: WorkbenchEvent) => void;

interface ClientConfig {
  name: string;
  envs: Record<string, { baseURL: string; note?: string }>;
  repo?: string;
  conventions?: string;
  testIdAttribute?: string;
}

async function loadClient(client: string): Promise<ClientConfig> {
  const file = path.resolve("clients", client, "client.json");
  return JSON.parse(await readFile(file, "utf8"));
}

async function loadConventions(cfg: ClientConfig): Promise<string> {
  if (!cfg.repo || !cfg.conventions) return "";
  try {
    return await readFile(path.join(cfg.repo, cfg.conventions), "utf8");
  } catch {
    return "";
  }
}

function systemPrompt(cfg: ClientConfig, env: string, conventions: string) {
  const target = cfg.envs[env];
  return `You are an end-to-end QA test agent working inside an internal workbench.
Target: client "${cfg.name}", environment "${env}", base URL ${target?.baseURL}.
Test-id attribute used in this codebase: ${cfg.testIdAttribute ?? "data-testid"}.

Workflow — follow exactly:
1. Read the tester's instruction and produce a numbered plan of concrete, atomic UI steps.
   Call report_plan ONCE with the full list before touching the browser.
2. Execute steps in order with the Playwright browser tools. Before each step call
   report_step with status "running". After it, call report_step with "passed" or "failed",
   a one-line note, and the locator you used when relevant.
3. Prefer test-id and role-based locators over CSS/XPath. Never invent selectors that
   you have not observed in a snapshot.
4. Take a browser snapshot after any navigation or state change before acting on it.
5. If a step fails, report it, then STOP. Do not improvise recovery — a human reviews it.
6. When all steps pass, finish with a short summary of what was verified.

${conventions ? `Repo conventions (CLAUDE.md):\n${conventions}` : ""}`;
}

export async function runAgent(run: Run, emit: Emit, signal: AbortSignal) {
  const cfg = await loadClient(run.client);
  const conventions = await loadConventions(cfg);
  const cdp = process.env.CDP_ENDPOINT ?? "http://localhost:9222";

  const steps: Step[] = [];
  const findStep = (i: number) => steps.find((s) => s.index === i);

  // In-process MCP server: gives the model a structured channel to report
  // progress, so the UI never has to parse prose.
  const reporter = createSdkMcpServer({
    name: "workbench",
    version: "0.1.0",
    tools: [
      tool(
        "report_plan",
        "Report the full ordered list of test steps before execution begins.",
        { steps: z.array(z.string().min(1)).min(1) },
        async ({ steps: texts }) => {
          steps.length = 0;
          texts.forEach((text, i) => steps.push({ index: i + 1, text, status: "pending" }));
          run.steps = steps;
          run.status = "running";
          emit({ type: "plan", runId: run.id, steps: [...steps] });
          emit({ type: "run.status", runId: run.id, status: "running" });
          return { content: [{ type: "text", text: `Plan recorded: ${steps.length} steps.` }] };
        },
      ),
      tool(
        "report_step",
        "Update the status of a single step by its 1-based index.",
        {
          index: z.number().int().min(1),
          status: z.enum(["running", "passed", "failed", "skipped"]),
          note: z.string().optional(),
          locator: z.string().optional(),
        },
        async ({ index, status, note, locator }) => {
          const step = findStep(index);
          if (!step) return { content: [{ type: "text", text: `No step ${index}.` }], isError: true };
          step.status = status;
          if (note) step.note = note;
          if (locator) step.locator = locator;
          if (status === "running") step.startedAt = Date.now();
          else step.endedAt = Date.now();
          emit({ type: "step", runId: run.id, step: { ...step } });
          return { content: [{ type: "text", text: "ok" }] };
        },
      ),
    ],
  });

  const stream = query({
    prompt: run.prompt,
    options: {
      systemPrompt: systemPrompt(cfg, run.env, conventions),
      mcpServers: {
        workbench: reporter,
        playwright: {
          command: "npx",
          args: ["-y", "@playwright/mcp@latest", "--cdp-endpoint", cdp],
        },
      },
      allowedTools: ["mcp__workbench__*", "mcp__playwright__*"],
      permissionMode: "bypassPermissions",
      maxTurns: 80,
      abortController: abortFrom(signal),
    },
  });

  for await (const msg of stream) {
    const m = msg as any;
    if (m.type === "assistant") {
      for (const block of m.message?.content ?? []) {
        if (block.type === "text" && block.text?.trim()) {
          emit({ type: "agent.text", runId: run.id, text: block.text });
        } else if (block.type === "tool_use") {
          emit({ type: "agent.tool", runId: run.id, name: block.name, input: block.input });
        }
      }
    } else if (m.type === "result") {
      const failed = steps.some((s) => s.status === "failed") || m.is_error;
      run.status = failed ? "failed" : "passed";
      run.endedAt = Date.now();
      emit({ type: "run.status", runId: run.id, status: run.status });
    }
  }
}

function abortFrom(signal: AbortSignal) {
  const ac = new AbortController();
  if (signal.aborted) ac.abort();
  else signal.addEventListener("abort", () => ac.abort(), { once: true });
  return ac;
}
