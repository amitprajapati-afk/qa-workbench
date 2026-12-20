# QA Workbench

Internal agentic test bench for DevX AI Labs QA. Type a test in plain English, watch Claude
execute it live in a browser against a client's UAT, read each step's result on the tape, then
(M2) export it as a Playwright spec into the client repo.

Built for internal use only. See `CLAUDE.md` for architecture, milestones and conventions.

## Quick start

```bash
cp .env.example .env    # set ANTHROPIC_API_KEY and CLIENT_REPOS_DIR
docker compose up --build
```

Then open http://localhost:3000, pick a client and environment, and run a test.

## Layout

| Path | What |
|---|---|
| `apps/web` | Next.js UI — browser view, step tape, composer |
| `services/agent` | Claude Agent SDK loop, Playwright MCP, screencast relay, HTTP/WS API |
| `services/browser` | Shared headless Chromium exposed over CDP |
| `clients/<name>` | Per-client config: envs, repo path, conventions |
| `runs/` | Per-run JSON, git-ignored |

## Adding a client

Create `clients/<name>/client.json` with `name`, `envs.<env>.baseURL`, `repo`, `conventions` and `testIdAttribute`, point `repo` at the
mounted path of that client's automation repo, and add the name to `CLIENTS` in
`apps/web/components/Composer.tsx` (M3 removes this manual step).
