import { Router } from "express";
import {
  a2pAccounts,
  billingRecordsTable,
  db,
  productsTable,
  tasksTable,
} from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { CreateProductBody } from "@workspace/api-zod";

const router = Router();
const isWallet = (name: string) =>
  name.trim().toLowerCase() === "account wallet";

function getUser(req: any) {
  return req.user;
}

function productWhere(req: any, productId: number) {
  const user = getUser(req);
  return user.role === "admin"
    ? eq(productsTable.id, productId)
    : and(eq(productsTable.id, productId), eq(productsTable.userId, user.id));
}

function mapProduct(product: typeof productsTable.$inferSelect) {
  return {
    id: product.id,
    name: product.name,
    spid: product.spid,
    type: product.type,
    balance: Number(product.balance),
    createdAt: product.createdAt,
  };
}

const productBody = CreateProductBody.refine(
  ({ name, spid, balance }) =>
    name.trim().length > 0 &&
    name.length <= 160 &&
    spid.trim().length > 0 &&
    spid.length <= 128 &&
    (balance === undefined || (balance >= 0 && balance < 1e14)),
);

router.get("/products", async (req, res) => {
  const user = getUser(req);
  const products = await db
    .select()
    .from(productsTable)
    .where(
      user.role === "admin" ? undefined : eq(productsTable.userId, user.id),
    );
  res.json(products.map(mapProduct));
});

router.post("/products", async (req, res) => {
  const parsed = productBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const user = getUser(req);
  const { name, spid, type, balance = 0 } = parsed.data;
  if (isWallet(name)) {
    res.status(400).json({ error: "Account wallet is reserved for billing" });
    return;
  }
  if (user.role !== "admin" && balance !== 0) {
    res
      .status(403)
      .json({ error: "Clients cannot create products with starting balance" });
    return;
  }
  const [product] = await db
    .insert(productsTable)
    .values({
      userId: user.id,
      name: name.trim(),
      spid: spid.trim(),
      type,
      balance: String(balance),
    })
    .returning();
  res.status(201).json(mapProduct(product));
});

router.get("/products/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    res.sendStatus(404);
    return;
  }
  const [product] = await db
    .select()
    .from(productsTable)
    .where(productWhere(req, id));
  if (!product) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  res.json(mapProduct(product));
});

router.put("/products/:id", async (req, res) => {
  const id = Number(req.params.id);
  const user = getUser(req);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    res.sendStatus(404);
    return;
  }
  const parsed = productBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid request body" });
    return;
  }
  const { name, spid, type, balance } = parsed.data;
  if (isWallet(name)) {
    res.status(400).json({ error: "Account wallet is reserved for billing" });
    return;
  }
  const result = await db.transaction(async (tx) => {
    const [product] = await tx
      .select()
      .from(productsTable)
      .where(productWhere(req, id))
      .for("update");
    if (!product) return { status: 404, error: "Not found" } as const;
    if (isWallet(product.name))
      return {
        status: 409,
        error: "Manage the account wallet through Billing",
      } as const;
    const [assigned] = await tx
      .select({ id: a2pAccounts.systemId })
      .from(a2pAccounts)
      .where(eq(a2pAccounts.product, id))
      .limit(1);
    if (assigned)
      return {
        status: 409,
        error: "Manage this workspace from Client API Provisioning",
      } as const;
    const [updated] = await tx
      .update(productsTable)
      .set({
        name: name.trim(),
        spid: spid.trim(),
        type,
        ...(user.role === "admin" && balance !== undefined
          ? { balance: String(balance) }
          : {}),
      })
      .where(eq(productsTable.id, id))
      .returning();
    return { product: updated };
  });
  if ("error" in result) {
    res.status(result.status ?? 500).json({ error: result.error });
    return;
  }
  res.json(mapProduct(result.product));
});

router.delete("/products/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0 || id > 2147483647) {
    res.sendStatus(404);
    return;
  }
  const result = await db.transaction(async (tx) => {
    // FOR UPDATE also serializes against FK writers taking a key-share lock.
    const [product] = await tx
      .select()
      .from(productsTable)
      .where(productWhere(req, id))
      .for("update");
    if (!product) return { status: 404, error: "Not found" } as const;
    if (isWallet(product.name))
      return {
        status: 409,
        error: "Manage the account wallet through Billing",
      } as const;
    const [assigned] = await tx
      .select({ id: a2pAccounts.systemId })
      .from(a2pAccounts)
      .where(eq(a2pAccounts.product, id))
      .limit(1);
    if (assigned)
      return {
        status: 409,
        error: "An assigned API workspace cannot be deleted",
      } as const;
    const [task] = await tx
      .select({ id: tasksTable.id })
      .from(tasksTable)
      .where(eq(tasksTable.productId, id))
      .limit(1);
    const [entry] = await tx
      .select({ id: billingRecordsTable.id })
      .from(billingRecordsTable)
      .where(eq(billingRecordsTable.productId, id))
      .limit(1);
    if (task || entry || Number(product.balance) !== 0)
      return {
        status: 409,
        error: "Workspace has campaign history or a balance",
      } as const;
    await tx.delete(productsTable).where(eq(productsTable.id, id));
    return null;
  });
  if (result) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.sendStatus(204);
});

export default router;
