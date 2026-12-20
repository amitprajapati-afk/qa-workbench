"use client";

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
  const bars = banners(run);
  const queued = run ? queueLabel(run.status, queuePosition) : "";
  const cost = costLabel(run?.costUsd, run?.costEstimated);

  return (
    <main className="grid h-screen grid-rows-[auto_auto_1fr_auto_auto] gap-3 p-3">
      <header className="flex items-baseline gap-4 px-1">
        <h1 className="text-lg font-medium">QA Workbench</h1>
        <span className="text-sm text-dim">
          {run ? `${run.project} / ${run.env} / run ${run.id}` : "no active run"}
        </span>
        {run?.envKind === "production" && (
          <span className="rounded bg-fail px-2 py-0.5 text-xs font-semibold tracking-wide text-paper">PRODUCTION</span>
        )}
        {queued && <span className="text-sm text-amber">{queued}</span>}
        {cost && <span className="text-sm text-dim">{cost}</span>}
        <span className="flex-1" />
        <span className={`text-sm ${connected ? "text-pass" : "text-fail"}`}>
          {connected ? "Agent connected" : "Agent offline"}
        </span>
      </header>

      <div className="space-y-1 empty:hidden">
        {bars.map((b) => (
          <div
            key={b.tone}
            role="status"
            className={
              b.tone === "production"
                ? "rounded-md bg-amber px-3 py-1.5 text-sm font-semibold text-ink"
                : "rounded-md border border-amber px-3 py-1 text-sm font-medium text-amber"
            }
          >
            {b.text}
          </div>
        ))}
      </div>

      <section className="grid min-h-0 grid-cols-1 gap-3 lg:grid-cols-[3fr_2fr]">
        <div className="grid min-h-0 grid-rows-[1fr_auto] gap-3">
          <BrowserView frame={frame} busy={busy} />
          <AgentLog log={log} />
        </div>
        <StepTape run={run} pendingApproval={pendingApproval} onApprove={approve} onReject={reject} />
      </section>

      <div className="space-y-1 empty:hidden">
        <OtherRuns runs={otherRuns} />
        {projectFileErrors.length > 0 && (
          <p className="px-1 text-xs text-dim">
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
    <div className="rounded-lg border border-seam bg-panel px-3 py-2 text-xs text-dim">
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
    <div className="max-h-28 overflow-y-auto rounded-lg border border-seam bg-panel px-3 py-2 font-mono text-xs text-dim">
      {last.map((l, i) => (
        <p key={l.at + i} className="truncate">
          <span className="text-dim/60">{l.kind === "tool" ? "tool" : l.kind === "text" ? "agent" : "log "}</span>{" "}
          {l.body}
        </p>
      ))}
    </div>
  );
}
