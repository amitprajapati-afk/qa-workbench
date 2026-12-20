"use client";

import { useState } from "react";

const CLIENTS: string[] = []; // add client names here // M3: read from /clients via the agent service
const ENVS = ["uat", "staging"];

export function Composer({
  busy,
  onStart,
  onStop,
}: {
  busy: boolean;
  onStart: (prompt: string, client: string, env: string) => Promise<void>;
  onStop: () => Promise<void>;
}) {
  const [prompt, setPrompt] = useState("");
  const [client, setClient] = useState(CLIENTS[0] ?? "");
  const [env, setEnv] = useState(ENVS[0]);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!prompt.trim() || busy) return;
    setError(null);
    try {
      await onStart(prompt.trim(), client, env);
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
        <Select value={client} onChange={setClient} options={CLIENTS} label="Client" />
        <Select value={env} onChange={setEnv} options={ENVS} label="Environment" />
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
            disabled={!prompt.trim()}
            className="rounded-md bg-amber px-4 py-2 text-sm font-medium text-ink hover:brightness-110 disabled:opacity-40"
          >
            Run test
          </button>
        )}
      </div>
    </div>
  );
}

function Select({
  value,
  onChange,
  options,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  label: string;
}) {
  return (
    <label className="flex items-center gap-2 text-sm text-dim">
      {label}
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-md border border-seam bg-ink px-2 py-1 text-paper"
      >
        {options.map((o) => (
          <option key={o}>{o}</option>
        ))}
      </select>
    </label>
  );
}
