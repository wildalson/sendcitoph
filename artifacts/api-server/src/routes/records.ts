import { can } from "@workspace/api-zod/permissions";
import { Router } from "express";
import {
  db,
  a2pAccounts,
  a2pRequests,
  billingRecordsTable,
  messageRecordsTable,
  details,
  tasksTable,
  productsTable,
  usersTable,
} from "@workspace/db";
import { eq, and, gte, lte, lt, desc, sql, inArray } from "drizzle-orm";
import { ListRecordsQueryParams } from "@workspace/api-zod";
import { detectPhilippineOperator, PREFIX_OPERATOR } from "../lib/ph-operators";
import { fetchLaafficReports } from "../lib/laaffic-reports";
import {
  chargeDeliveredRecords,
  refreshTaskCounters,
} from "../lib/delivery-charging";

const router = Router();

async function refreshLaafficReportsForRecords(
  records: Array<{
    accountRoute?: boolean;
    record: typeof messageRecordsTable.$inferSelect;
    appId: string | null;
    apiKey: string | null;
    apiSecret: string | null;
  }>,
) {
  const candidates = records.filter(
    (r) => r.accountRoute && r.record.sendResult === "submitted",
  );
  if (candidates.length === 0) return;

  const first = candidates[0];
  if (!first?.appId || !first.apiKey || !first.apiSecret) return;

  const reports = await fetchLaafficReports(
    {
      appId: first.appId,
      apiKey: first.apiKey,
      apiSecret: first.apiSecret,
    },
    candidates.map((r) => r.record.messageId),
  );

  for (const candidate of candidates) {
    const report = reports.get(candidate.record.messageId);
    if (!report) continue;
    await db
      .update(messageRecordsTable)
      .set({
        sendResult: report.sendResult,
        deliveredAt: report.deliveredAt,
        failReason: report.failReason,
      })
      .where(eq(messageRecordsTable.id, candidate.record.id));
  }

  await chargeDeliveredRecords(
    candidates
      .filter(
        (candidate) =>
          reports.get(candidate.record.messageId)?.sendResult === "delivered",
      )
      .map((candidate) => candidate.record.id),
  );
  await refreshTaskCounters(
    candidates.map((candidate) => candidate.record.taskId),
  );
}

// Enterprise records: one filtered query definition for list, totals, and CSV.
router.get("/records/management", async (req, res) => {
  const user = (req as any).user;
  if (!can(user, "viewDeliveryReports")) {
    res.sendStatus(403);
    return;
  }
  const q = req.query;
  const value = (key: string) =>
    typeof q[key] === "string" ? (q[key] as string) : "";
  const date = (key: string) => {
    const v = value(key);
    if (!v) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw Error("Invalid date");
    const d = new Date(v + "T00:00:00+08:00");
    if (!Number.isFinite(d.getTime())) throw Error("Invalid date");
    return d;
  };
  try {
    const currency = value("currency") === "USD" ? "USD" : "PHP",
      rate = Number(process.env.ORBIT_USD_PHP_RATE);
    if (currency === "USD" && (!Number.isFinite(rate) || rate <= 0)) {
      res.status(422).json({ error: "USD conversion rate not configured" });
      return;
    }
    const multiplier = currency === "USD" ? 1 / rate : 1;
    const created = sql<Date>`coalesce(${a2pRequests.createdAt},${tasksTable.createdAt},${messageRecordsTable.createdAt})`;
    const normalized = sql<string>`regexp_replace(${messageRecordsTable.recipient},'[^0-9]','','g')`;
    const prefix = sql<string>`case when length(${normalized})=12 and left(${normalized},2)='63' then '0'||substring(${normalized},3,3) when length(${normalized})=10 then '0'||left(${normalized},3) else left(${normalized},4) end`;
    const prefixOperator = sql<string>`case ${sql.join(
      Object.entries(PREFIX_OPERATOR).map(
        ([p, o]) => sql`when ${prefix}=${p} then ${o}`,
      ),
      sql` `,
    )} else 'Unknown' end`;
    const operator = sql<string>`coalesce(${messageRecordsTable.operator},(${prefixOperator}))`;
    const source = sql<string>`coalesce(${a2pRequests.protocol},'PORTAL')`;
    const appName = sql<string>`coalesce(${a2pAccounts.name},${productsTable.name},'Unknown')`;
    const productType = sql<string>`coalesce(${a2pAccounts.productType},'SMS')`;
    const cost = sql<string>`coalesce((select sum(b.amount) from ${billingRecordsTable} b where b.task_id=${messageRecordsTable.taskId} and b.description='Delivered SMS: '||${messageRecordsTable.messageId}),0)`;
    const billed = sql<number>`coalesce((select sum(b.message_count) from ${billingRecordsTable} b where b.task_id=${messageRecordsTable.taskId} and b.description='Delivered SMS: '||${messageRecordsTable.messageId}),0)`;
    const conditions = [];
    if (user.role !== "admin")
      conditions.push(eq(productsTable.userId, user.id));
    const start = date("start"),
      end = date("end");
    if (start && end && start > end) {
      res.status(400).json({ error: "Invalid date range" });
      return;
    }
    if (start) conditions.push(gte(created, start));
    if (end) conditions.push(lt(created, new Date(end.getTime() + 86400000)));
    if (value("source")) conditions.push(eq(source, value("source")));
    if (value("operator")) conditions.push(eq(operator, value("operator")));
    if (value("mnc"))
      conditions.push(
        value("mnc") === "unknown"
          ? sql`${messageRecordsTable.mnc} is null`
          : eq(messageRecordsTable.mnc, value("mnc")),
      );
    if (value("result"))
      conditions.push(
        eq(
          messageRecordsTable.sendResult,
          value("result") as typeof messageRecordsTable.$inferSelect.sendResult,
        ),
      );
    if (value("app")) conditions.push(eq(appName, value("app")));
    if (value("type")) conditions.push(eq(productType, value("type")));
    if (value("messageType") && value("messageType") !== "SMS")
      conditions.push(sql`false`);
    const where = and(...conditions);
    const base = () =>
      db
        .select({
          record: messageRecordsTable,
          appName,
          operator,
          source,
          productType,
          created,
          content: sql<string>`coalesce(${details.content},${tasksTable.messageContent})`,
          sender: sql<string>`coalesce(${details.sender},${tasksTable.senderId})`,
          messageId: sql<string>`coalesce(${a2pRequests.id},${messageRecordsTable.messageId})`,
          cost,
          billed,
        })
        .from(messageRecordsTable)
        .innerJoin(
          productsTable,
          eq(messageRecordsTable.productId, productsTable.id),
        )
        .innerJoin(tasksTable, eq(messageRecordsTable.taskId, tasksTable.id))
        .leftJoin(details, eq(details.record, messageRecordsTable.id))
        .leftJoin(a2pRequests, eq(a2pRequests.task, messageRecordsTable.taskId))
        .leftJoin(a2pAccounts, eq(a2pAccounts.systemId, a2pRequests.appId))
        .where(where);

    // Aggregate with original expressions (explicit aliases for subqueries).
    const totals = await db.execute(
      sql`select count(*)::integer as total, count(*) filter (where send_result <> 'simulated')::integer as sent, count(*) filter (where send_result='delivered')::integer as successful,count(*) filter (where send_result='failed')::integer as failed,coalesce(sum(actual_cost),0) as cost,coalesce(sum(billed_number),0) as billed from (select ${messageRecordsTable.sendResult} as send_result,${cost} as actual_cost,${billed} as billed_number from ${messageRecordsTable} inner join ${productsTable} on ${messageRecordsTable.productId}=${productsTable.id} inner join ${tasksTable} on ${messageRecordsTable.taskId}=${tasksTable.id} left join ${details} on ${details.record}=${messageRecordsTable.id} left join ${a2pRequests} on ${a2pRequests.task}=${messageRecordsTable.taskId} left join ${a2pAccounts} on ${a2pAccounts.systemId}=${a2pRequests.appId} ${where ? sql`where ${where}` : sql``}) filtered`,
    );
    const t = totals.rows[0] ?? {};
    const total = Number(t.total ?? 0),
      sent = Number(t.sent ?? 0),
      successful = Number(t.successful ?? 0),
      failed = Number(t.failed ?? 0);
    const exportCsv = value("export") === "csv";
    if (exportCsv && !can(user, "exportReports")) {
      res.sendStatus(403);
      return;
    }
    if (exportCsv && total > 10000) {
      res
        .status(422)
        .json({
          error: "Narrow filters to 10,000 records or fewer for export",
        });
      return;
    }
    const page = Math.max(
        1,
        Math.min(100000, Math.trunc(Number(value("page")) || 1)),
      ),
      size = 50;
    const list = await base()
      .orderBy(
        desc(messageRecordsTable.createdAt),
        desc(messageRecordsTable.id),
      )
      .limit(exportCsv ? 10000 : size)
      .offset(exportCsv ? 0 : (page - 1) * size);
    const rows = list.map((r) => ({
      id: r.record.id,
      appName: r.appName,
      messageType: "SMS",
      operator: r.operator,
      mnc: r.record.mnc,
      recipient: r.record.recipient,
      result: r.record.sendResult,
      cost: Number(r.cost) * multiplier,
      createdTime: r.created,
      sendingTime: r.record.sendingAt,
      content: r.content,
      senderId: r.sender,
      messageId: r.messageId,
      billedNumber: Number(r.billed),
      status: r.record.sendResult,
      finishingTime: r.record.finishedAt ?? r.record.deliveredAt,
      source: r.source,
      type: r.productType,
      failReason: r.record.failReason,
    }));
    if (exportCsv) {
      const headers = [
        "App name",
        "Message type",
        "Operator",
        "Recipient",
        "Result",
        `Cost (${currency})`,
        "Created time",
        "Sending time",
        "SMS/MMS content",
        "Sender ID",
        "Message ID",
        "Billed number",
        "Status",
        "Finishing time",
      ];
      const cell = (x: unknown) => {
        let s = x instanceof Date ? x.toISOString() : String(x ?? "");
        if (typeof x === "string" && /^[=+@\-\t\r]/.test(s)) s = "'" + s;
        return '"' + s.replace(/"/g, '""') + '"';
      };
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="message-records.csv"',
      );
      res.send(
        [
          headers.map(cell).join(","),
          ...rows.map((r) =>
            [
              r.appName,
              r.messageType,
              r.operator,
              r.recipient,
              r.result,
              r.cost,
              r.createdTime,
              r.sendingTime,
              r.content,
              r.senderId,
              r.messageId,
              r.billedNumber,
              r.status,
              r.finishingTime,
            ]
              .map(cell)
              .join(","),
          ),
        ].join("\n"),
      );
      return;
    }
    const applications = await db
      .select({ name: a2pAccounts.name })
      .from(a2pAccounts)
      .where(
        user.role === "admin" ? undefined : eq(a2pAccounts.owner, user.id),
      );
    res.json({
      rows,
      page,
      total,
      pageSize: size,
      currency,
      usdAvailable: Number.isFinite(rate) && rate > 0,
      rate: currency === "USD" ? rate : null,
      applications: [...new Set(applications.map((a) => a.name))],
      summary: {
        cost: Number(t.cost ?? 0) * multiplier,
        billed: Number(t.billed ?? 0),
        totalSent: sent,
        successful,
        failed,
        successRate: sent ? (100 * successful) / sent : 0,
      },
    });
  } catch (e) {
    res
      .status(400)
      .json({
        error:
          e instanceof Error && e.message === "Invalid date"
            ? e.message
            : "Unable to load message records",
      });
  }
});

router.get("/records", async (req, res) => {
  if (!can((req as any).user, "viewDeliveryReports")) {
    res.sendStatus(403);
    return;
  }
  const parsed = ListRecordsQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query parameters" });
    return;
  }
  const params = parsed.data;
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 20;

  const conditions = [];
  const user = (req as any).user;
  if (user.role !== "admin") {
    conditions.push(eq(productsTable.userId, user.id));
  }
  if (params.sendResult) {
    conditions.push(eq(messageRecordsTable.sendResult, params.sendResult));
  } else {
    conditions.push(
      sql`${messageRecordsTable.sendResult} in ('delivered', 'failed', 'unknown', 'simulated')`,
    );
  }
  if (params.productId) {
    conditions.push(eq(messageRecordsTable.productId, params.productId));
  }
  if (params.taskId) {
    conditions.push(eq(messageRecordsTable.taskId, params.taskId));
  }
  if (params.startTime) {
    conditions.push(
      gte(messageRecordsTable.createdAt, params.startTime as Date),
    );
  }
  if (params.endTime) {
    conditions.push(lte(messageRecordsTable.createdAt, params.endTime as Date));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const records = await db
    .select({
      accountRoute: sql<boolean>`not exists (select 1 from dispatch_details d where d.record=${messageRecordsTable.id} and d.gateway<>'account')`,
      record: messageRecordsTable,
      taskName: tasksTable.name,
      messageContent: sql<string>`coalesce(${details.content}, ${tasksTable.messageContent})`,
      senderId: sql<string>`coalesce(${details.sender}, ${tasksTable.senderId})`,
      productName: productsTable.name,
      appId: usersTable.httpApiKey,
      apiKey: usersTable.smppSystemId,
      apiSecret: usersTable.smppPassword,
    })
    .from(messageRecordsTable)
    .leftJoin(tasksTable, eq(messageRecordsTable.taskId, tasksTable.id))
    .leftJoin(details, eq(details.record, messageRecordsTable.id))
    .leftJoin(
      productsTable,
      eq(messageRecordsTable.productId, productsTable.id),
    )
    .leftJoin(usersTable, eq(productsTable.userId, usersTable.id))
    .where(whereClause)
    .orderBy(desc(messageRecordsTable.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  await refreshLaafficReportsForRecords(records);

  const refreshedRecords =
    records.length > 0
      ? await db
          .select({
            accountRoute: sql<boolean>`not exists (select 1 from dispatch_details d where d.record=${messageRecordsTable.id} and d.gateway<>'account')`,
            record: messageRecordsTable,
            taskName: tasksTable.name,
            messageContent: sql<string>`coalesce(${details.content}, ${tasksTable.messageContent})`,
            senderId: sql<string>`coalesce(${details.sender}, ${tasksTable.senderId})`,
            productName: productsTable.name,
          })
          .from(messageRecordsTable)
          .leftJoin(tasksTable, eq(messageRecordsTable.taskId, tasksTable.id))
          .leftJoin(details, eq(details.record, messageRecordsTable.id))
          .leftJoin(
            productsTable,
            eq(messageRecordsTable.productId, productsTable.id),
          )
          .where(
            inArray(
              messageRecordsTable.id,
              records.map((r) => r.record.id),
            ),
          )
          .orderBy(desc(messageRecordsTable.createdAt))
      : [];

  const totalRows = await db
    .select({ count: sql<number>`count(*)` })
    .from(messageRecordsTable)
    .leftJoin(
      productsTable,
      eq(messageRecordsTable.productId, productsTable.id),
    )
    .where(whereClause);

  res.json({
    data: refreshedRecords.map((r) => ({
      id: r.record.id,
      taskId: r.record.taskId,
      taskName: r.taskName ?? "",
      messageContent: r.messageContent ?? "",
      senderId: r.senderId || "Laaffic default",
      productId: r.record.productId,
      productName: r.productName ?? "",
      operator: detectPhilippineOperator(r.record.recipient),
      recipient: r.record.recipient,
      sendResult: r.record.sendResult,
      failReason: r.record.failReason,
      deliveredAt: r.record.deliveredAt,
      deliveryLatency: r.record.deliveryLatency,
      cost: Number(r.record.cost),
      messageId: r.record.messageId,
      createdAt: r.record.createdAt,
    })),
    total: Number(totalRows[0]?.count ?? 0),
    page,
    pageSize,
  });
});

router.get("/records/stats", async (req, res) => {
  if (!can((req as any).user, "viewDeliveryReports")) {
    res.sendStatus(403);
    return;
  }
  const user = (req as any).user;
  const allRecords = await db
    .select({
      accountRoute: sql<boolean>`not exists (select 1 from dispatch_details d where d.record=${messageRecordsTable.id} and d.gateway<>'account')`,
      record: messageRecordsTable,
    })
    .from(messageRecordsTable)
    .leftJoin(
      productsTable,
      eq(messageRecordsTable.productId, productsTable.id),
    )
    .where(
      user.role === "admin" ? undefined : eq(productsTable.userId, user.id),
    );
  const rows = allRecords.map((r) => r.record);
  const totalSent = rows.length;
  const totalDelivered = rows.filter(
    (r) => r.sendResult === "delivered",
  ).length;
  const totalFailed = rows.filter((r) => r.sendResult === "failed").length;
  const totalCost = rows
    .filter((r) => r.sendResult === "delivered")
    .reduce((sum, r) => sum + Number(r.cost), 0);
  const latencies = rows
    .filter((r) => r.deliveryLatency != null)
    .map((r) => r.deliveryLatency!);
  const avgLatencyMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
      : 0;

  res.json({
    totalSent,
    totalDelivered,
    totalFailed,
    deliveryRate:
      totalSent > 0 ? Math.round((totalDelivered / totalSent) * 1000) / 10 : 0,
    totalCost: Math.round(totalCost * 1000000) / 1000000,
    avgLatencyMs,
  });
});

export default router;
