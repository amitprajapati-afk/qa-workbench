# QA Workbench — agent instructions

Internal tool for the DevX AI Labs QA team (13 people). Not a product: no billing, no multi-tenancy, no roles
(everyone can see all runs). Binding design: `docs/superpowers/specs/2026-12-20-team-platform-design.md`.

A KaneAI-style bench: author a test in plain English, watch Claude run it live in a real browser,
read each step's result on the tape; export and heal come later (see Roadmap). Targets are **any web
platform** — storefronts, AI chat UIs, internal tools — including **production sites**. Nothing about
a specific client is hardcoded anywhere.

## Public repo — hard rule

This repo is PUBLIC. Never commit `.env`, anything under `projects/` (git-ignored except `.gitkeep`), real client URLs/domains,
local repo paths, storage-state files, or any secret. Use `example.com` in examples. Only
`projects.example.json` and `.env.example` are committed.

## Architecture (as implemented)

```
apps/web            Next.js 15 + Tailwind. One screen: live browser view, step tape, composer
                    (project/env picker or ad-hoc URL), banners, Approve/Reject. Optional Google sign-in.
services/agent      Node/TS. HTTP + WS on :4000 (binds 127.0.0.1 unless HOST is set).
runs/               Per-run JSON + cost-YYYY-MM-DD.json ledger (git-ignored). No test-content DB.
projects/           <name>.json project configs + .auth/ storage-state files (all git-ignored).
```

Inside `services/agent/src`:

- `app.ts` — `createServer(deps)` factory: routes (`POST /runs`, `POST /runs/:id/stop`,
  `POST /runs/:id/steps/:i/approve|reject`, `GET /runs`, `GET /projects`, `GET /ws-ticket`, `GET /health`)
  and the WS at `/ws`. `server.ts` is the thin entrypoint: it loads the root `.env` (real env vars win), resolves
  `runs/` and `projects/` from the **repo root** via `paths.ts` (never the cwd; `RUNS_DIR`/`PROJECTS_DIR` override),
  logs the dirs + project count (warns when zero), and wires real dependencies. `GET /projects` returns
  `{projects, errors}`: one bad file does not hide the others (generic error, detail only in the server log).
- `agent.ts` — Claude Agent SDK loop. Playwright MCP drives the browser over CDP; an in-process MCP
  server (`workbench`) exposes `report_plan`, `report_step`, `fill_secret` so progress is structured
  (the UI never parses prose). `maxTurns` 80, per-run timeout `RUN_TIMEOUT_MS`. Session options are built in
  `agentOptions.ts`: `settingSources: []`, `strictMcpConfig`, no plugins/skills/agents (the operator's
  personal Claude Code config must never load: its hooks would see unredacted tool output), `permissionMode:
  "dontAsk"`, model from `AGENT_MODEL` (default `claude-sonnet-5-5`), pinned local `@playwright/mcp` with a
  minimal env (`PATH`, `HOME`). The first SDK `system`/`init` message is logged server-side (tools, MCP
  servers, plugins, permission mode, model): check it on the live smoke run. `finalStatus.ts`: a run passes
  only if there is a plan and every step is passed/skipped.
- `browser/provider.ts` — `BrowserProvider.acquire(runId, {storageState?})` → `{cdpEndpoint, release()}`.
  `LocalChromiumProvider` launches **one Chromium per run** (free port, own temp profile, killed on
  end/abort). Mock-keychain flags are already applied (no macOS keychain prompts). Swap the provider
  to move off the Mac; do not rewrite callers.
- `runQueue.ts` — `MAX_CONCURRENT_RUNS`; extra runs wait (`run.queued` events, UI shows "queued").
- `cost.ts` — token usage → `costUsd` per run; `CostLedger` persists daily total; `DAILY_COST_CAP_USD`
  returns 429 on new runs and is re-checked when a queued run is dequeued. Aborted/timed-out runs get an
  estimate (`costEstimated`) from `COST_*_PER_MTOK`.
- Production guard (`projects.ts`, `approvals.ts`, `stepGuard.ts`, `toolPolicy.ts`): each env has
  `kind` (`test`|`production`, **default `production`**) and `readOnly`. The plan marks data-changing
  steps `mutating: true`. On production they pause (`awaiting_approval`) until a human approves in the UI
  (gate = min(15 min, `RUN_TIMEOUT_MS` − 60 s), floor 30 s, so it expires before the run timeout); on `readOnly` they fail with "refused". A reject/refuse, or a step the model itself reports failed, halts the run; the approver's identity is recorded in the step note. Enforcement is not
  prompt-only: SDK options use `tools: []` (no built-ins) plus a catch-all PreToolUse hook that denies
  everything except the three `mcp__workbench__*` tools and an explicit list of 13 `mcp__playwright__browser_*` tools (`toolPolicy.ts`; unknown Playwright tools are denied; the hooks fail closed) and applies the step guard (a step must
  be `running` before browser actions on production/readOnly envs). Known limit: a mutating step the
  model fails to flag is undetectable.
- Redaction (`redact.ts`, `sinks.ts`, `toolPolicy.ts`): secrets (values of env vars named in the
  project's `credentials`) are masked on every sink — WS events, `runs/*.json`, `GET /runs`, and
  Playwright tool output via a PostToolUse hook before the model sees it. Exact-substring match only.
- Identity (`identity.ts`, `requestGuard.ts`): **auth off by default** (`DEV_USER`, localhost-only). With
  auth off the request guard rejects foreign `Origin`, non-loopback `Host` (DNS rebinding) and non-JSON
  POSTs. With `AUTH_ENABLED=true` (hosted) the web app proxies to the agent with `X-Workbench-Secret` +
  `X-Workbench-User`; the browser WS uses a single-use 30 s ticket from `/ws-ticket`; browser origins must be
  in `ALLOWED_ORIGINS` (empty = all rejected). The agent refuses to start with auth on and no
  `AGENT_SHARED_SECRET`. Sign-in is Google via NextAuth, restricted to `ALLOWED_EMAIL_DOMAIN`.
- Persistence (`persistQueue.ts`): run files are written per run in order (tmp file + rename); a failed write
  is logged, never thrown.
- `retention.ts` — on start, deletes `runs/<id>.json` older than `RUN_RETENTION_DAYS` (never `cost-*`).
  `storageState.ts` / `recordLogin.ts` — storage-state resolution (must stay inside `projects/`) and the
  `npm run record-login` helper. `screencast.ts` — second CDP session, JPEG frames → WS.

## Secrets model

Credentials never reach the model. Logins use either a per-env Playwright **storageState** file (recorded
once with `npm run record-login -- <project> <env>`, applied when the browser is acquired; a missing or
unreadable file fails the run, never runs unauthenticated) or the **`fill_secret`** tool, which takes a
field label and a secret *name*; the server resolves name → env var (`credentials` map in the project
file) → value and fills it over CDP. `GET /projects` exposes only names, kinds and `readOnly`.

## Conventions

- TypeScript everywhere, ESM, strict. Tests are vitest (`npm test` in each package).
- Generated Playwright locators: test-id first (project `testIdAttribute`), then role/text. Never
  hand-written CSS/XPath.
- The agent stops at the first failed step; it does not improvise recovery.
- **Event protocol** lives in `services/agent/src/types.ts` and is mirrored in
  `apps/web/lib/useWorkbench.ts`. Change both together. UI state is the pure `reduceEvent` in
  `apps/web/lib/runState.ts`: every run-scoped event is filtered by `runId === myRunId`.
- UI stays on the tokens in `tailwind.config.ts` (chassis / panel / paper / amber / pass / fail); the step
  tape is the one expressive element. No localStorage for run state; the agent service is the source of truth.
- Existing skills (`playwright-test-generator`, `api-test-forge`, ...) are to be wired in as sub-agents,
  not rewritten. Never auto-merge a healed test.

## Roadmap

- **P1 foundation (this branch; built):** projects, per-run browser provider, run queue, cost ledger + cap,
  production guard, redaction, identity seam, project/env picker UI.
- **P2:** plan review/edit before execution, pause + inject step, export to a Playwright spec (saved
  under the project repo or `exports/`), "Commit to repo" PR, plain-English **judge** assertions for
  non-deterministic AI replies. **Not built.**
- **P3:** test manager backed by the project repo (git = history), run history, embedded trace viewer,
  deterministic spec reruns. **Not built.**
- **P4:** Claude-written RCA on failure, Heal via Playwright Healer with a diff a human accepts. **Not built.**

Not built yet either: the `repo`/`conventions` fields are only read to inject a conventions file into the
prompt (`repo` + relative `conventions` path); nothing writes to a repo.

## Running locally

```
cp .env.example .env            # add ANTHROPIC_API_KEY yourself
cd services/agent && npm i && npm run browsers && npm run dev
cd apps/web && npm i && npm run dev      # open http://localhost:3000
```

See `README.md` for project config, env vars and hosting. No Docker setup yet.

## Known gaps / deferred

- Screenshots and image blocks cannot be redacted (pixels); redaction is exact-substring only (escaped or
  URL-encoded forms are missed).
- A mutating step the model doesn't flag cannot be caught by the guard; use `readOnly` + review on production.
- The run timeout keeps ticking during an approval wait; the gate timeout is derived to stay below it.
- The UI shows only the run started in that tab (other users' runs appear read-only under "Active runs"); a reloaded tab does not re-adopt its run.
- Hosted mode needs `ALLOWED_ORIGINS` (agent) and `NEXT_PUBLIC_AGENT_WS` / `NEXT_PUBLIC_AUTH_ENABLED`
  (web, **build time**); the web UI cannot show the target host in the project dropdown.
- With auth off, only `localhost:4000` / `127.0.0.1:4000` Hosts work (no `[::1]`, LAN IP or trailing-dot host).
- Live end-to-end verification (real model + browser runs, concurrency, production guard, cap) has not been done yet.
