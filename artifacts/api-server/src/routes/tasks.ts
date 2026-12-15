import { Router } from "express";
import {
  db,
  tasksTable,
  productsTable,
  usersTable,
  jobs,
  messageRecordsTable,
} from "@workspace/db";
import { eq, and, desc } from "drizzle-orm";
import { CreateTaskBody, ListTasksQueryParams } from "@workspace/api-zod";
import { legacyQueue } from "./studio";
import crypto from "crypto";

const router = Router();

function mapTask(t: typeof tasksTable.$inferSelect, productName: string) {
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
      productName: productsTable.name,
    })
    .from(tasksTable)
    .leftJoin(productsTable, eq(tasksTable.productId, productsTable.id))
    .where(whereClause)
    .orderBy(desc(tasksTable.createdAt))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  const total = await db
    .select({ id: tasksTable.id })
    .from(tasksTable)
    .leftJoin(productsTable, eq(tasksTable.productId, productsTable.id))
    .where(whereClause);

  res.json({
    data: tasks.map((r) => mapTask(r.task, r.productName ?? "")),
    total: total.length,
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

  const [productRow] = await db
    .select({
      product: productsTable,
      user: usersTable,
    })
    .from(productsTable)
    .leftJoin(usersTable, eq(productsTable.userId, usersTable.id))
    .where(eq(productsTable.id, productId));

  if (!productRow) {
    res.status(400).json({ error: "Product not found" });
    return;
  }
  const product = productRow.product;
  const owner = productRow.user;
  const user = (req as any).user;
  if (user.role !== "admin" && product.userId !== user.id) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }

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
  const id = parseInt(req.params.id);
  const [row] = await db
    .select({
      task: tasksTable,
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
    t.sentCount > 0 ? (t.deliveredCount / t.sentCount) * 100 : 0;
  const deliveryRate =
    t.totalRecipients > 0 ? (t.deliveredCount / t.totalRecipients) * 100 : 0;

  res.json({
    ...mapTask(t, row.productName ?? ""),
    successRate: Math.round(successRate * 10) / 10,
    deliveryRate: Math.round(deliveryRate * 10) / 10,
  });
});

router.delete("/tasks/:id", async (req, res) => {
  const id = parseInt(req.params.id);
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
    if (job || record) return false;
    await tx.delete(tasksTable).where(eq(tasksTable.id, id));
    return true;
  });
  if (!result) {
    res
      .status(409)
      .json({
        error:
          "Cancel queued campaigns from Campaigns. Campaign history with delivery records is retained.",
      });
    return;
  }
  res.status(204).end();
});

export default router;
