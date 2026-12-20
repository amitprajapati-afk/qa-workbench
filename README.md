# QA Workbench

Internal test bench for the DevX AI Labs QA team. Type a test in plain English, watch Claude run it live in a
real browser, and read each step's result on the tape. Works against any web platform, including production
sites (with guard rails, below). Plan review, Playwright export, test manager and heal are on the roadmap
(`CLAUDE.md`).

## Quick start

```bash
cp .env.example .env    # then add ANTHROPIC_API_KEY yourself
cd services/agent && npm i && npm run browsers && npm run dev
cd apps/web && npm i && npm run dev      # in a second terminal
```

Open http://localhost:3000. `npm run browsers` downloads Chromium once. Each run gets its own Chromium.

The agent finds the repo root from its own source location (not from the directory you start it in), loads the root
`.env` (variables already set in the real environment win over `.env`), and on startup logs which projects and runs
directories it uses and how many projects it loaded. It prints a loud warning when no project loaded.

## Layout

| Path | What |
|---|---|
| `apps/web` | Next.js UI: live browser view, step tape, composer, approvals |
| `services/agent` | Claude Agent SDK loop, Playwright MCP, per-run browser provider, HTTP/WS API on :4000 |
| `projects/` | Your project configs (`<name>.json`) and `.auth/` storage states. Everything in it except `.gitkeep` is git-ignored |
| `runs/` | Per-run JSON and the daily cost ledger (git-ignored) |

## Projects

A project is a name plus a base URL per environment. Nothing is hardcoded. Copy the example and edit:

```bash
cp projects.example.json projects/<name>.json   # keep ONE object in the file (the example is a list of two samples)
```

The file name must equal the `name` field (letters, digits, `_`, `-`). Everything under `projects/` (except `.gitkeep`) is git-ignored; this repo is public, so never commit real URLs or secrets.

| Field | Meaning |
|---|---|
| `name` | Project name; must match the file name |
| `envs.<env>.baseURL` | Where the run starts |
| `envs.<env>.kind` | `test` or `production`. **Defaults to `production` when omitted**, so forgetting is the safe direction |
| `envs.<env>.readOnly` | `true` refuses any data-changing step outright (default `false`) |
| `envs.<env>.storageState` | Playwright storage-state file (path relative to `projects/`, must stay inside it). Create it with `npm run record-login` |
| `envs.<env>.testPaymentNote` | Text given to the agent about test payments |
| `testIdAttribute` | Test-id attribute the agent prefers (default `data-testid`) |
| `credentials` | Map of `secretName` → `ENV_VAR_NAME`. The value is read from the agent's environment (put it in `.env`); the model only ever sees the secret name |
| `repo`, `conventions` | Optional. `repo` is a local checkout path; `conventions` is a **file path relative to `repo`** (e.g. `CLAUDE.md`). If both are set, that file is read and added to the prompt. Not in the example file |

**Recording a login** (SSO/MFA friendly): `cd services/agent && npm run record-login -- <project> <env>`. A browser opens; log in, press Enter in the terminal. The session is saved to `projects/.auth/<project>-<env>.json`; the command prints the path to use, e.g. `"storageState": ".auth/<project>-<env>.json"` (relative to `projects/`); set it on that env. A missing or unreadable file fails the run rather than running logged out.

## Running against production

- **Approvals.** On `production` envs the plan marks data-changing steps (checkout, delete, submitting forms, account changes) as mutating. The run pauses at each one until someone clicks Approve in the UI; Reject fails the step and the run. Unanswered requests are rejected after min(15 min, `RUN_TIMEOUT_MS` − 60 s) (floor 30 s, but always at least 1 ms below `RUN_TIMEOUT_MS`), so the approval gate always expires before the run timeout (default: 9 min).
- **`readOnly: true`** refuses mutating steps with "refused: read-only environment". Use it for sites where nothing should ever change.
- **Enforcement** is a tool lockdown, not just instructions: the model gets no shell, file, web or plugin tools: the session ignores the operator's personal Claude Code settings, plugins, skills and CLAUDE.md (`settingSources: []`, strict MCP config), uses `dontAsk` permissions, and may call only the progress reporter and an explicit list of 13 browser tools (navigate, navigate_back, snapshot, click, type, fill_form, select_option, press_key, hover, wait_for, tabs, take_screenshot, console_messages; no evaluate, file upload, run-code, network or storage tools). The Playwright MCP is pinned (`@playwright/mcp` 0.0.88, local install) and started with only `PATH` and `HOME`; the Claude CLI subprocess gets an explicit minimal env (PATH, HOME, TMPDIR, LANG, `ANTHROPIC_*` auth/base URL, proxy and CA vars), never the service's other secrets. Non-allowed Playwright tools are also hidden from the model via `disallowedTools`. A hook checks each browser action against the step state. A run passes only if every reported step passed or was skipped; stopping early counts as failed.
- **Cost cap.** `DAILY_COST_CAP_USD` blocks new runs (HTTP 429) once today's spend reaches it. Each run shows its cost.
- **What the model sees:** the prompt, page snapshots and screenshots, and secret *names*. **What it never sees:** secret values (redacted from snapshots and every log/run file) or storage-state contents. **Limits:** screenshots are pixels and cannot be redacted; don't put real card data on screen. A mutating step the model fails to flag cannot be caught, so prefer `readOnly` on sensitive sites.
- Production runs show a banner. Payment steps should stop at the payment screen unless the project's `testPaymentNote` says otherwise.

## Environment variables

Agent service (`services/agent`, loads the repo-root `.env` itself; real environment variables win):

| Variable | Default | Purpose |
|---|---|---|
| `ANTHROPIC_API_KEY` | none | API key for the Claude Agent SDK (required to run tests) |
| `PORT` | `4000` | Agent HTTP/WS port |
| `HOST` | `127.0.0.1` | Bind address; set only when hosting behind a reverse proxy |
| `AGENT_MODEL` | `claude-sonnet-5-5` | Model for test runs; set explicitly so personal Claude Code settings never choose it |
| `PROJECTS_DIR` | `<repo>/projects` | Project configs and `.auth/` (also used by `record-login`). Relative values resolve against the repo root |
| `RUNS_DIR` | `<repo>/runs` | Run files and the cost ledger. Relative values resolve against the repo root |
| `MAX_CONCURRENT_RUNS` | `3` | Parallel runs (min 1); extra runs queue |
| `DAILY_COST_CAP_USD` | `20` | Daily spend cap (min 0) |
| `COST_INPUT_PER_MTOK` / `COST_OUTPUT_PER_MTOK` | `3` / `15` | USD per million tokens; only used to estimate cost of aborted/timed-out runs |
| `RUN_TIMEOUT_MS` | `600000` | Per-run time limit. The approval gate timeout is derived from it: min(15 min, this − 60 s), floor 30 s, always < this |
| `RUN_RETENTION_DAYS` | `30` | Run files older than this are deleted at startup |
| `DEV_USER` | `dev` | User recorded on runs when auth is off |
| `AUTH_ENABLED` | `false` | `true` requires sign-in headers/tickets; agent refuses to start without `AGENT_SHARED_SECRET` |
| `AGENT_SHARED_SECRET` | empty | Shared by agent and web server; long random value, never sent to browsers |
| `ALLOWED_ORIGINS` | empty | Comma-separated browser origins allowed when auth is on (exact match); empty rejects all |
| *(each name in a project's `credentials`)* | none | Holds the secret value for that project |

Web app (`apps/web`; `NEXT_PUBLIC_*` are inlined at **build time**):

| Variable | Default | Purpose |
|---|---|---|
| `NEXT_PUBLIC_AGENT_HTTP` | `http://localhost:4000` | Agent URL used by the browser when auth is off |
| `NEXT_PUBLIC_AGENT_WS` | `ws://localhost:4000/ws` | Agent WebSocket URL; set it when hosting |
| `NEXT_PUBLIC_AUTH_ENABLED` | `false` | Build-time switch for the sign-in UI/proxy path |
| `AUTH_ENABLED` | `false` | Server-side sign-in enforcement (middleware); keep equal to the agent's |
| `AGENT_HTTP_URL` | `http://127.0.0.1:4000` | Where the Next.js proxy reaches the agent |
| `AGENT_SHARED_SECRET` | empty | Same value as the agent's |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | empty | Google OAuth client (NextAuth) |
| `NEXTAUTH_SECRET` / `NEXTAUTH_URL` | empty / `http://localhost:3000` in `.env.example` | NextAuth session secret and public URL |
| `ALLOWED_EMAIL_DOMAIN` | empty (nobody) | Only emails at exactly this domain may sign in |

## Tests

```bash
cd services/agent && npm test && npx tsc --noEmit   # provider.test.ts launches real Chromium
cd apps/web && npm test && npx tsc --noEmit
```

## Hosting notes

Localhost with auth off is the default and needs none of this. To host:

1. Set `AUTH_ENABLED=true` for both services, plus `AGENT_SHARED_SECRET`, Google OAuth vars, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `ALLOWED_EMAIL_DOMAIN`. Build the web app with `NEXT_PUBLIC_AUTH_ENABLED=true` and `NEXT_PUBLIC_AGENT_WS=wss://<agent host>/ws`.
2. Set the agent's `ALLOWED_ORIGINS` to the web app's origin and `HOST` to the interface the proxy reaches.
3. The browser opens the WebSocket directly to the agent, so the reverse proxy must expose `/ws`, and must **not log the query string** (it carries a single-use ticket). HTTP calls go through the Next.js proxy (`/api/agent`).
4. Terminate TLS at the proxy. `/health` also requires the shared secret when auth is on.
5. Build/run with `npm run build` and `npm start` in each package. No Docker setup yet.
