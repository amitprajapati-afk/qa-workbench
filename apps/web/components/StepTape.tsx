"use client";

import { useState } from "react";
import type { Run, Step } from "@/lib/useWorkbench";

const dot: Record<Step["status"], string> = {
  pending: "bg-dim/40",
  running: "bg-amber running-dot",
  awaiting_approval: "bg-amber",
  passed: "bg-pass",
  failed: "bg-fail",
  skipped: "bg-dim",
};

/**
 * The step tape: a light strip of ruled paper, like a chart recorder,
 * on which each planned step is printed and marked as it runs.
 */
export function StepTape({
  run,
  pendingApproval = null,
  onApprove,
  onReject,
}: {
  run: Run | null;
  pendingApproval?: number | null;
  onApprove?: (index: number) => Promise<void>;
  onReject?: (index: number) => Promise<void>;
}) {
  const [decideError, setDecideError] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false); // both buttons are disabled while a decision is in flight
  const decide = async (fn: ((i: number) => Promise<void>) | undefined, index: number) => {
    if (deciding) return;
    setDeciding(true);
    setDecideError(null);
    try {
      await fn?.(index);
    } catch (e) {
      setDecideError(e instanceof Error ? e.message : String(e));
    } finally {
      setDeciding(false);
    }
  };
  return (
    <div className="tape flex h-full flex-col overflow-hidden rounded-lg text-ink">
      <header className="flex items-baseline justify-between border-b border-ink/15 px-4 py-3">
        <h2 className="text-sm font-medium">Steps</h2>
        {run && <RunMark status={run.status} count={run.steps} />}
      </header>

      <ol className="flex-1 overflow-y-auto px-4 py-2">
        {!run && <li className="py-3 text-sm text-ink/60">No run yet.</li>}
        {run && run.status === "planning" && run.steps.length === 0 && (
          <li className="py-3 text-sm text-ink/60">Reading your instruction and writing the plan.</li>
        )}
        {run?.steps.map((s) => (
          <li key={s.index} className="flex gap-3 py-[6px] leading-7">
            <span className={`mt-[9px] h-[10px] w-[10px] flex-none rounded-full ${dot[s.status]}`} />
            <span className="w-6 flex-none tabular-nums text-ink/50">{s.index}</span>
            <div className="min-w-0 flex-1">
              <p className={s.status === "skipped" ? "text-ink/50 line-through" : ""}>{s.text}</p>
              {s.note && <p className="text-sm text-ink/70">{s.note}</p>}
              {s.status === "awaiting_approval" && s.index === pendingApproval && (
                <div className="mt-1 flex items-center gap-2">
                  <button
                    onClick={() => decide(onApprove, s.index)}
                    disabled={deciding}
                    className="rounded-md bg-amber px-3 py-0.5 text-sm font-medium text-ink hover:brightness-110 disabled:opacity-50"
                  >
                    Approve
                  </button>
                  <button
                    onClick={() => decide(onReject, s.index)}
                    disabled={deciding}
                    className="rounded-md border border-fail px-3 py-0.5 text-sm text-fail hover:bg-fail/10 disabled:opacity-50"
                  >
                    Reject
                  </button>
                  {decideError && <span className="text-sm text-fail">{decideError}</span>}
                </div>
              )}
              {s.locator && (
                <p className="truncate font-mono text-xs text-ink/60" title={s.locator}>
                  {s.locator}
                </p>
              )}
            </div>
          </li>
        ))}
        {run?.error && <li className="py-3 text-sm text-fail">{run.error}</li>}
      </ol>
    </div>
  );
}

function RunMark({ status, count }: { status: Run["status"]; count: Step[] }) {
  const passed = count.filter((s) => s.status === "passed").length;
  const label =
    status === "planning" ? "Planning"
    : status === "running" ? `${passed} of ${count.length} passed`
    : status === "passed" ? "All steps passed"
    : status === "failed" ? "Stopped on failure"
    : "Run error";
  const tone =
    status === "passed" ? "text-pass" : status === "failed" || status === "error" ? "text-fail" : "text-ink/70";
  return <span className={`text-sm ${tone}`}>{label}</span>;
}
