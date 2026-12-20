# QA Workbench P1 — Team Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the M1 scaffold safe and usable for 13 people on any web target: generic projects, one isolated browser per run with a queue, cost caps, production safety, secret handling, an identity seam, and a verified live run.

**Architecture:** The agent service gains small, separately tested modules (`projects`, `browser/provider`, `runQueue`, `cost`, `approvals`, `redact`, `retention`, `identity`) that `server.ts` and `agent.ts` compose. Browsers come from a `BrowserProvider` (local Chromium now, swappable later). The web app reads projects from the agent and shows queue, cost, production and approval state.

**Tech Stack:** Node 22/TS ESM strict, vitest (new), zod 4, playwright-core, Claude Agent SDK, Next.js 15 + Tailwind 3, next-auth v4 (Google, off by default).

**Spec:** `docs/superpowers/specs/2026-12-20-team-platform-design.md` (P1 only. Judge assertions, plan review, export, test manager, heal are P2 to P4 and get their own plans.)

## Global Constraints

- Project root is `/Users/apple/Documents/qa-workbench`. The repo is public: never commit `.env`, `projects/*.json`, real URLs, repo paths or secrets. Only `projects.example.json` is committed.
- No Docker required on the Mac. `docker-compose.yml` stays but is not updated in P1.
- Env `kind` defaults to `production` when unset. Production runs need human approval for mutating steps. `readOnly: true` refuses them.
- `MAX_CONCURRENT_RUNS` default 3. `DAILY_COST_CAP_USD` default 20. `RUN_TIMEOUT_MS` default 600000. `RUN_RETENTION_DAYS` default 30.
- Mac phase: agent binds `127.0.0.1`, `AUTH_ENABLED` unset, user = `DEV_USER` (default `dev`).
- Credentials never reach the model: logins use `storageState` files or the `fill_secret` tool (takes a secret *name*). Secret values are redacted from run JSON and events.
- The agent stops on the first failed step. Locators: test-id, then role/text.
- Event types live in `services/agent/src/types.ts` and are mirrored in `apps/web/lib/useWorkbench.ts`. Change both together.
- Every task ends with `npm test` (agent) green and `npx tsc --noEmit` clean in each touched package.

## Review Focus

- Env config with no `kind` is treated as `production`, never `test` (Task 1).
- A run aborted while still queued never launches a browser and frees its queue slot (Task 4).
- A run that errors or is aborted kills its Chromium process and deletes its temp profile; no orphans (Task 3).
- A project name like `../../etc/passwd` or `a/b` is rejected before any file read (Task 1).
- A secret value typed via `fill_secret`, or echoed by the page into model text, never appears in `runs/*.json` or WS events (Task 7).

## File Structure

```
services/agent/src/
  types.ts            modify  shared run/step/event types
  projects.ts         create  load + validate project configs
  browser/provider.ts create  BrowserProvider + LocalChromiumProvider
  runQueue.ts         create  concurrency limiter with abortable queue
  cost.ts             create  daily cost ledger + cap
  approvals.ts        create  production approval gate + policy
  redact.ts           create  secret redaction
  retention.ts        create  old-run cleanup
  identity.ts         create  user resolution + WS tickets
  agent.ts            modify  per-run lease, tools, hooks, cost, prompt
  server.ts           modify  compose modules, new endpoints
  screencast.ts       unchanged (already takes a cdp endpoint)
  *.test.ts           create  next to each module
apps/web/
  lib/useWorkbench.ts modify  mirror types, projects, queue/cost/approval state
  components/*        modify  Composer, page banner, StepTape approvals
  (auth files)        create  Google sign-in, off by default (Task 8)
projects.example.json create  committed examples
```

---

### Task 1: Test harness and generic projects (replaces clients)

**Files:**
- Modify: `services/agent/package.json` (add `vitest`, script `"test": "vitest run"`), `.gitignore` (add `projects/*.json`, `!projects/.gitkeep`, `exports/`), `.env.example`
- Create: `services/agent/src/projects.ts`, `services/agent/src/projects.test.ts`, `projects.example.json`, `projects/.gitkeep`
- Delete: `clients/.gitkeep`; update `docker-compose.yml` volume `./clients` → `./projects`

**Interfaces:**
- Produces:
  ```ts
  export type EnvKind = "test" | "production";
  export interface EnvConfig { baseURL: string; kind: EnvKind; readOnly: boolean; storageState?: string; testPaymentNote?: string }
  export interface Project { name: string; envs: Record<string, EnvConfig>; repo?: string; conventions?: string; testIdAttribute: string; credentials: Record<string, string> } // credentials: secretName → ENV VAR NAME
  export function parseProject(raw: unknown): Project
  export async function loadProjects(dir: string): Promise<Project[]>
  export async function getProject(dir: string, name: string): Promise<Project>
  ```

- [ ] **Step 1: Write failing tests in `projects.test.ts`:** `parseProject defaults kind to production and readOnly to false`; `parseProject rejects an env without baseURL`; `parseProject defaults testIdAttribute to data-testid`; `loadProjects returns [] for an empty or missing dir`; `loadProjects skips projects.example.json and non-json files`; `getProject rejects names "../x", "a/b", "" and ".hidden" before touching the filesystem` (assert it throws `/invalid project name/`); `getProject loads projects/<name>.json` (temp dir fixture).
- [ ] **Step 2:** `cd services/agent && npm i -D vitest && npx vitest run` → FAIL (module missing).
- [ ] **Step 3: Implement `projects.ts`** with a zod schema (defaults as above); name must match `/^[a-z0-9][a-z0-9_-]*$/i`; file name is `<name>.json` and the `name` field must equal it.
- [ ] **Step 4:** run tests → PASS.
- [ ] **Step 5:** Write `projects.example.json` with two entries as an array of documented examples: a `saucedemo` project (`kind: "test"`, baseURL `https://www.saucedemo.com`) and a commented-by-key `my-store` production example with `readOnly: true`. Update `.env.example` with `MAX_CONCURRENT_RUNS=3`, `DAILY_COST_CAP_USD=20`, `RUN_TIMEOUT_MS=600000`, `RUN_RETENTION_DAYS=30`, `DEV_USER=dev`, `PROJECTS_DIR=./projects`, remove `DEFAULT_CLIENT`/`CLIENT_REPOS_DIR` lines.
- [ ] **Step 6: Commit** `git add -A && git commit -m "feat(agent): generic projects config, vitest"`.

### Task 2: Shared types and event protocol

**Files:**
- Modify: `services/agent/src/types.ts`, `apps/web/lib/useWorkbench.ts` (types only), `services/agent/src/agent.ts` and `server.ts` minimally so `tsc` passes (rename `client` → `project`; wire fully in later tasks)
- Test: `services/agent/src/types.test.ts`

**Interfaces:**
- Produces (exact shapes later tasks use):
  ```ts
  export type RunStatus = "queued"|"planning"|"running"|"awaiting_approval"|"passed"|"failed"|"error";
  export type StepStatus = "pending"|"running"|"awaiting_approval"|"passed"|"failed"|"skipped";
  export interface Step { /* existing fields */ mutating?: boolean }
  export interface RunRequest { prompt: string; project?: string; url?: string; env?: string }
  export interface Run { id: string; project: string; env: string; envKind: EnvKind; readOnly: boolean; url: string; user: string; prompt: string; status: RunStatus; steps: Step[]; costUsd?: number; createdAt: number; endedAt?: number; error?: string }
  // new events:
  | { type: "run.queued"; runId: string; position: number }
  | { type: "run.cost"; runId: string; costUsd: number }
  | { type: "approval.requested"; runId: string; index: number }
  ```
- [ ] **Step 1: Write failing test** `types.test.ts`: `isTerminal` helper (add `export const isTerminal = (s: RunStatus) => ["passed","failed","error"].includes(s)`) returns true only for those three, false for `queued` and `awaiting_approval`.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement types + helper; mirror types and the new events in `useWorkbench.ts` (handle `run.queued`, `run.cost`, `approval.requested` by storing `queuePosition`, `costUsd`, `pendingApproval: number | null` on state). **Step 4:** `npm test` and `npx tsc --noEmit` in both packages → clean. **Step 5: Commit.**

### Task 3: BrowserProvider with one Chromium per run

**Files:**
- Create: `services/agent/src/browser/provider.ts`, `services/agent/src/browser/provider.test.ts`
- Modify: `services/agent/package.json` (script `"browsers": "playwright-core install chromium"`)

**Interfaces:**
- Produces:
  ```ts
  export interface BrowserLease { runId: string; cdpEndpoint: string; release(): Promise<void> }
  export interface BrowserProvider { acquire(runId: string, opts?: { storageState?: string }): Promise<BrowserLease> }
  export class LocalChromiumProvider implements BrowserProvider { constructor(opts?: { executablePath?: string; headless?: boolean }) }
  ```
- [ ] **Step 1: Write failing integration tests** (`provider.test.ts`, 30 s timeout, needs `npm run browsers` once): `acquire returns a reachable cdpEndpoint` (GET `<endpoint>/json/version` is 200); `two leases use different ports and different profile dirs`; `release kills the process and removes the temp profile dir` (assert pid not alive via `process.kill(pid, 0)` throws, dir gone); `release is idempotent`; `acquire with storageState applies its cookies` (start a local `http` server that echoes the `cookie` header; storage-state file with that cookie for `127.0.0.1`; connect with `chromium.connectOverCDP`, `page.goto`, assert the echoed cookie).
- [ ] **Step 2:** `npm run browsers && npx vitest run src/browser` → FAIL.
- [ ] **Step 3: Implement** by spawning `chromium.executablePath()` with `--remote-debugging-port=<free port from net.listen(0)>`, `--user-data-dir=<mkdtemp>`, `--headless=new`, `--no-first-run`, `--window-size=1366,850`; poll `/json/version` until ready (10 s limit, then kill and throw). Apply `storageState` cookies via `connectOverCDP` + `context.addCookies` and localStorage via `context.addInitScript` keyed by origin. `release` kills the child (SIGTERM, SIGKILL after 3 s) and `rm -rf`s the profile.
- [ ] **Step 4:** tests PASS. **Step 5: Commit.**

### Task 4: Run queue and per-run browser wiring

**Files:**
- Create: `services/agent/src/runQueue.ts`, `services/agent/src/runQueue.test.ts`
- Modify: `services/agent/src/server.ts`, `services/agent/src/agent.ts` (accept `cdpEndpoint` and `signal`, stop reading `CDP_ENDPOINT`)

**Interfaces:**
- Produces: `export class RunQueue { constructor(max: number); run<T>(task: () => Promise<T>, opts: { signal: AbortSignal; onQueued?: (position: number) => void }): Promise<T> }` — rejects with `DOMException("Aborted","AbortError")` if aborted while waiting.
- Consumes: `BrowserProvider` (Task 3), types (Task 2).
- [ ] **Step 1: Write failing tests:** `runs up to max tasks concurrently and queues the rest in order`; `onQueued reports 1-based position`; `a queued task aborted before start rejects with AbortError, never calls its task, and does not block later tasks`; `a task that throws frees its slot`.
- [ ] **Step 2:** FAIL. **Step 3: Implement** `RunQueue`. **Step 4:** PASS.
- [ ] **Step 5: Wire `server.ts`:** `POST /runs` creates the run (`status: "queued"`), then `queue.run(...)` where the task does `provider.acquire` → start `Screencast(lease.cdpEndpoint)` → `runAgent(run, emit, signal, lease.cdpEndpoint)` with `finally { cast.stop(); lease.release(); }`. Emit `run.queued` when position > 0. `POST /runs/:id/stop` aborts the controller (works while queued). Add `RUN_TIMEOUT_MS`: abort the controller on timeout and set `error: "run timed out"`.
- [ ] **Step 6: Manual check:** start the agent (`npm run dev`), POST two runs with `MAX_CONCURRENT_RUNS=1` using `curl`; second shows `queued` then starts after the first ends. (Live model run; full verification is Task 10.) **Step 7: Commit.**

### Task 5: Cost ledger, daily cap and run limits

**Files:**
- Create: `services/agent/src/cost.ts`, `services/agent/src/cost.test.ts`
- Modify: `services/agent/src/server.ts`, `services/agent/src/agent.ts`

**Interfaces:**
- Produces:
  ```ts
  export class CapExceededError extends Error {}
  export class CostLedger { constructor(dir: string, capUsd: number, now?: () => Date);
    todayTotal(): Promise<number>; add(usd: number): Promise<void>; assertUnderCap(): Promise<void> }
  ```
  State persists in `<dir>/cost-YYYY-MM-DD.json` (local date).
- [ ] **Step 1: Write failing tests:** `todayTotal is 0 with no file`; `add accumulates and persists across instances`; `assertUnderCap passes below cap, throws CapExceededError at total >= cap`; `a new day starts at 0` (inject `now`); `concurrent add calls do not lose updates` (50 parallel adds of 0.01 → 0.5).
- [ ] **Step 2:** FAIL. **Step 3: Implement** with an in-process promise chain for serialization. **Step 4:** PASS.
- [ ] **Step 5: Wire:** `POST /runs` calls `assertUnderCap()` first and returns 429 `{error: "daily cost cap of $X reached"}`. In `agent.ts`, on the SDK `result` message read `total_cost_usd`, set `run.costUsd`, emit `run.cost`, and `ledger.add`. A run already running when the cap is crossed finishes. Keep `maxTurns: 80`. **Step 6: Commit.**

### Task 6: Production safety (approvals and read-only)

**Files:**
- Create: `services/agent/src/approvals.ts`, `services/agent/src/approvals.test.ts`
- Modify: `services/agent/src/agent.ts`, `services/agent/src/server.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Decision = "approved" | "rejected";
  export type Policy = "none" | "approve" | "refuse";
  export function stepPolicy(env: { kind: EnvKind; readOnly: boolean }, step: { mutating?: boolean }): Policy
  export class ApprovalGate { constructor(timeoutMs?: number /* default 900000 */);
    request(runId: string, index: number): Promise<Decision>;
    resolve(runId: string, index: number, d: Decision): boolean;
    cancelRun(runId: string): void }   // cancelRun rejects pending requests of that run
  ```
- [ ] **Step 1: Write failing tests:** `stepPolicy: test env + mutating → none`; `production + mutating → approve`; `production + not mutating → none`; `readOnly + mutating → refuse (any kind)`; `request resolves with the decision passed to resolve`; `resolve returns false for an unknown request`; `request resolves "rejected" after timeout` (fake timers); `cancelRun resolves pending requests as "rejected"`.
- [ ] **Step 2:** FAIL. **Step 3: Implement.** **Step 4:** PASS.
- [ ] **Step 5: Wire into `agent.ts`:** `report_plan` accepts `steps: Array<{ text: string; mutating?: boolean }>` (system prompt tells the model to flag any step that changes data: checkout or payment, delete, forms that send email or create records, account changes; and to stop at the payment screen unless the env's `testPaymentNote` is present, in which case include that note in the prompt). In `report_step` with status `running`: compute `stepPolicy`; `refuse` → mark the step `failed` with note "refused: read-only environment" and return `isError`; `approve` → set step `awaiting_approval`, run status `awaiting_approval`, emit `approval.requested`, `await gate.request(...)`; `rejected` → step `failed`, note "rejected by <user>"; `approved` → continue with status `running`. Add a `PreToolUse` hook on `mcp__playwright__*` that denies calls while the current step is `awaiting_approval`.
- [ ] **Step 6: Endpoints in `server.ts`:** `POST /runs/:id/steps/:index/approve` and `/reject` → `gate.resolve`, 404 if false. Abort/stop calls `gate.cancelRun`. **Step 7: Commit.**

### Task 7: Secrets and retention

**Files:**
- Create: `services/agent/src/redact.ts`, `redact.test.ts`, `retention.ts`, `retention.test.ts`
- Modify: `services/agent/src/agent.ts`, `services/agent/src/server.ts`

**Interfaces:**
- Produces:
  ```ts
  export function collectSecrets(project: Project | undefined, env: NodeJS.ProcessEnv): string[]  // values of env vars named in project.credentials; skips unset/empty
  export function redact(text: string, secrets: string[]): string   // replaces each secret with "[redacted]"; longest first
  export function redactDeep<T>(value: T, secrets: string[]): T     // strings inside objects/arrays
  export async function cleanupRuns(dir: string, maxAgeDays: number, now?: number): Promise<number> // returns files deleted; only run-*.json style `<id>.json`, never cost-*.json
  ```
- [ ] **Step 1: Write failing tests:** `redact replaces every occurrence`; `redact handles regex metacharacters in the secret ("p@$$.w0rd(1)")`; `redact ignores empty secrets`; `redactDeep covers nested step notes and arrays`; `collectSecrets reads only variables named in credentials and skips unset ones`; `cleanupRuns deletes run files older than N days, keeps newer ones, never deletes cost-*.json`; `cleanupRuns on a missing dir returns 0`.
- [ ] **Step 2:** FAIL. **Step 3: Implement.** **Step 4:** PASS.
- [ ] **Step 5: Wire:** a workbench MCP tool `fill_secret({ label: string, secretName: string })` in `agent.ts` that finds the project's env var for `secretName`, connects to the lease's CDP endpoint, and fills `page.getByLabel(label)` (fallback `getByPlaceholder`) on the front page; the tool result never contains the value. Every `emit` and `persist` runs through `redactDeep` with the run's secrets; strip `step.screenshot` from persisted runs that passed. `server.ts` runs `cleanupRuns(RUNS_DIR, RUN_RETENTION_DAYS)` on start. Add `npm run record-login -- <project> <env>`: `services/agent/src/recordLogin.ts` launches headed Chromium, waits for the user to press Enter in the terminal, saves `context.storageState()` to `projects/.auth/<project>-<env>.json` (git-ignored) and prints the path to put in `storageState`. **Step 6: Commit.**

### Task 8: Identity seam and Google sign-in (off by default)

**Files:**
- Create: `services/agent/src/identity.ts`, `identity.test.ts`; `apps/web/lib/allowedEmail.ts`, `apps/web/lib/allowedEmail.test.ts`; `apps/web/app/api/auth/[...nextauth]/route.ts`; `apps/web/middleware.ts`; `apps/web/app/api/agent/[...path]/route.ts`
- Modify: `services/agent/src/server.ts`, `apps/web/package.json` (`next-auth@4`, `vitest`, script `test`), `apps/web/lib/useWorkbench.ts`, `.env.example`

**Interfaces:**
- Produces:
  ```ts
  // identity.ts
  export interface IdentityConfig { authEnabled: boolean; sharedSecret?: string; devUser: string }
  export function resolveUser(headers: IncomingHttpHeaders, cfg: IdentityConfig): string | null // null → 401
  export class WsTickets { issue(user: string, now?: number): string; consume(ticket: string, now?: number): string | null } // 30 s TTL, single use
  // allowedEmail.ts
  export function isAllowedEmail(email: string | null | undefined, domain: string): boolean
  ```
- [ ] **Step 1: Write failing tests:** `resolveUser returns devUser when auth disabled`; `returns the x-workbench-user header when enabled and x-workbench-secret matches`; `returns null when enabled and the secret is missing or wrong`; `WsTickets: consume returns the user once, then null`; `ticket expires after 30 s`; `isAllowedEmail accepts user@devxlabs.ai for domain devxlabs.ai, rejects other domains, rejects "x@evil.com.devxlabs.ai.evil.com" style lookalikes, rejects null`.
- [ ] **Step 2:** FAIL. **Step 3: Implement.** **Step 4:** PASS in both packages.
- [ ] **Step 5: Agent wiring:** every HTTP route calls `resolveUser` (401 if null) and stores `run.user`; `GET /ws-ticket` issues a ticket; the WS upgrade requires `?ticket=` only when `authEnabled`. Server binds `127.0.0.1` unless `HOST` is set.
- [ ] **Step 6: Web wiring (only active when `AUTH_ENABLED=true`):** NextAuth Google provider with `signIn` callback using `isAllowedEmail(email, ALLOWED_EMAIL_DOMAIN)`; `middleware.ts` redirects unauthenticated users to sign-in; `/api/agent/[...path]` proxies HTTP to the agent adding `x-workbench-user` (session email) and `x-workbench-secret`; `useWorkbench` uses the proxy plus a ticket from `/api/agent/ws-ticket` when `NEXT_PUBLIC_AUTH_ENABLED=true`, otherwise today's direct URLs. Document `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `NEXTAUTH_SECRET`, `ALLOWED_EMAIL_DOMAIN`, `AGENT_SHARED_SECRET` in `.env.example`. **Step 7:** `npx tsc --noEmit` and `npm run build` in `apps/web` pass with auth disabled. **Step 8: Commit.**

### Task 9: Agent endpoints for projects and UI changes

**Files:**
- Modify: `services/agent/src/server.ts` (`GET /projects` → `{name, envs: {env: {baseURL, kind, readOnly}}}[]`, no secrets/paths), `apps/web/components/Composer.tsx`, `apps/web/app/page.tsx`, `apps/web/components/StepTape.tsx`, `apps/web/lib/useWorkbench.ts`
- Test: `services/agent/src/server.test.ts` (start the HTTP server on port 0 with a temp projects dir)

**Interfaces:**
- Consumes: Tasks 1 to 8. `useWorkbench()` additionally returns `projects`, `approve(index)`, `reject(index)`.
- [ ] **Step 1: Write failing tests:** `GET /projects lists projects without repo, storageState or credentials fields`; `POST /runs with an unknown project returns 400`; `POST /runs with url (no project) creates an ad-hoc production run`; `POST /runs returns 429 when the cap is reached` (cap 0).
- [ ] **Step 2:** FAIL. **Step 3:** make `server.ts` testable (`createServer(deps)` factory exporting a started server; `main` only when run directly) and implement. **Step 4:** PASS.
- [ ] **Step 5: UI:** Composer replaces the hardcoded `CLIENTS` with a project dropdown from `GET /projects`, an environment dropdown from the chosen project, and an "Or paste a URL" field (ad-hoc). When no projects exist, show "No projects yet. Paste a URL or add one in `projects/`". Header shows a red "PRODUCTION" badge when `run.envKind === "production"`, "queued (#n)" while queued, and `$cost` once known. `StepTape` shows an "Approve / Reject" pair on a step with status `awaiting_approval`. Keep existing tokens only. **Step 6:** `npx tsc --noEmit` and `npm run build` in `apps/web` pass. **Step 7: Commit.**

### Task 10: Docs rewrite and live verification

**Files:**
- Modify: `CLAUDE.md` (rewrite to match the approved design: remove "no auth ever", `clients/`, D2C-only, Docker-first; document projects, provider, production safety, env vars, Mac run steps), `README.md`
- Create: `projects/saucedemo.json` locally (git-ignored; copy from the example)

- [ ] **Step 1: Rewrite docs.** The README Quick start becomes: `cp .env.example .env` (add `ANTHROPIC_API_KEY` yourself), `cd services/agent && npm i && npm run browsers && npm run dev`, `cd apps/web && npm i && npm run dev`, open http://localhost:3000.
- [ ] **Step 2: Live single run.** In the UI pick `saucedemo` / `test` and run: "Log in with standard_user and secret_sauce, add the Sauce Labs Backpack to the cart, open the cart and verify it shows 1 item." Expected: plan appears, frames stream, every step `passed`, run `passed`, `costUsd` shown and > 0, `runs/<id>.json` exists.
- [ ] **Step 3: Concurrency.** With `MAX_CONCURRENT_RUNS=2`, start 3 runs (curl/API). Expected: two run in parallel with different CDP ports, the third shows `queued (#1)` then starts; after all finish, `pgrep -f remote-debugging-port` shows no leftover Chromium.
- [ ] **Step 4: Production guard.** Add a temp env with `kind` omitted pointing at saucedemo; run "add the backpack to the cart and complete checkout as standard_user". Expected: it pauses `awaiting_approval` at the checkout step; Reject marks the step failed and the run `failed`; Approve lets it continue. With `readOnly: true` the same step fails with "refused".
- [ ] **Step 5: Cap.** Set `DAILY_COST_CAP_USD=0.01`, restart, POST a run → 429 with the cap message.
- [ ] **Step 6: Report** results of steps 2 to 5 faithfully (including failures), then commit `docs: rewrite for team platform` and push.
