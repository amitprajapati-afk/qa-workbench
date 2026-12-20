import path from "node:path";
import { CostLedger } from "./cost.js";
import { envNumber } from "./env.js";
import { DEV_ORIGINS, listenHost, loadIdentityConfig } from "./identity.js";
import { parseAllowedOrigins } from "./requestGuard.js";
import { cleanupRuns } from "./retention.js";
import { LocalChromiumProvider } from "./browser/provider.js";
import { createServer } from "./app.js";

/** Thin entrypoint: reads env, builds the real dependencies, listens, handles signals. */
const PORT = Number(process.env.PORT ?? 4000);
const HOST = listenHost(process.env);
const RUNS_DIR = path.resolve("runs");
const identity = loadIdentityConfig(process.env); // throws (refuses to start) if auth is on without a secret

const app = createServer({
  projectsDir: path.resolve(process.env.PROJECTS_DIR ?? "projects"),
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
void cleanupRuns(RUNS_DIR, RUN_RETENTION_DAYS)
  .then((n) => n > 0 && console.log(`retention: deleted ${n} run file(s) older than ${RUN_RETENTION_DAYS} days`))
  .catch((e) => console.error("retention cleanup failed", e));

app.server.listen(PORT, HOST, () =>
  console.log(`agent service on ${HOST}:${PORT} (auth ${identity.authEnabled ? "on" : "off"})`),
);
