import { Router } from "express";
import {
  db,
  usersTable,
  messageRecordsTable,
  productsTable,
  type User,
} from "@workspace/db";
import { and, asc, eq, gte, ne, sql } from "drizzle-orm";

const router = Router();

// Message timestamps are stored as UTC in PostgreSQL timestamp columns.
const todayStart = sql`(date_trunc('day', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila') AT TIME ZONE 'Asia/Manila') AT TIME ZONE 'UTC'`;
const monthStart = sql`(date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila') AT TIME ZONE 'Asia/Manila') AT TIME ZONE 'UTC'`;
const liveRecord = ne(messageRecordsTable.sendResult, "simulated");
const today = gte(messageRecordsTable.createdAt, todayStart);

router.get("/dashboard/summary", async (req, res) => {
  const actor = (req as { user?: User }).user!;
  const [[wallet], [stats], productBalances] = await Promise.all([
    db
      .select({
        balance: usersTable.balance,
        reservedBalance: usersTable.reservedBalance,
        availableBalance: sql<string>`${usersTable.balance} - ${usersTable.reservedBalance}`,
      })
      .from(usersTable)
      .where(eq(usersTable.id, actor.id)),
    db
      .select({
        todaySent: sql<string>`count(*) filter (where ${today} and ${liveRecord})`,
        monthSent: sql<string>`count(*) filter (where ${liveRecord})`,
        todaySuccessful: sql<number>`count(*) filter (where ${today} and ${messageRecordsTable.sendResult} in ('accepted','delivered'))::integer`,
        todayDelivered: sql<string>`count(*) filter (where ${today} and ${messageRecordsTable.sendResult} = 'delivered')`,
        todayFailed: sql<string>`count(*) filter (where ${today} and ${messageRecordsTable.sendResult} = 'failed')`,
        todaySimulated: sql<string>`count(*) filter (where ${today} and ${messageRecordsTable.sendResult} = 'simulated')`,
      })
      .from(messageRecordsTable)
      .innerJoin(
        productsTable,
        eq(messageRecordsTable.productId, productsTable.id),
      )
      .where(
        and(
          eq(productsTable.userId, actor.id),
          gte(messageRecordsTable.createdAt, monthStart),
        ),
      ),
    // Retain the legacy response fields for existing API consumers.
    db
      .select({
        productId: productsTable.id,
        productName: productsTable.name,
        balance: productsTable.balance,
      })
      .from(productsTable)
      .where(eq(productsTable.userId, actor.id)),
  ]);

  if (!wallet) {
    res.status(401).json({ error: "Session expired" });
    return;
  }

  const todaySent = Number(stats.todaySent);
  const todayDelivered = Number(stats.todayDelivered);
  res.json({
    balance: Number(wallet.balance),
    wallet,
    todaySent,
    monthSent: Number(stats.monthSent),
    todayDelivered,
    todaySuccessful: Number(stats.todaySuccessful),
    todayFailed: Number(stats.todayFailed),
    todaySimulated: Number(stats.todaySimulated),
    successRate:
      todaySent > 0
        ? Math.round((stats.todaySuccessful / todaySent) * 1000) / 10
        : 0,
    productBalances: productBalances.map((p) => ({
      ...p,
      balance: Number(p.balance),
    })),
  });
});

router.get("/dashboard/traffic", async (req, res) => {
  const actor = (req as { user?: User }).user!;
  const day = sql<number>`extract(day from ((${messageRecordsTable.createdAt} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Manila'))::integer`;
  const traffic = await db
    .select({
      day,
      productId: productsTable.id,
      productName: productsTable.name,
      count: sql<string>`count(*)`,
    })
    .from(messageRecordsTable)
    .innerJoin(
      productsTable,
      eq(messageRecordsTable.productId, productsTable.id),
    )
    .where(
      and(
        gte(messageRecordsTable.createdAt, monthStart),
        liveRecord,
        actor.role === "admin" ? undefined : eq(productsTable.userId, actor.id),
      ),
    )
    .groupBy(day, productsTable.id, productsTable.name)
    .orderBy(asc(day), asc(productsTable.id));

  res.json(traffic.map((point) => ({ ...point, count: Number(point.count) })));
});

export default router;
