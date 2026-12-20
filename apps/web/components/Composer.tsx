"use client";

import { useState } from "react";
import type { ProjectInfo } from "@/lib/useWorkbench";
import { buildRunBody } from "@/lib/runView";

const ADHOC = "__adhoc__";

export function Composer({
  busy,
  projects,
  projectsError,
  onStart,
  onStop,
}: {
  busy: boolean;
  projects: ProjectInfo[];
  projectsError?: string | null;
  onStart: (body: Record<string, string>) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const [prompt, setPrompt] = useState("");
  const [choice, setChoice] = useState<string>("");
  const [envChoice, setEnvChoice] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);

  const adhoc = choice === ADHOC || projects.length === 0;
  const project = adhoc ? undefined : (projects.find((p) => p.name === choice) ?? projects[0]);
  const envs = project?.envs ?? [];
  const env = envs.find((e) => e.name === envChoice) ?? envs[0];
  const ready = adhoc ? url.trim().length > 0 : !!project && !!env;

  const submit = async () => {
    if (!prompt.trim() || busy || !ready) return;
    setError(null);
    try {
      await onStart(
        buildRunBody({
          mode: adhoc ? "adhoc" : "project",
          prompt,
          project: project?.name ?? "",
          env: env?.name ?? "",
          url,
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="rounded-lg border border-seam bg-panel p-3">
      <textarea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
        }}
        rows={3}
        disabled={busy}
        placeholder="Log in as a guest, add the Transit Backpack to cart, apply a BXGY offer, go to checkout and verify the order ID appears after Pay."
        className="w-full resize-none rounded-md border border-seam bg-ink px-3 py-2 text-paper placeholder:text-dim/70 disabled:opacity-60"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm text-dim">
          Project
          <select
            value={adhoc ? ADHOC : (project?.name ?? "")}
            onChange={(e) => {
              setChoice(e.target.value);
              setEnvChoice("");
            }}
            disabled={busy}
            className="rounded-md border border-seam bg-ink px-2 py-1 text-paper"
          >
            {projects.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
            <option value={ADHOC}>Ad-hoc URL</option>
          </select>
        </label>
        {adhoc ? (
          <label className="flex items-center gap-2 text-sm text-dim">
            Or paste a URL
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              disabled={busy}
              placeholder="https://example.com"
              className="w-64 rounded-md border border-seam bg-ink px-2 py-1 text-paper placeholder:text-dim/70"
            />
          </label>
        ) : (
          <label className="flex items-center gap-2 text-sm text-dim">
            Environment
            <select
              value={env?.name ?? ""}
              onChange={(e) => setEnvChoice(e.target.value)}
              disabled={busy}
              className="rounded-md border border-seam bg-ink px-2 py-1 text-paper"
            >
              {envs.map((e) => (
                <option key={e.name} value={e.name}>
                  {e.name}
                  {e.kind === "production" ? " (production)" : ""}
                  {e.readOnly ? " · read-only" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {projects.length === 0 && (
          <span className="text-sm text-dim">
            {projectsError ?? "No projects yet. Paste a URL or add one in `projects/`"}
          </span>
        )}
        <span className="flex-1" />
        {error && <span className="text-sm text-fail">{error}</span>}
        {busy ? (
          <button
            onClick={onStop}
            className="rounded-md border border-fail px-4 py-2 text-sm text-fail hover:bg-fail/10"
          >
            Stop run
          </button>
        ) : (
          <button
            onClick={submit}
            disabled={!prompt.trim() || !ready}
            className="rounded-md bg-amber px-4 py-2 text-sm font-medium text-ink hover:brightness-110 disabled:opacity-40"
          >
            Run test
          </button>
        )}
      </div>
    </div>
  );
}
