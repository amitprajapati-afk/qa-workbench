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
  const [open, setOpen] = useState(true);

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

  const field =
    "rounded-lg border-2 border-line bg-card px-3 py-1.5 font-medium text-ink shadow-pop-sm disabled:opacity-60";
  const examples = [
    "Log in, add the first product to the cart and check the cart badge shows 1.",
    "Open the homepage and check the main navigation links all load.",
    "Search for a product, open it, and verify the price and title are shown.",
  ];

  if (!open) {
    return (
      <div className="flex items-center gap-3 rounded-xl border-2 border-line bg-card px-4 py-2 shadow-pop">
        <button
          onClick={() => setOpen(true)}
          title="Show the test box"
          aria-label="Show the test box"
          className="flex h-8 w-8 flex-none items-center justify-center rounded-lg border-2 border-line bg-sky/50 font-extrabold shadow-pop-sm"
        >
          ˄
        </button>
        <span className="font-display text-lg font-extrabold">Describe your test</span>
        <span className="min-w-0 flex-1 truncate text-sm text-soft">{prompt || "Nothing written yet"}</span>
        {error && <span className="text-sm font-extrabold text-coral">{error}</span>}
        {busy && (
          <button
            onClick={onStop}
            className="rounded-xl border-2 border-line bg-coral px-4 py-1 font-display font-extrabold text-white shadow-pop-sm"
          >
            ■ Stop run
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-xl border-2 border-line bg-card p-4 shadow-pop">
      <div className="mb-1 flex items-center justify-between">
        <label className="font-display text-lg font-extrabold" htmlFor="prompt">
          Describe your test
        </label>
        <button
          onClick={() => setOpen(false)}
          title="Hide the test box"
          aria-label="Hide the test box"
          className="flex h-8 w-8 items-center justify-center rounded-lg border-2 border-line bg-card font-extrabold shadow-pop-sm transition"
        >
          ˅
        </button>
      </div>
      <textarea
        id="prompt"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
        }}
        rows={2}
        disabled={busy}
        placeholder="Log in as a guest, add the Transit Backpack to cart, apply a BXGY offer, go to checkout and verify the order ID appears after Pay."
        className="w-full resize-none rounded-xl border-2 border-line bg-cream/60 px-3 py-2 text-ink placeholder:text-soft/70 disabled:opacity-60"
      />
      {!busy && !prompt && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-sm font-extrabold text-soft">Try:</span>
          {examples.map((ex, i) => (
            <button
              key={ex}
              type="button"
              onClick={() => setPrompt(ex)}
              className={`max-w-xs truncate rounded-full border-2 border-line px-3 py-0.5 text-sm font-medium transition hover:-translate-y-0.5 ${
                ["bg-sky/50", "bg-pink/50", "bg-sun/60"][i]
              }`}
            >
              {ex}
            </button>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-sm font-bold">
          Project
          <select
            value={adhoc ? ADHOC : (project?.name ?? "")}
            onChange={(e) => {
              setChoice(e.target.value);
              setEnvChoice("");
            }}
            disabled={busy}
            className={field}
          >
            {projects.map((p) => (
              <option key={p.name} value={p.name}>
                {p.name}
              </option>
            ))}
            <option value={ADHOC}>Any website (paste URL)</option>
          </select>
        </label>
        {adhoc ? (
          <label className="flex items-center gap-2 text-sm font-bold">
            Website
            <input
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              disabled={busy}
              placeholder="https://example.com"
              className={`w-64 ${field} placeholder:text-soft/60`}
            />
          </label>
        ) : (
          <label className="flex items-center gap-2 text-sm font-bold">
            Environment
            <select
              value={env?.name ?? ""}
              onChange={(e) => setEnvChoice(e.target.value)}
              disabled={busy}
              className={field}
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
          <span className="text-sm text-soft">
            {projectsError ?? "No saved projects yet. Paste a URL, or add one in `projects/`."}
          </span>
        )}
        <span className="flex-1" />
        {error && <span className="text-sm font-extrabold text-coral">{error}</span>}
        {!busy && <span className="hidden text-xs text-soft sm:inline">⌘ + Enter to run</span>}
        {busy ? (
          <button
            onClick={onStop}
            className="rounded-xl border-2 border-line bg-coral px-6 py-2 font-display text-lg font-extrabold text-white shadow-pop transition active:translate-x-[3px] active:translate-y-[3px] active:shadow-none"
          >
            ■ Stop run
          </button>
        ) : (
          <button
            onClick={submit}
            disabled={!prompt.trim() || !ready}
            className="rounded-xl border-2 border-line bg-primary px-6 py-2 font-display text-lg font-extrabold text-white shadow-pop transition disabled:bg-soft/40 disabled:text-white disabled:shadow-none disabled:hover:translate-y-0"
          >
            ▶ Run test
          </button>
        )}
      </div>
    </div>
  );
}
