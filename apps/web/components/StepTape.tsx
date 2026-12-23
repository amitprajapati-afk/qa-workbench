"use client";

import { useEffect, useRef, useState } from "react";
import type { Run, Step } from "@/lib/useWorkbench";

const badge: Record<Step["status"], { cls: string; icon: string; label: string }> = {
  pending: { cls: "bg-card text-soft", icon: "", label: "Waiting" },
  running: { cls: "bg-primary text-white running-dot", icon: "▶", label: "Running" },
  awaiting_approval: { cls: "bg-sun text-ink", icon: "!", label: "Needs approval" },
  passed: { cls: "bg-mint text-white", icon: "✓", label: "Passed" },
  failed: { cls: "bg-coral text-white", icon: "✕", label: "Failed" },
  skipped: { cls: "bg-card text-soft", icon: "–", label: "Skipped" },
};

/** The step list: each planned step with a colored status badge, plus a progress bar. */
export function StepTape({
  run,
  pendingApproval = null,
  onApprove,
  onReject,
  onCollapse,
}: {
  run: Run | null;
  pendingApproval?: number | null;
  onApprove?: (index: number) => Promise<void>;
  onReject?: (index: number) => Promise<void>;
  onCollapse?: () => void;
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
  const activeRef = useRef<HTMLLIElement | null>(null);
  const activeIndex = run?.steps.find((s) => s.status === "running" || s.status === "awaiting_approval")?.index;
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [activeIndex, run?.status]);
  const done = run ? run.steps.filter((s) => s.status === "passed" || s.status === "skipped").length : 0;
  const pct = run && run.steps.length ? Math.round((done / run.steps.length) * 100) : 0;
  const barColor = run?.status === "failed" || run?.status === "error" ? "bg-coral" : run?.status === "passed" ? "bg-mint" : "bg-primary";

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border-2 border-line bg-card shadow-pop">
      <header className="border-b-2 border-line bg-pink/40 px-4 py-3">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-xl font-extrabold">Test steps</h2>
          <div className="flex items-center gap-2">
            {run && <RunMark status={run.status} count={run.steps} error={run.error} />}
            {onCollapse && (
              <button
                onClick={onCollapse}
                title="Hide test steps"
                aria-label="Hide test steps"
                className="flex h-8 w-8 items-center justify-center rounded-lg border-2 border-line bg-card font-extrabold shadow-pop-sm transition active:translate-x-[2px] active:translate-y-[2px] active:shadow-none"
              >
                »
              </button>
            )}
          </div>
        </div>
        {run && run.steps.length > 0 && (
          <div className="mt-2 h-3 overflow-hidden rounded-full border-2 border-line bg-card">
            <div className={`h-full transition-all duration-500 ${barColor}`} style={{ width: `${pct}%` }} />
          </div>
        )}
      </header>

      <ol className="flex-1 space-y-2 overflow-y-auto p-3">
        {!run && (
          <li className="rounded-xl border-2 border-dashed border-line/40 p-4 text-center text-soft">
            Steps will appear here once you start a test.
          </li>
        )}
        {run && run.status === "planning" && run.steps.length === 0 && (
          <li className="flex items-center gap-3 rounded-xl border-2 border-line bg-sky/30 p-3">
            <span className="running-dot h-3 w-3 rounded-full bg-primary" />
            Reading your instruction and writing the plan…
          </li>
        )}
        {run?.steps.map((s) => {
          const b = badge[s.status];
          const active = s.status === "running" || s.status === "awaiting_approval";
          return (
            <li
              key={s.index}
              ref={s.index === activeIndex ? activeRef : undefined}
              className={`rise flex gap-3 rounded-xl border-2 p-3 ${
                active ? "border-line bg-sun/20 shadow-pop-sm" : s.status === "failed" ? "border-coral bg-coral/10" : "border-line/20 bg-card"
              }`}
            >
              <span
                title={b.label}
                className={`flex h-8 w-8 flex-none items-center justify-center rounded-full border-2 border-line text-sm font-extrabold ${b.cls}`}
              >
                {b.icon || s.index}
              </span>
              <div className="min-w-0 flex-1">
                <p className={`font-medium ${s.status === "skipped" ? "text-soft line-through" : ""}`}>{s.text}</p>
                {s.note && <p className="mt-0.5 text-sm text-soft">{s.note}</p>}
                {s.status === "awaiting_approval" && s.index === pendingApproval && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => decide(onApprove, s.index)}
                      disabled={deciding}
                      className="rounded-lg border-2 border-line bg-mint px-4 py-1 text-sm font-bold text-white shadow-pop-sm transition active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:opacity-50"
                    >
                      ✓ Approve
                    </button>
                    <button
                      onClick={() => decide(onReject, s.index)}
                      disabled={deciding}
                      className="rounded-lg border-2 border-line bg-card px-4 py-1 text-sm font-bold text-coral shadow-pop-sm transition active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:opacity-50"
                    >
                      ✕ Reject
                    </button>
                    {decideError && <span className="text-sm text-coral">{decideError}</span>}
                  </div>
                )}
                {s.locator && (
                  <p className="mt-1 truncate font-mono text-xs text-soft" title={s.locator}>
                    {s.locator}
                  </p>
                )}
              </div>
            </li>
          );
        })}
        {run?.error && (
          <li className="rounded-xl border-2 border-coral bg-coral/10 p-3 font-medium text-coral">{run.error}</li>
        )}
      </ol>
    </div>
  );
}

function RunMark({ status, count, error }: { status: Run["status"]; count: Step[]; error?: string | null }) {
  const stopped = typeof error === "string" && /^(run stopped|stopped before start)/.test(error);
  const passed = count.filter((s) => s.status === "passed").length;
  const label =
    status === "planning" ? "Planning"
    : status === "running" ? `${passed} of ${count.length} passed`
    : status === "passed" ? "All steps passed"
    : stopped ? "Stopped by you"
    : status === "awaiting_approval" ? "Waiting for your approval"
    : status === "failed" ? "Stopped on failure"
    : "Run error";
  const tone =
    status === "passed" ? "bg-mint text-white"
    : stopped ? "bg-sun text-ink"
    : status === "failed" || status === "error" ? "bg-coral text-white"
    : status === "awaiting_approval" ? "bg-sun text-ink"
    : "bg-card text-ink";
  return (
    <span className={`rounded-full border-2 border-line px-3 py-0.5 text-sm font-bold ${tone}`}>{label}</span>
  );
}
