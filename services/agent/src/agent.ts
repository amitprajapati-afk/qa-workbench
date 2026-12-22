import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { envNumber } from "./env.js";
import type { EnvConfig, Project } from "./projects.js";
import type { Run, Step, WorkbenchEvent } from "./types.js";
import { RunCostTracker, type CostSink } from "./cost.js";
import type { ApprovalGate } from "./approvals.js";
import { canSetPlan, guardReportStep, newGuardState } from "./stepGuard.js";
import { buildToolPolicy } from "./toolPolicy.js";
import { collectSecrets } from "./redact.js";
import { makeFillSecret } from "./fillSecret.js";
import { buildSessionOptions } from "./agentOptions.js";
import { finalStatus } from "./finalStatus.js";
import { describeSecrets } from "./secretsPrompt.js";

type Emit = (e: WorkbenchEvent) => void;

async function loadConventions(project?: Project): Promise<string> {
  if (!project?.repo || !project.conventions) return "";
  try {
    return await readFile(path.join(project.repo, project.conventions), "utf8");
  } catch {
    return "";
  }
}

function systemPrompt(run: Run, project: Project | undefined, env: EnvConfig, conventions: string) {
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
5. In report_plan, set "mutating": true on every step that changes data: checkout or payment,
   delete, forms that send email or create records, account changes. Never use real payment
   details. ${
     env.testPaymentNote
       ? `Test payment instructions for this environment: ${env.testPaymentNote}`
       : "Stop at the payment screen; do not submit a payment."
   }
   ${
     run.envKind === "production"
       ? "This is a PRODUCTION environment: mutating steps pause for human approval after you report them as running (the call blocks until a reviewer decides)."
       : "Mutating steps may run without approval on this environment."
   }
   ${run.readOnly ? "This environment is READ-ONLY: mutating steps are refused and fail the run." : ""}
   When in doubt, mark the step mutating: true. Final-submit actions (Place order, Pay, Submit,
   Send, Delete, Save changes, Confirm) always belong to a step flagged mutating.
   Never perform a data-changing action under a step you did not flag mutating. Re-planning is
   not allowed (report_plan works once): report the step failed instead.
   Browser tools are DENIED until a step is reported "running": call report_step with status
   "running" BEFORE touching the browser, for every step, one step at a time.
   A step that is refused or rejected is a failure: report it and STOP.
   Never ask for, type or guess credentials. To enter a password or other secret, call
   fill_secret with the field label and the secret NAME (never a value); the value is filled
   by the server and you will never see it. Use the same step-running rule as for browser tools.
   ${describeSecrets(project, process.env)}
6. If a step fails, report it, then STOP. Do not improvise recovery — a human reviews it.
7. When all steps pass, finish with a short summary of what was verified.

${conventions ? `Repo conventions (CLAUDE.md):\n${conventions}` : ""}`;
}

export async function runAgent(
  run: Run,
  project: Project | undefined,
  env: EnvConfig,
  emit: Emit,
  signal: AbortSignal,
  cdpEndpoint: string,
  ledger: CostSink,
  gate: ApprovalGate,
) {
  const conventions = await loadConventions(project);

  const steps: Step[] = [];
  const guardState = newGuardState();
  const secrets = collectSecrets(project, process.env); // same set the server sinks redact with
  const findStep = (i: number) => steps.find((s) => s.index === i);

  // In-process MCP server: gives the model a structured channel to report
  // progress, so the UI never has to parse prose.
  const fillSecret = makeFillSecret({
    project,
    getSteps: () => steps,
    getCtx: () => ({ envKind: run.envKind, readOnly: run.readOnly, ...guardState }),
    cdpEndpoint,
    env: process.env,
  });
  const reporter = createSdkMcpServer({
    name: "workbench",
    version: "0.1.0",
    tools: [
      tool(
        "report_plan",
        "Report the full ordered list of test steps before execution begins.",
        { steps: z.array(z.object({ text: z.string().min(1), mutating: z.boolean().optional() })).min(1) },
        async ({ steps: planned }) => {
          if (guardState.halted || !canSetPlan(steps)) {
            return {
              content: [{ type: "text" as const, text: "A plan can only be set once per run and re-planning is not allowed. Report the step failed instead." }],
              isError: true,
            };
          }
          planned.forEach((p, i) =>
            steps.push({ index: i + 1, text: p.text, status: "pending", ...(p.mutating ? { mutating: true } : {}) }),
          );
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
          const g = await guardReportStep({ run, step, status, note, locator, gate, emit, state: guardState });
          return { content: [{ type: "text" as const, text: g.message }], ...(g.proceed ? {} : { isError: true }) };
        },
      ),
      tool(
        "fill_secret",
        "Fill a login/secret field on the current page with a stored secret, referenced by NAME. The value is never shown to you.",
        { label: z.string().min(1), secretName: z.string().min(1) },
        async (args) => fillSecret(args),
      ),
    ],
  });

  const stream = query({
    prompt: run.prompt,
    options: {
      systemPrompt: systemPrompt(run, project, env, conventions),
      ...buildSessionOptions({
        cdpEndpoint,
        env: process.env,
        mcpServers: { workbench: reporter },
        abortController: abortFrom(signal),
      }),
      ...buildToolPolicy(() => ({ envKind: run.envKind, readOnly: run.readOnly, steps, secrets, ...guardState })),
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
  let loggedInit = false;
  try {
  for await (const msg of stream) {
    const m = msg as any;
    if (m.type === "system" && m.subtype === "init" && !loggedInit) {
      loggedInit = true;
      logInit(run.id, m); // server-side only; never broadcast
    } else if (m.type === "assistant") {
      costs.addUsage(m.message?.usage, typeof m.message?.id === "string" ? m.message.id : undefined);
      for (const block of m.message?.content ?? []) {
        if (block.type === "text" && block.text?.trim()) {
          emit({ type: "agent.text", runId: run.id, text: block.text });
        } else if (block.type === "tool_use") {
          emit({ type: "agent.tool", runId: run.id, name: block.name, input: block.input });
        }
      }
    } else if (m.type === "result") {
      await costs.onResult(m);
      const fin = finalStatus(steps, Boolean(m.is_error));
      run.status = fin.status;
      if (fin.error) run.error = fin.error;
      run.endedAt = Date.now();
      emit({ type: "run.status", runId: run.id, status: run.status, ...(fin.error ? { error: fin.error } : {}) });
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

/** Server-side log of what the SDK session actually loaded (names only, no values), to confirm lockdown on a live run. */
export function logInit(runId: string, m: any, log: (line: string) => void = console.log) {
  log(
    `[run ${runId}] sdk init: ${JSON.stringify({
      model: m?.model,
      permissionMode: m?.permissionMode,
      tools: m?.tools,
      mcp_servers: m?.mcp_servers,
      plugins: m?.plugins?.map?.((p: any) => p?.name),
      skills: m?.skills,
      agents: m?.agents,
    })}`,
  );
}
