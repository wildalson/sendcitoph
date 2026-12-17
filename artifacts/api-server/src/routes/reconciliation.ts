import { Router } from "express";
import {
  db,
  usersTable as users,
  messageRecordsTable as records,
  productsTable as products,
  a2pRequests,
  connections,
  details,
} from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { prepaidRecord, settleRecord } from "../lib/delivery-charging";

const router = Router();
router.use("/admin/reconciliation", (req, res, next) => {
  if ((req as any).user?.role !== "admin") {
    res.sendStatus(403);
    return;
  }
  res.set("Cache-Control", "no-store");
  next();
});
router.get("/admin/reconciliation", async (req, res) => {
  const page = Math.min(
      Math.max(Math.floor(Number(req.query.page) || 1), 1),
      1000000,
    ),
    pageSize = 40;
  const pending = and(
    eq(records.inFlight, false),
    sql`(${records.sendResult}='unknown' or (${records.sendResult}='submitted' and ${records.createdAt} <= (now() at time zone 'UTC')-interval '24 hours'))`,
  );
  const rows = await db
    .select({
      id: records.id,
      clientId: users.id,
      username: users.username,
      taskId: records.taskId,
      recipient: records.recipient,
      prepaid: prepaidRecord,
      amount: sql<string>`case when ${prepaidRecord} then ${records.cost} else ${records.held} end`,
      segments: records.segments,
      status: records.sendResult,
      messageId: sql<string>`coalesce(${a2pRequests.id},${records.attemptId},'record-'||${records.id}::text)`,
      attemptId: records.attemptId,
      route: sql<string>`coalesce(${connections.data}->>'name',nullif(${details.gateway},''),'Legacy or unknown route')`,
      sendingAt: records.sendingAt,
      providerRef: sql<
        string | null
      >`case when ${records.sendResult}='submitted' then ${records.messageId} end`,
      createdAt: records.createdAt,
      reason: records.failReason,
    })
    .from(records)
    .innerJoin(products, eq(products.id, records.productId))
    .innerJoin(users, eq(users.id, products.userId))
    .leftJoin(details, eq(details.record, records.id))
    .leftJoin(
      connections,
      and(eq(connections.id, details.gateway), eq(connections.owner, users.id)),
    )
    .leftJoin(a2pRequests, eq(a2pRequests.task, records.taskId))
    .where(pending)
    .orderBy(desc(records.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  const [count] = await db
    .select({ total: sql<number>`count(*)::integer` })
    .from(records)
    .where(pending);
  res.json({ rows, total: count.total, page, pageSize });
});
router.post("/admin/reconciliation/:id", async (req, res) => {
  const id = Number(req.params.id),
    { outcome, reference } = req.body ?? {};
  if (
    !Number.isSafeInteger(id) ||
    id < 1 ||
    !["delivered", "failed"].includes(outcome) ||
    typeof reference !== "string" ||
    reference.trim().length < 5 ||
    reference.length > 200 ||
    /[\r\n]/.test(reference)
  ) {
    res.status(422).json({
      error:
        "Enter a final outcome and supplier reference of 5–200 characters.",
    });
    return;
  }
  const result = await db.transaction((tx) =>
    settleRecord(tx, id, {
      outcome,
      admin: { id: (req as any).user.id, reference: reference.trim() },
      reason: "Confirmed failed by supplier review",
    }),
  );
  if (result === "settled" || result === "duplicate") {
    res.json({ ok: true });
    return;
  }
  res.status(result === "missing" ? 404 : 409).json({
    error:
      result === "unfunded"
        ? "No historical hold. Reconcile this legacy entry separately."
        : "Record is no longer eligible for review. Refresh the list.",
  });
});
export default router;
