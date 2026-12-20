# QA Workbench — Team Platform Design

Date: 2026-12-20 · Status: draft for approval

## Intent and why

DevX AI Labs QA (13 people) want a KaneAI-style bench they use every day: type a test in plain
English, watch Claude run it in a real browser, keep the result as a saved, rerunnable test, and
export it as a Playwright spec. Targets are *anything with a web UI* — e-commerce storefronts, AI
agent/chat UIs, internal tools — not a fixed client list. It starts on the operator's Mac and moves to a
hosted server once it has run successfully.

## Goals

1. Prompt → plan → live execution → step results (M1), verified end to end on a real site.
2. Works for any web platform: a **project** is a name + base URL per environment + optional git repo.
   No client is hardcoded anywhere.
3. Safe for 13 concurrent users: isolated browser per run, per-user attribution, cost visibility.
4. Plan review/edit, pause + inject step, export to Playwright spec (M2).
5. First-class checks for **non-deterministic AI-agent replies** via a plain-English "judge" assertion.
6. Test manager backed by git, run history, trace viewer (M3). RCA + heal with human-approved diff (M4).
7. Move from Mac to a server by swapping a provider, not rewriting.

## Non-goals (now)

Mobile real devices, cloud browser grid, Jira/CI integrations, roles/permissions, billing,
multi-tenancy. Visual/API/accessibility testing come after M4. All remain possible because
browser access sits behind a `BrowserProvider` interface.

## Anti-goals

- Auto-merging healed tests. Heal always produces a diff a human accepts.
- The agent improvising after a failed step (it stops, per existing convention).
- Run state in browser localStorage; the agent service stays the source of truth.
- Real secrets, client URLs or repo paths committed to this public repo.

## Constraints

- Runs on one Mac first, **no Docker required** (Docker stays optional for hosting later).
- Repo is public: project configs (`projects/*.json`) are git-ignored; `projects.example.json` is committed.
- All runs share one Anthropic API key, so cost must be capped and visible.
- Existing stack stays: Next.js 15 + Tailwind UI, Node/TS agent service, Claude Agent SDK, Playwright MCP.

## Approaches considered

| Option | Trade-off | Result |
|---|---|---|
| One shared Chromium (current scaffold) | Simple, but concurrent runs corrupt each other's pages | Rejected |
| **One Chromium per run, local processes, behind `BrowserProvider`** | Isolated, no Docker, simplest on a Mac, swappable later | **Chosen (builder's call, not user-voted: user delegated the how)** |
| One Docker container per run | Best for a server, heavy on a Mac, Docker not running | Deferred as a future provider |

## Design

**Projects (replaces "clients").** `projects/<name>.json`: `name`, `envs.<env>.baseURL`, optional `repo`,
`conventions`, `testIdAttribute`, optional per-env `loginHint` (never passwords in the file; creds come
from env vars named in the file). The UI also allows an ad-hoc URL with no project. Project list is read
from the agent service (`GET /projects`); the hardcoded `CLIENTS` array in `Composer.tsx` is removed.

**Browser per run.** `BrowserProvider.acquire(runId)` returns a CDP endpoint and a `release()`.
`LocalChromiumProvider` launches Chromium on a free port with its own profile dir, and kills it on
run end/abort. Max concurrent runs is configurable (`MAX_CONCURRENT_RUNS`, default 3); extra runs queue
and the UI shows "queued". Screencast attaches to that run's own endpoint.

**Identity.** Google sign-in restricted to the company domain (NextAuth in `apps/web`); the web app
passes the user's email to the agent service in a shared-secret header. Every run records `user`.
No roles: everyone can see all runs. Requires an OAuth client ID created by the user (open item).
Until that exists, a `DEV_USER` env var stands in so local work isn't blocked.

**Cost control.** Per run, record token usage and estimated cost from the SDK result; show it on the
run. `DAILY_COST_CAP_USD` (global) blocks new runs once exceeded, with a clear message. Per-run turn
and time limits.

**AI-agent testing.** Plan steps gain an optional `assert` of type `judge`: a plain-English rule
("reply stays on topic and does not promise a refund"). After the step, a separate Claude call grades
the observed reply against the rule and returns pass/fail + reason. Judge verdicts appear on the tape
and are labelled non-deterministic in exports (exported spec stores the rule and calls the judge, or
degrades to a simple text/regex check the user can edit).

**M2.** Plan arrives as `awaiting_approval`; UI lets the user edit/reorder/delete steps and approve.
Pause/resume and "inject step" mid-run. Export: successful run → Playwright spec via the
`playwright-test-generator` skill conventions, saved under the project repo (if configured) or
`exports/` otherwise; "Commit to repo" opens a PR when a repo is set.

**M3.** Saved tests are spec files + a small metadata file in the project repo (git = history).
Run history from `runs/*.json`; embedded Playwright trace viewer; test list per project.

**M4.** On failure Claude writes a short RCA from the step, snapshot and console/network errors.
"Heal" runs the Playwright Healer and shows a diff to accept or reject.

**Delivery order.** P1 foundation (projects, provider, queue, identity, cost) with a verified live run
against a public demo site; P2 = M2 + judge assertions; P3 = M3; P4 = M4. Each phase is demoed
before the next starts.

## Decisions made by the builder (not user-voted)

- Per-run local Chromium behind `BrowserProvider` (above).
- Google sign-in, domain-restricted, no roles; `DEV_USER` fallback.
- Default `MAX_CONCURRENT_RUNS=3` on the Mac, `DAILY_COST_CAP_USD` default 20.
- Project config files git-ignored; example file committed.
- First verification target: a public demo site (e.g. saucedemo.com), not a client site.

## Production safety (user decision: production sites are in scope)

- Each env in a project has `kind`: `test` | `production` (default `production` when unset, so
  forgetting is the safe direction) and an optional `readOnly` flag.
- On `production` envs the agent must pause and ask a human to approve before any step that changes
  data (checkout/payment, delete, submit forms that send email or create records, account changes).
  The plan marks such steps `mutating: true`; the run pauses at them until a user approves in the UI.
- `readOnly: true` envs refuse mutating steps outright (the step fails with a clear reason).
- Production runs show a visible banner and are tagged in run history.
- Payment steps never use real cards; the agent stops at the payment screen unless the project
  provides a test-payment fixture.

## Reviewer questions, settled (builder's calls, marked as such)

- **Rerun = deterministic.** A saved test is an exported Playwright spec; "Run" executes that spec
  with Playwright (free, repeatable, produces a trace). "Re-author with Claude" is a separate, explicit
  action. The run record has a `kind`: `agent` or `spec`; both share one step/result shape.
- **Mac phase is localhost-only.** On the Mac, the app binds to localhost and uses `DEV_USER`. Real
  Google sign-in is built in P1 but switched on only when hosted (needs HTTPS and fixed redirect URIs).
  The agent service on :4000 is never exposed beyond localhost; only the web app talks to it.
- **This spec supersedes the repo's `CLAUDE.md`** where they conflict (no-auth rule, `clients/`,
  Docker-first, D2C-only). `CLAUDE.md` is rewritten in P1 to match the approved design.
- **Credentials never reach the model.** Logins use a per-project Playwright storage-state file
  (created once through a "record login" step) or a fill-from-env tool that takes a variable *name*.
  Secrets are redacted from run JSON, traces and exports. SSO/MFA targets work via storage state.
- **Judge assertions.** The rule is written by the user in the plan editor (the model may draft it).
  The model finds the reply element from a page snapshot; a "wait until text is stable" primitive
  decides when a streamed reply is finished. No per-project selector setting.
- **Repos.** `repo` is a local path to an existing clone. Git and `gh` run with the credentials of the
  machine's user; PRs are opened as that user. The service never clones.
- **Retention.** `runs/` keeps 30 days; screenshots and traces are kept for failed runs only, and
  runs are deleted by a simple cleanup on start.

## Open items for the user

- Create a Google OAuth client (needed only before team login works).
- Provide `ANTHROPIC_API_KEY` in `.env` themselves.
- Confirm the domain allowed to sign in.

## Left to the builder

Library choices within the stack, queue implementation, UI layout inside existing tokens, file
naming for exports, exact cost-estimation formula.
