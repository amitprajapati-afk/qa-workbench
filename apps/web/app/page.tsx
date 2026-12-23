"use client";

import { useState } from "react";
import { BrowserView } from "@/components/BrowserView";
import { Composer } from "@/components/Composer";
import { StepTape } from "@/components/StepTape";
import { banners, costLabel, queueLabel } from "@/lib/runView";
import { useWorkbench, type Run } from "@/lib/useWorkbench";

export default function Page() {
  const {
    run, frame, log, connected, busy, queuePosition, pendingApproval, otherRuns,
    projects, projectsError, projectFileErrors, start, stop, approve, reject,
  } = useWorkbench();
  const [stepsOpen, setStepsOpen] = useState(true);
  const bars = banners(run);
  const queued = run ? queueLabel(run.status, queuePosition) : "";
  const cost = costLabel(run?.costUsd, run?.costEstimated);

  return (
    <main className="flex h-screen flex-col gap-3 p-3">
      <header className="flex flex-wrap items-center gap-3 px-1">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl border-2 border-line bg-gradient-to-br from-primary via-pink to-sun text-xl font-extrabold text-white shadow-pop-sm">
          ✓
        </span>
        <h1 className="font-display text-2xl font-extrabold">QA Workbench</h1>
        <span className="rounded-full border-2 border-line bg-card px-3 py-0.5 text-sm font-semibold">
          {run ? `${run.project} / ${run.env} · run ${run.id}` : "No active run"}
        </span>
        {run?.envKind === "production" && (
          <span className="rounded-full border-2 border-line bg-coral px-3 py-0.5 text-xs font-extrabold tracking-widest text-white">
            PRODUCTION
          </span>
        )}
        {queued && (
          <span className="rounded-full border-2 border-line bg-sun px-3 py-0.5 text-sm font-bold">{queued}</span>
        )}
        {cost && (
          <span className="rounded-full border-2 border-line bg-sky/60 px-3 py-0.5 text-sm font-bold" title="Claude API cost of this run">{cost}</span>
        )}
        <span className="flex-1" />
        <span
          className={`flex items-center gap-2 rounded-full border-2 border-line px-3 py-0.5 text-sm font-bold ${
            connected ? "bg-mint/25" : "bg-coral/25"
          }`}
        >
          <span className={`h-2.5 w-2.5 rounded-full ${connected ? "bg-mint" : "bg-coral"}`} />
          {connected ? "Agent connected" : "Agent offline"}
        </span>
      </header>

      <div className="space-y-2 empty:hidden">
        {bars.map((b) => (
          <div
            key={b.tone}
            role="status"
            className={
              b.tone === "production"
                ? "flex items-center gap-3 overflow-hidden rounded-xl border-2 border-line bg-sun px-4 py-2 font-bold shadow-pop-sm"
                : "rounded-xl border-2 border-line bg-card px-4 py-2 font-semibold shadow-pop-sm"
            }
          >
            {b.tone === "production" && <span className="stripes h-4 w-10 flex-none rounded border-2 border-line" />}
            {b.text}
          </div>
        ))}
      </div>

      <section className={`grid min-h-0 flex-1 grid-cols-1 gap-4 ${stepsOpen ? "lg:grid-cols-[5fr_2fr]" : "lg:grid-cols-[1fr_auto]"}`}>
        <div className="grid min-h-[420px] grid-rows-[1fr_auto] gap-3">
          <BrowserView frame={frame} busy={busy} />
          <AgentLog log={log} />
        </div>
        {stepsOpen ? (
          <StepTape
            run={run}
            pendingApproval={pendingApproval}
            onApprove={approve}
            onReject={reject}
            onCollapse={() => setStepsOpen(false)}
          />
        ) : (
          <button
            onClick={() => setStepsOpen(true)}
            title="Show test steps"
            className="flex h-full flex-col items-center gap-3 rounded-2xl border-2 border-line bg-pink/40 px-2 py-4 shadow-pop transition hover:-translate-y-0.5"
          >
            <span className="font-extrabold">«</span>
            {pendingApproval !== null && (
              <span className="running-dot flex h-6 w-6 items-center justify-center rounded-full border-2 border-line bg-sun text-sm font-extrabold">!</span>
            )}
            <span className="font-display text-lg font-extrabold [writing-mode:vertical-rl]">
              Test steps{run && run.steps.length ? ` · ${run.steps.filter((s) => s.status === "passed").length}/${run.steps.length}` : ""}
            </span>
          </button>
        )}
      </section>

      <div className="space-y-1 empty:hidden">
        <OtherRuns runs={otherRuns} />
        {projectFileErrors.length > 0 && (
          <p className="px-1 text-xs text-soft">
            {projectFileErrors.length} project file{projectFileErrors.length === 1 ? "" : "s"} could not be loaded
            ({projectFileErrors.map((e) => e.file).join(", ")}); see the agent log.
          </p>
        )}
      </div>

      <Composer busy={busy} projects={projects} projectsError={projectsError} onStart={start} onStop={stop} />
    </main>
  );
}

function OtherRuns({ runs }: { runs: Run[] }) {
  if (runs.length === 0) return null;
  return (
    <div className="rounded-xl border-2 border-line bg-card px-3 py-2 text-xs text-soft shadow-pop-sm">
      <p className="mb-1 font-medium">Active runs (read-only)</p>
      <ul>
        {runs.map((r) => (
          <li key={r.id} className="truncate">
            {r.user} · {r.project} / {r.env} · {r.status.replace("_", " ")}
          </li>
        ))}
      </ul>
    </div>
  );
}

function AgentLog({ log }: { log: { at: number; kind: string; body: string }[] }) {
  const last = log.slice(-4);
  if (last.length === 0) return null;
  return (
    <div className="max-h-28 overflow-y-auto rounded-xl border-2 border-line bg-ink px-3 py-2 font-mono text-xs text-cream/80 shadow-pop-sm">
      {last.map((l, i) => (
        <p key={l.at + i} className="truncate">
          <span className="text-sun">{l.kind === "tool" ? "tool" : l.kind === "text" ? "agent" : "log "}</span>{" "}
          {l.body}
        </p>
      ))}
    </div>
  );
}
