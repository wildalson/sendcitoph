import http from "node:http";
import { pool } from "@workspace/db";
import app from "./app";
import { pollDeliveryReports } from "./lib/delivery-report-poller";
import { logger } from "./lib/logger";
import { validateServerConfig } from "./lib/production-config";
import { startSmppServer } from "./lib/smpp-server";
import { schemaReadinessQuery } from "./routes/health";
import { processQueue, recoverInterruptedJobs } from "./routes/studio";

const { host, port } = validateServerConfig(process.env);
const shutdownTimeout = 55_000;
const server = http.createServer(
  { headersTimeout: 15_000, requestTimeout: 35_000, keepAliveTimeout: 5_000 },
  app,
);
app.locals.draining = true;
let stopping = false;
let stopSmpp = async () => {};
let stopQueue = async () => {};
let stopPoller = async () => {};
let releaseWorkerLock = () => {};

function scheduleWork(
  name: string,
  work: () => Promise<unknown>,
  interval: number,
  delay: number,
) {
  let active = true;
  let pending: Promise<void> = Promise.resolve();
  let timer = setTimeout(run, delay);
  function run() {
    if (!active) return;
    pending = work()
      .then(
        () => {},
        () => {
          logger.error({ operation: name }, "Background task failed");
        },
      )
      .finally(() => {
        if (active) timer = setTimeout(run, interval);
      });
  }
  return async () => {
    active = false;
    clearTimeout(timer);
    await pending;
  };
}

async function shutdown(reason: string, status = 0) {
  if (stopping) return;
  stopping = true;
  app.locals.draining = true;
  logger.info({ reason }, "Draining API, SMPP and background work");
  const deadline = setTimeout(() => {
    logger.error(
      "Shutdown deadline exceeded. Incomplete SMS jobs require reconciliation",
    );
    server.closeAllConnections();
    process.exit(1);
  }, shutdownTimeout);
  try {
    const httpClosed = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    server.closeIdleConnections();
    const results = await Promise.allSettled([
      stopQueue(),
      stopPoller(),
      stopSmpp(),
      httpClosed,
    ]);
    if (results.some((result) => result.status === "rejected")) status = 1;
    releaseWorkerLock();
    await pool.end();
  } catch {
    logger.error("Shutdown encountered an error");
    status = 1;
  } finally {
    clearTimeout(deadline);
  }
  logger.info({ status }, "Shutdown complete");
  process.exit(status);
}

pool.on("error", () => logger.error("An idle database connection was lost"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

async function start() {
  const client = await pool.connect();
  if (stopping) {
    client.release(true);
    return;
  }
  // Session-level lock stays on this dedicated connection until drain completes.
  const onWorkerConnectionLost = () => {
    logger.fatal(
      "Database worker lock connection was lost. Stopping to avoid parallel dispatch",
    );
    process.exit(1);
  };
  client.on("error", onWorkerConnectionLost);
  client.on("end", onWorkerConnectionLost);
  releaseWorkerLock = () => {
    client.off("error", onWorkerConnectionLost);
    client.off("end", onWorkerConnectionLost);
    client.release(true);
  };
  const workerLockQuery = {
    text: "SELECT pg_try_advisory_lock(1396920320, 1) AS acquired",
    query_timeout: 2_000,
  };
  const { rows } = await client.query<{ acquired: boolean }>(workerLockQuery);
  if (stopping) return;
  if (!rows[0]?.acquired) {
    logger.error("Another SendcitoPH worker already holds the database lock");
    return shutdown("worker already running", 1);
  }
  try {
    const schema = await client.query(schemaReadinessQuery);
    if (schema.rowCount !== 1) throw new Error("Missing B2B migration marker");
  } catch {
    logger.error(
      "Database is unavailable or the required SendcitoPH migrations are missing",
    );
    return shutdown("database readiness failed", 1);
  }
  if (stopping) return;
  await recoverInterruptedJobs();
  if (stopping) return;
  stopSmpp = await startSmppServer(
    () => void shutdown("SMPP listener failed", 1),
  );
  if (stopping) return;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      server.on("error", () => void shutdown("HTTP listener failed", 1));
      resolve();
    });
  });
  if (stopping) return;
  app.locals.draining = false;
  stopQueue = scheduleWork("SMS queue", processQueue, 1_000, 0);
  stopPoller = scheduleWork(
    "delivery reports",
    pollDeliveryReports,
    60_000,
    10_000,
  );
  logger.info(
    { host, port, sandbox: process.env.ORBIT_SANDBOX_ONLY === "true" },
    "API ready",
  );
}

void start().catch(() => {
  logger.error(
    "Could not start SendcitoPH. Check database, migrations, listener ports and TLS files",
  );
  void shutdown("startup failed", 1);
});
