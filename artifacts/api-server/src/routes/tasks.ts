import { Router } from "express";
import {
  a2pRequests,
  db,
  tasksTable,
  productsTable,
  usersTable,
  jobs,
  messageRecordsTable,
} from "@workspace/db";
import { eq, and, desc, count, sql } from "drizzle-orm";
import { CreateTaskBody, ListTasksQueryParams } from "@workspace/api-zod";
import { legacyQueue } from "./studio";
import crypto from "crypto";

const router = Router();

// Keep confirmed handset deliveries separate from aggregator acceptance.
const successfulCount = sql<number>`(select count(*)::integer from ${messageRecordsTable} where ${messageRecordsTable.taskId}=${tasksTable.id} and ${messageRecordsTable.sendResult} in ('accepted','delivered'))`;
function mapTask(
  t: typeof tasksTable.$inferSelect,
  productName: string,
  successfulCount = 0,
) {
  return {
    id: t.id,
    name: t.name,
    productId: t.productId,
    productName,
    messageContent: t.messageContent,
    senderId: t.senderId,
    status: t.status,
    totalRecipients: t.totalRecipients,
    sentCount: t.sentCount,
    deliveredCount: t.deliveredCount,
    successfulCount,
    failedCount: t.failedCount,
    cost: Number(t.cost),
    scheduledAt: t.scheduledAt,
    createdAt: t.createdAt,
  };
}

router.get("/tasks", async (req, res) => {
  const parsed = ListTasksQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid query parameters" });
    return;
  }
  const params = parsed.data;
  const page = params.page ?? 1;
  const pageSize = params.pageSize ?? 20;
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    page > 100000 ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 100 ||
    (params.productId !== undefined &&
      (!Number.isInteger(params.productId) ||
        params.productId < 1 ||
        params.productId > 2147483647))
  ) {
    res.status(400).json({ error: "Invalid pagination or workspace ID" });
    return;
  }

  const conditions = [];
  const user = (req as any).user;
  if (user.role !== "admin") {
    conditions.push(eq(productsTable.userId, user.id));
  }
  if (params.status) {
    conditions.push(eq(tasksTable.status, params.status));
  }
  if (params.productId) {
    conditions.push(eq(tasksTable.productId, params.productId));
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const tasks = await db
    .select({
      task: tasksTable,
      successfulCount,
      productName: productsTable.name,
    })
    .from(tasksTable)
    .leftJoin(productsTable, eq(tasksTable.productId, productsTable.id))
    .where(whereClause)
    .orderBy(desc(tasksTable.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const [totals] = await db
    .select({ total: count() })
    .from(tasksTable)
    .leftJoin(productsTable, eq(tasksTable.productId, productsTable.id))
    .where(whereClause);

  res.json({
    data: tasks.map((r) =>
      mapTask(r.task, r.productName ?? "", r.successfulCount),
    ),
    total: totals.total,
    page,
    pageSize,
  });
});

router.post("/tasks", async (req, res) => {
  const parsed = CreateTaskBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const { name, productId, messageContent, recipients, scheduledAt } =
    parsed.data;
  const senderId = parsed.data.senderId?.trim() ?? "";

  const user = (req as any).user;
  const [productRow] = await db
    .select({
      product: productsTable,
      user: usersTable,
    })
    .from(productsTable)
    .leftJoin(usersTable, eq(productsTable.userId, usersTable.id))
    .where(
      and(
        eq(productsTable.id, productId),
        user.role === "admin" ? undefined : eq(productsTable.userId, user.id),
      ),
    );

  if (!productRow) {
    res.status(400).json({ error: "Product not found" });
    return;
  }
  const product = productRow.product;
  const owner = productRow.user;
  if (!owner) {
    res.sendStatus(400);
    return;
  }
  try {
    const task = await legacyQueue(
      owner,
      {
        id: crypto.randomUUID(),
        name,
        product: productId,
        body: messageContent,
        sender: senderId,
        gateway: "account",
        lists: [],
        numbers: recipients.join(","),
        consent: true,
      },
      scheduledAt ?? new Date(),
    );
    res.status(201).json(mapTask(task, product.name));
  } catch {
    res.status(400).json({
      error: "Check recipients, permissions, gateway and sender approval",
    });
  }
});

router.get("/tasks/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
    res.sendStatus(404);
    return;
  }
  const [row] = await db
    .select({
      task: tasksTable,
      successfulCount,
      productName: productsTable.name,
    })
    .from(tasksTable)
    .leftJoin(productsTable, eq(tasksTable.productId, productsTable.id))
    .where(
      (req as any).user.role === "admin"
        ? eq(tasksTable.id, id)
        : and(
            eq(tasksTable.id, id),
            eq(productsTable.userId, (req as any).user.id),
          ),
    );

  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const t = row.task;
  const successRate =
    t.sentCount > 0 ? (row.successfulCount / t.sentCount) * 100 : 0;
  const deliveryRate =
    t.totalRecipients > 0 ? (t.deliveredCount / t.totalRecipients) * 100 : 0;

  res.json({
    ...mapTask(t, row.productName ?? "", row.successfulCount),
    successRate: Math.round(successRate * 10) / 10,
    deliveryRate: Math.round(deliveryRate * 10) / 10,
  });
});

router.delete("/tasks/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1 || id > 2147483647) {
    res.sendStatus(404);
    return;
  }
  const [row] = await db
    .select({ taskId: tasksTable.id })
    .from(tasksTable)
    .leftJoin(productsTable, eq(tasksTable.productId, productsTable.id))
    .where(
      (req as any).user.role === "admin"
        ? eq(tasksTable.id, id)
        : and(
            eq(tasksTable.id, id),
            eq(productsTable.userId, (req as any).user.id),
          ),
    );
  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const result = await db.transaction(async (tx) => {
    const [task] = await tx
      .select({ id: tasksTable.id })
      .from(tasksTable)
      .where(eq(tasksTable.id, id))
      .for("update");
    if (!task) return false;
    const [job] = await tx
      .select({ id: jobs.id })
      .from(jobs)
      .where(eq(jobs.task, id))
      .limit(1);
    const [record] = await tx
      .select({ id: messageRecordsTable.id })
      .from(messageRecordsTable)
      .where(eq(messageRecordsTable.taskId, id))
      .limit(1);
    const [request] = await tx
      .select({ id: a2pRequests.id })
      .from(a2pRequests)
      .where(eq(a2pRequests.task, id))
      .limit(1);
    if (job || record || request) return false;
    await tx.delete(tasksTable).where(eq(tasksTable.id, id));
    return true;
  });
  if (!result) {
    res.status(409).json({
      error:
        "Cancel queued campaigns from Campaigns. Campaign history with delivery records is retained.",
    });
    return;
  }
  res.status(204).end();
});

export default router;
