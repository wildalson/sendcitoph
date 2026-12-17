import { Router } from "express";
import {
  db,
  billingRecordsTable,
  productsTable,
  tasksTable,
  messageRecordsTable,
  usersTable,
  type User,
} from "@workspace/db";
import { eq, and, ne, gte, lte, desc, sql } from "drizzle-orm";
import { ListBillingQueryParams } from "@workspace/api-zod";

const router = Router();

function parseDateQuery(value: unknown): unknown {
  if (typeof value !== "string") return value;
  // The API takes an instant. Require an offset to keep filters independent of host timezone.
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return value;
  return new Date(value);
}

router.get("/billing", async (req, res) => {
  const parsed = ListBillingQueryParams.safeParse({
    ...req.query,
    startTime: parseDateQuery(req.query.startTime),
    endTime: parseDateQuery(req.query.endTime),
  });
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query parameters" });
    return;
  }

  const { page, pageSize, productId, startTime, endTime } = parsed.data;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100 ||
    !Number.isSafeInteger((page - 1) * pageSize) ||
    (productId !== undefined &&
      (!Number.isInteger(productId) ||
        productId < 1 ||
        productId > 2147483647)) ||
    (startTime && endTime && startTime > endTime)
  ) {
    res.status(400).json({ error: "Invalid billing filters or page size" });
    return;
  }

  const actor = (req as { user?: User }).user!;
  const whereClause = and(
    actor.role === "admin" ? undefined : eq(productsTable.userId, actor.id),
    productId === undefined
      ? undefined
      : eq(billingRecordsTable.productId, productId),
    startTime ? gte(billingRecordsTable.createdAt, startTime) : undefined,
    endTime ? lte(billingRecordsTable.createdAt, endTime) : undefined,
  );

  const [records, [totals]] = await Promise.all([
    db
      .select({
        id: billingRecordsTable.id,
        productId: billingRecordsTable.productId,
        productName: productsTable.name,
        clientName: usersTable.username,
        taskId: billingRecordsTable.taskId,
        taskName: tasksTable.name,
        type: billingRecordsTable.type,
        amountExact: billingRecordsTable.amount,
        balanceAfter: billingRecordsTable.balanceAfter,
        messageCount: billingRecordsTable.messageCount,
        description: billingRecordsTable.description,
        createdAt: billingRecordsTable.createdAt,
      })
      .from(billingRecordsTable)
      .innerJoin(
        productsTable,
        eq(billingRecordsTable.productId, productsTable.id),
      )
      .leftJoin(usersTable, eq(productsTable.userId, usersTable.id))
      .leftJoin(tasksTable, eq(billingRecordsTable.taskId, tasksTable.id))
      .where(whereClause)
      .orderBy(
        desc(billingRecordsTable.createdAt),
        desc(billingRecordsTable.id),
      )
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db
      .select({ count: sql<string>`count(*)` })
      .from(billingRecordsTable)
      .innerJoin(
        productsTable,
        eq(billingRecordsTable.productId, productsTable.id),
      )
      .where(whereClause),
  ]);

  res.json({
    data: records.map((r) => ({
      ...r,
      clientName: r.clientName ?? "",
      amount: Number(r.amountExact),
      // Legacy delivery entries can contain a supplier message ID.
      description:
        actor.role === "client" && r.type === "sms" && r.messageCount > 0
          ? "SMS usage charge"
          : r.description,
    })),
    total: Number(totals.count),
    page,
    pageSize,
  });
});

router.get("/billing/summary", async (req, res) => {
  const actor = (req as { user?: User }).user!;
  const id = req.query.productId;
  if (
    id !== undefined &&
    (typeof id !== "string" ||
      !/^[1-9][0-9]*$/.test(id) ||
      Number(id) > 2147483647)
  ) {
    res.status(400).json({ error: "Invalid workspace" });
    return;
  }
  const scope = and(
    actor.role === "admin" ? undefined : eq(productsTable.userId, actor.id),
    id === undefined ? undefined : eq(productsTable.id, Number(id)),
  );
  const [[bills], [messages]] = await Promise.all([
    db
      .select({
        totalExpenseExact: sql<string>`coalesce(sum(${billingRecordsTable.amount}), 0)`,
        totalMessages: sql<string>`coalesce(sum(${billingRecordsTable.messageCount}), 0)`,
      })
      .from(billingRecordsTable)
      .innerJoin(
        productsTable,
        eq(billingRecordsTable.productId, productsTable.id),
      )
      .where(
        and(
          scope,
          eq(billingRecordsTable.type, "sms"),
          ne(billingRecordsTable.messageCount, 0),
        ),
      ),
    db
      .select({
        totalSent: sql<string>`count(*) filter (where ${messageRecordsTable.sendResult} <> 'simulated')`,
        totalSuccessful: sql<number>`count(*) filter (where ${messageRecordsTable.sendResult} in ('accepted','delivered'))::integer`,
        totalDelivered: sql<string>`count(*) filter (where ${messageRecordsTable.sendResult} = 'delivered')`,
        totalFailed: sql<string>`count(*) filter (where ${messageRecordsTable.sendResult} = 'failed')`,
        totalSimulated: sql<string>`count(*) filter (where ${messageRecordsTable.sendResult} = 'simulated')`,
      })
      .from(messageRecordsTable)
      .innerJoin(
        productsTable,
        eq(messageRecordsTable.productId, productsTable.id),
      )
      .where(scope),
  ]);
  const totalSent = Number(messages.totalSent);
  const totalDelivered = Number(messages.totalDelivered);
  res.json({
    totalExpense: Number(bills.totalExpenseExact),
    totalExpenseExact: bills.totalExpenseExact,
    totalMessages: Number(bills.totalMessages),
    totalSent,
    totalDelivered,
    totalSuccessful: Number(messages.totalSuccessful),
    successRate: totalSent
      ? Math.round((messages.totalSuccessful / totalSent) * 10000) / 100
      : 0,
    totalFailed: Number(messages.totalFailed),
    totalSimulated: Number(messages.totalSimulated),
    deliveryRate:
      totalSent > 0 ? Math.round((totalDelivered / totalSent) * 1000) / 10 : 0,
  });
});

export default router;
