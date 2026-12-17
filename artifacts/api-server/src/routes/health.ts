import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { pool } from "@workspace/db";

const router: IRouter = Router();

export const schemaReadinessQuery = {
  text: `SELECT 1 FROM sendcito_migrations WHERE version = 'b2b-v1'
    AND NOT EXISTS (
      SELECT users.reserved_balance, jobs.unit_rate, billing_records.message_record_id, gateway_ip_allowlist.destination
      FROM users CROSS JOIN jobs CROSS JOIN billing_records CROSS JOIN gateway_ip_allowlist WHERE FALSE
    )`,
  query_timeout: 2_000,
};

let lastProbe: { ready: boolean; expiresAt: number } | undefined;
let activeProbe: Promise<boolean> | undefined;

function databaseIsReady() {
  if (lastProbe && lastProbe.expiresAt > Date.now()) return lastProbe.ready;
  // Coalesce simultaneous probes so public checks don't occupy the whole pool.
  activeProbe ??= pool
    .query(schemaReadinessQuery)
    .then(
      (result) => result.rowCount === 1,
      () => false,
    )
    .then((ready) => {
      lastProbe = { ready, expiresAt: Date.now() + 1_000 };
      return ready;
    })
    .finally(() => {
      activeProbe = undefined;
    });
  return activeProbe;
}

router.get("/health/live", (_req, res) => {
  res.json(HealthCheckResponse.parse({ status: "ok" }));
});

router.get(["/health", "/health/ready"], async (req, res) => {
  if (req.app.locals.draining) {
    res.status(503).json({ status: "error", message: "Service unavailable" });
    return;
  }
  try {
    if (!(await databaseIsReady()) || req.app.locals.draining) {
      res.status(503).json({ status: "error", message: "Service unavailable" });
      return;
    }
    const data = HealthCheckResponse.parse({ status: "ok" });
    res.json(data);
  } catch {
    res.status(503).json({ status: "error", message: "Service unavailable" });
  }
});

export default router;
