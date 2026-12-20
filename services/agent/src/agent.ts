import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { envNumber } from "./env.js";
import type { EnvConfig, Project } from "./projects.js";
import type { Run, Step, WorkbenchEvent } from "./types.js";
import { RunCostTracker, type CostSink } from "./cost.js";

type Emit = (e: WorkbenchEvent) => void;

async function loadConventions(project?: Project): Promise<string> {
  if (!project?.repo || !project.conventions) return "";
  try {
    return await readFile(path.join(project.repo, project.conventions), "utf8");
  } catch {
    return "";
  }
}

function systemPrompt(run: Run, project: Project | undefined, conventions: string) {
  return `You are an end-to-end QA test agent working inside an internal workbench.
Target: project "${run.project}", environment "${run.env}", base URL ${run.url}.
Test-id attribute used in this codebase: ${project?.testIdAttribute ?? "data-testid"}.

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

export async function runAgent(
  run: Run,
  project: Project | undefined,
  _env: EnvConfig,
  emit: Emit,
  signal: AbortSignal,
  cdpEndpoint: string,
  ledger: CostSink,
) {
  const conventions = await loadConventions(project);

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
      systemPrompt: systemPrompt(run, project, conventions),
      mcpServers: {
        workbench: reporter,
        playwright: {
          command: "npx",
          args: ["-y", "@playwright/mcp@latest", "--cdp-endpoint", cdpEndpoint],
        },
      },
      allowedTools: ["mcp__workbench__*", "mcp__playwright__*"],
      permissionMode: "bypassPermissions",
      maxTurns: 80,
      abortController: abortFrom(signal),
    },
  });

  const costs = new RunCostTracker(
    run,
    {
      inputPerMTok: envNumber("COST_INPUT_PER_MTOK", 3, { min: 0 }),
      outputPerMTok: envNumber("COST_OUTPUT_PER_MTOK", 15, { min: 0 }),
    },
    ledger,
    emit,
  );
  try {
  for await (const msg of stream) {
    const m = msg as any;
    if (m.type === "assistant") {
      costs.addUsage(m.message?.usage);
      for (const block of m.message?.content ?? []) {
        if (block.type === "text" && block.text?.trim()) {
          emit({ type: "agent.text", runId: run.id, text: block.text });
        } else if (block.type === "tool_use") {
          emit({ type: "agent.tool", runId: run.id, name: block.name, input: block.input });
        }
      }
    } else if (m.type === "result") {
      await costs.onResult(m);
      const failed = steps.some((s) => s.status === "failed") || m.is_error;
      run.status = failed ? "failed" : "passed";
      run.endedAt = Date.now();
      emit({ type: "run.status", runId: run.id, status: run.status });
    }
  }
  } finally {
    await costs.finish();
  }
}

function abortFrom(signal: AbortSignal) {
  const ac = new AbortController();
  if (signal.aborted) ac.abort();
  else signal.addEventListener("abort", () => ac.abort(), { once: true });
  return ac;
}
