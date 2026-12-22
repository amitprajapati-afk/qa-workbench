import { CostLedger } from "./cost.js";
import { envNumber } from "./env.js";
import { DEV_ORIGINS, listenHost, loadIdentityConfig } from "./identity.js";
import { parseAllowedOrigins } from "./requestGuard.js";
import { cleanupRuns, removeOrphanTmp } from "./retention.js";
import { LocalChromiumProvider } from "./browser/provider.js";
import { createServer } from "./app.js";
import { loadProjectsLenient } from "./projects.js";
import { findRepoRoot, loadRootEnv, resolveDirs } from "./paths.js";

/** Thin entrypoint: reads env, builds the real dependencies, listens, handles signals. */
// Paths and `.env` come from the repo root, never from the cwd; real env vars win over `.env`.
const ROOT = findRepoRoot();
loadRootEnv(ROOT);
const { runsDir: RUNS_DIR, projectsDir: PROJECTS_DIR } = resolveDirs(process.env, ROOT);
const PORT = Number(process.env.PORT ?? 4000);
const HOST = listenHost(process.env);
const identity = loadIdentityConfig(process.env); // throws (refuses to start) if auth is on without a secret

const app = createServer({
  projectsDir: PROJECTS_DIR,
  runsDir: RUNS_DIR,
  ledger: new CostLedger(RUNS_DIR, envNumber("DAILY_COST_CAP_USD", 20, { min: 0 })),
  provider: new LocalChromiumProvider(),
  identity,
  guard: { port: PORT, devOrigins: DEV_ORIGINS, allowedOrigins: parseAllowedOrigins(process.env.ALLOWED_ORIGINS) },
  maxConcurrent: envNumber("MAX_CONCURRENT_RUNS", 3, { min: 1 }),
  runTimeoutMs: envNumber("RUN_TIMEOUT_MS", 600_000, { min: 1 }),
});

const SHUTDOWN_FORCE_MS = 12000;
let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) process.exit(1); // second signal: leave immediately
  shuttingDown = true;
  setTimeout(() => process.exit(1), SHUTDOWN_FORCE_MS).unref();
  app.server.close();
  await app.shutdown();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

const RUN_RETENTION_DAYS = envNumber("RUN_RETENTION_DAYS", 30, { min: 1 });
// Awaited before listen(): an early cost write must not race the sweep and lose its tmp file.
try {
  const n = await removeOrphanTmp(RUNS_DIR);
  if (n > 0) console.log(`startup: removed ${n} orphan .json.tmp file(s)`);
} catch (e) {
  console.error("orphan tmp cleanup failed", e);
}
void cleanupRuns(RUNS_DIR, RUN_RETENTION_DAYS)
  .then((n) => n > 0 && console.log(`retention: deleted ${n} run file(s) older than ${RUN_RETENTION_DAYS} days`))
  .catch((e) => console.error("retention cleanup failed", e));

app.server.listen(PORT, HOST, () => {
  console.log(`agent service on ${HOST}:${PORT} (auth ${identity.authEnabled ? "on" : "off"})`);
  console.log(`projects dir: ${PROJECTS_DIR}`);
  console.log(`runs dir: ${RUNS_DIR}`);
  void loadProjectsLenient(PROJECTS_DIR, (file, err) =>
    console.error(`project file ${file} is invalid: ${err instanceof Error ? err.message : String(err)}`),
  )
    .then(({ projects, errors }) => {
      console.log(`loaded ${projects.length} project(s)${errors.length ? `, ${errors.length} invalid file(s)` : ""}`);
      if (projects.length === 0) {
        console.warn(
          `WARNING: no projects loaded from ${PROJECTS_DIR}. Copy projects.example.json to <projects dir>/<name>.json (see README); until then only ad-hoc URLs work, and credential redaction has nothing to redact.`,
        );
      }
    })
    .catch((e) => console.error(`WARNING: cannot read projects dir ${PROJECTS_DIR}:`, e instanceof Error ? e.message : e));
});
