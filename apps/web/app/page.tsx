"use client";

import { BrowserView } from "@/components/BrowserView";
import { Composer } from "@/components/Composer";
import { StepTape } from "@/components/StepTape";
import { useWorkbench } from "@/lib/useWorkbench";

export default function Page() {
  const { run, frame, log, connected, busy, start, stop } = useWorkbench();

  return (
    <main className="grid h-screen grid-rows-[auto_1fr_auto] gap-3 p-3">
      <header className="flex items-baseline gap-4 px-1">
        <h1 className="text-lg font-medium">QA Workbench</h1>
        <span className="text-sm text-dim">
          {run ? `${run.project} / ${run.env} / run ${run.id}` : "no active run"}
        </span>
        <span className="flex-1" />
        <span className={`text-sm ${connected ? "text-pass" : "text-fail"}`}>
          {connected ? "Agent connected" : "Agent offline"}
        </span>
      </header>

      <section className="grid min-h-0 grid-cols-1 gap-3 lg:grid-cols-[3fr_2fr]">
        <div className="grid min-h-0 grid-rows-[1fr_auto] gap-3">
          <BrowserView frame={frame} busy={busy} />
          <AgentLog log={log} />
        </div>
        <StepTape run={run} />
      </section>

      <Composer busy={busy} onStart={start} onStop={stop} />
    </main>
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
