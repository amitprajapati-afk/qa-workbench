# QA Workbench — agent instructions

Internal, single-team tool. Not a product. No auth, no billing, no multi-tenancy — ever.
A KaneAI-style bench for authoring, watching, exporting and healing Playwright tests
across DevX AI Labs' D2C e-commerce clients, using Claude as the agent.

## Architecture (M1 as committed)

```
apps/web            Next.js 15 + Tailwind. One screen: browser view, step tape, composer.
services/agent      Node/TS. HTTP + WS on :4000. Runs the Claude Agent SDK loop.
                    Playwright MCP (@playwright/mcp) drives the browser over CDP.
                    An in-process MCP server ("workbench") exposes report_plan / report_step
                    so the model reports progress structurally — the UI never parses prose.
                    Screencast: a second CDP session on the same Chromium, JPEG frames → WS.
services/browser    Headless Chromium with --remote-debugging-port=9222. Owned by MCP.
clients/<name>/     client.json: envs, repo path, conventions file, test-id attribute.
runs/               Per-run JSON (git-ignored). No database of test content, ever.
```

Event protocol between agent and UI lives in `services/agent/src/types.ts` and is
mirrored in `apps/web/lib/useWorkbench.ts`. Change both together.

## Milestones

- **M1 (this commit)** — prompt → plan → live execution on UAT with step readouts. Verify end to end
  against a real client UAT before touching anything else.
- **M2** — plan review before execution (edit/reorder/approve), pause + inject step mid-run,
  spec export via `playwright-test-generator`, "Commit to repo" opens a PR.
- **M3** — test manager backed by the client repo (git = version history), run history,
  embedded Playwright trace viewer, clients list read from `/clients`.
- **M4** — Claude-written RCA on failure, "Heal" via Playwright Healer with a diff to accept
  or reject, GitHub Actions hooks. Auto-heal never auto-merges.

## Conventions

- TypeScript everywhere, ESM, strict. Match the client repos' Playwright/POM style when
  generating specs — read the client's own `CLAUDE.md` via `clients/<name>/client.json`.
- Locators: test-id first, then role/text. Never hand-written CSS/XPath in generated specs.
- The agent stops on the first failed step. It does not improvise recovery.
- Keep the UI on the existing tokens in `tailwind.config.ts` (chassis / panel / paper / amber /
  pass / fail). The step tape is the one expressive element; everything else stays quiet.
- No localStorage for run state; the agent service is the source of truth.
- Existing skills in Amit's library (`playwright-test-generator`, `requirements-forge`,
  `ecommerce-qa-checklist`, `api-test-forge`) are to be wired in as sub-agents, not rewritten.

## Running locally

```
cp .env.example .env            # add ANTHROPIC_API_KEY, point CLIENT_REPOS_DIR at the folder holding client repos
docker compose up --build
open http://localhost:3000
```

Without Docker: run Chromium with `--remote-debugging-port=9222`, then
`cd services/agent && npm i && npm run dev` and `cd apps/web && npm i && npm run dev`.

## Known M1 gaps (fix in order)

1. No clients are configured yet (`clients/` is empty).
2. Screencast attaches to the newest page by polling; switch to CDP `Target.attachedToTarget`
   for tab switches.
3. Agent SDK message shapes are handled loosely (`as any`) in `agent.ts` — tighten against
   the installed SDK's exported types once `npm i` has run.
4. No screenshot per step yet (`Step.screenshot` is typed but unused).
