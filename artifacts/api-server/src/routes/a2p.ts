import { randomBytes } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { and, eq, desc, sql } from "drizzle-orm";
import {
  a2pAccounts,
  a2pRequests,
  db,
  jobs,
  messageRecordsTable,
  productsTable,
  usersTable,
} from "@workspace/db";
import { can } from "@workspace/api-zod/permissions";
import {
  A2pError,
  allowedIp,
  equalCredential,
  generateCredentials,
  hashCredential,
  integrationEnabled,
  mayProvisionApplication,
  parseIps,
} from "../lib/a2p-policy";
import { queueA2p } from "./studio";

export const a2pIngress = Router();
export const a2pAdmin = Router();
function failure(res: Response, e: unknown) {
  if (e instanceof A2pError)
    return res.status(e.status).json({ error: e.message });
  return res.status(503).json({ error: "Integration temporarily unavailable" });
}
export async function authenticateIntegration(
  systemId: string,
  password: string,
  protocol: "HTTP" | "SMPP",
  ip: string,
) {
  if (!integrationEnabled()) throw new A2pError(503, "Integration disabled");
  if (
    !/^(orbit\d+|orb[a-f0-9]{12})$/.test(systemId) ||
    !password ||
    password.length > 128
  )
    throw new A2pError(401, "Invalid credentials");
  return authorizeIntegrationHash(
    systemId,
    hashCredential(password),
    protocol,
    ip,
  );
}
export async function authorizeIntegrationHash(
  systemId: string,
  hash: string,
  protocol: "HTTP" | "SMPP",
  ip: string,
) {
  if (!integrationEnabled()) throw new A2pError(503, "Integration disabled");
  const [row] = await db
    .select({ account: a2pAccounts, user: usersTable })
    .from(a2pAccounts)
    .innerJoin(usersTable, eq(usersTable.id, a2pAccounts.owner))
    .where(eq(a2pAccounts.systemId, systemId));
  if (
    !row ||
    !equalCredential(
      hash,
      protocol === "HTTP" ? row.account.httpHash : row.account.smppHash,
    )
  )
    throw new A2pError(401, "Invalid credentials");
  if (
    !row.account.enabled ||
    row.account.productType !== "SMS" ||
    ![protocol, "BOTH"].includes(row.account.accountType) ||
    row.user.status !== "active" ||
    row.user.role !== "client" ||
    !can(row.user, "accessApiCredentials") ||
    !can(row.user, "sendSms") ||
    !allowedIp(row.account.allowedIps, ip, protocol === "SMPP")
  )
    throw new A2pError(403, "Integration not authorized");
  return { owner: row.account.owner, systemId, hash };
}
async function authenticateHttp(req: Request) {
  const raw = req.headers.authorization?.match(
    /^Bearer (orbit\d+|orb[a-f0-9]{12})\.([A-Za-z0-9_-]{43})$/,
  );
  if (!raw) throw new A2pError(401, "Invalid credentials");
  return authenticateIntegration(raw[1], raw[2], "HTTP", req.ip ?? "");
}
export async function messageStatus(owner: number, id: string, appId: string) {
  const [row] = await db
    .select({ request: a2pRequests, job: jobs, record: messageRecordsTable })
    .from(a2pRequests)
    .leftJoin(jobs, eq(jobs.id, a2pRequests.id))
    .leftJoin(
      messageRecordsTable,
      eq(messageRecordsTable.taskId, a2pRequests.task),
    )
    .where(
      and(
        eq(a2pRequests.owner, owner),
        eq(a2pRequests.id, id),
        eq(a2pRequests.appId, appId),
      ),
    );
  if (!row) throw new A2pError(404, "Message not found");
  const status = row.record?.inFlight
    ? "processing"
    : (row.record?.sendResult ??
      (row.job?.status === "Failed"
        ? "unknown"
        : row.job?.status === "Cancelled"
          ? "failed"
          : row.job?.status === "Sending"
            ? "processing"
            : "queued"));
  return {
    messageId: id,
    status,
    createdAt: row.request.createdAt,
    deliveredAt: row.record?.deliveredAt ?? null,
    recipient: row.record?.recipient ?? null,
  };
}
a2pIngress.post("/v1/messages", async (req, res) => {
  try {
    const auth = await authenticateHttp(req);
    const key = req.get("Idempotency-Key");
    if (!key || !/^[\w.:-]{1,128}$/.test(key))
      throw new A2pError(400, "Valid Idempotency-Key required");
    if (req.body?.consent !== true)
      throw new A2pError(422, "Recipient authorization must be confirmed");
    const result = await queueA2p(
      auth.owner,
      auth.systemId,
      auth.hash,
      "HTTP",
      req.ip ?? "",
      req.body?.to,
      req.body?.text,
      key,
      0,
      req.body?.from ?? "",
    );
    res
      .status(result.duplicate ? 200 : 202)
      .json({ ...result, status: "accepted" });
  } catch (e) {
    failure(res, e);
  }
});
a2pIngress.get("/v1/messages/:id", async (req, res) => {
  try {
    const auth = await authenticateHttp(req);
    res.json(await messageStatus(auth.owner, req.params.id, auth.systemId));
  } catch (e) {
    failure(res, e);
  }
});

const applicationFields = {
  systemId: a2pAccounts.systemId,
  owner: a2pAccounts.owner,
  name: a2pAccounts.name,
  product: a2pAccounts.product,
  accountType: a2pAccounts.accountType,
  productType: a2pAccounts.productType,
  enabled: a2pAccounts.enabled,
  allowedIps: a2pAccounts.allowedIps,
  tps: a2pAccounts.tps,
  username: usersTable.username,
};
function actorOf(req: Request) {
  return (req as any).user;
}
function mayView(req: Request) {
  const actor = actorOf(req);
  return (
    actor.role === "admin" ||
    (actor.status === "active" && can(actor, "accessApiCredentials"))
  );
}
a2pAdmin.get("/applications", async (req, res) => {
  try {
    if (!mayView(req)) throw new A2pError(403, "API access disabled");
    const actor = actorOf(req);
    const rows = await db
      .select(applicationFields)
      .from(a2pAccounts)
      .innerJoin(usersTable, eq(usersTable.id, a2pAccounts.owner))
      .where(
        actor.role === "admin" ? undefined : eq(a2pAccounts.owner, actor.id),
      )
      .orderBy(desc(a2pAccounts.updatedAt));
    res.json({
      applications: rows,
      platformEnabled: integrationEnabled(),
      smppPort: process.env.ORBIT_SMPP_PORT || null,
    });
  } catch (e) {
    failure(res, e);
  }
});
function fields(body: any) {
  const {
    name,
    accountType,
    productType,
    allowedIps,
    enabled,
    tps = 1,
  } = body ?? {};
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().toLowerCase() === "account wallet" ||
    name.length > 80 ||
    !["HTTP", "SMPP", "BOTH"].includes(accountType) ||
    !["SMS", "VOICE"].includes(productType) ||
    typeof allowedIps !== "string" ||
    typeof enabled !== "boolean" ||
    !Number.isInteger(tps) ||
    tps < 1 ||
    tps > 10
  )
    throw new A2pError(400, "Invalid application configuration");
  const ips = parseIps(allowedIps);
  if (enabled && productType === "VOICE")
    throw new A2pError(422, "Voice is not supported yet");
  if (enabled && ["SMPP", "BOTH"].includes(accountType) && !ips)
    throw new A2pError(422, "SMPP requires an IP whitelist");
  return {
    name: name.trim(),
    accountType,
    productType,
    allowedIps: ips,
    enabled,
    tps,
    updatedAt: new Date(),
  };
}
a2pAdmin.post("/applications", async (req, res) => {
  try {
    if (!mayProvisionApplication(actorOf(req)))
      throw new A2pError(403, "Only administrators can configure applications");
    const config = fields(req.body);
    if (config.accountType === "BOTH")
      throw new A2pError(400, "Choose HTTP or SMPP");
    const owner = Number(req.body.owner);
    if (!Number.isSafeInteger(owner) || owner < 1)
      throw new A2pError(400, "Choose client");
    const result = await db.transaction(async (tx) => {
      const [user] = await tx
        .select()
        .from(usersTable)
        .where(and(eq(usersTable.id, owner), eq(usersTable.role, "client")))
        .for("update");
      if (
        !user ||
        user.status !== "active" ||
        !can(user, "accessApiCredentials")
      )
        throw new A2pError(403, "Client API access disabled");
      const [count] = await tx
        .select({ count: sql<number>`count(*)` })
        .from(a2pAccounts)
        .where(eq(a2pAccounts.owner, owner));
      if (Number(count.count) >= 20)
        throw new A2pError(422, "Application limit reached");
      const systemId = "orb" + randomBytes(6).toString("hex");
      const creds = generateCredentials();
      const [product] = await tx
        .insert(productsTable)
        .values({
          userId: owner,
          name: config.name,
          spid: systemId,
          type: "WS",
        })
        .returning();
      await tx.insert(a2pAccounts).values({
        ...config,
        owner,
        product: product.id,
        systemId,
        httpHash: hashCredential(creds.http),
        smppHash: hashCredential(creds.smpp),
      });
      return {
        systemId,
        productId: product.id,
        apiSecret: config.accountType === "HTTP" ? creds.http : creds.smpp,
      };
    });
    res.set("Cache-Control", "no-store").status(201).json(result);
  } catch (e) {
    failure(res, e);
  }
});
a2pAdmin.put("/applications/:id", async (req, res) => {
  try {
    if (!mayProvisionApplication(actorOf(req)))
      throw new A2pError(403, "Only administrators can configure applications");
    const config = fields(req.body),
      rotate = req.body.rotate === true;
    const result = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(a2pAccounts)
        .where(eq(a2pAccounts.systemId, req.params.id))
        .for("update");
      if (!row) throw new A2pError(404, "Application not found");
      if (
        row.accountType !== config.accountType ||
        row.productType !== config.productType
      )
        throw new A2pError(
          422,
          "Account and product type cannot be changed; create another application",
        );
      const [user] = await tx
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, row.owner));
      if (
        config.enabled &&
        (!user ||
          user.status !== "active" ||
          !can(user, "accessApiCredentials"))
      )
        throw new A2pError(403, "Client API access disabled");
      const creds = generateCredentials();
      await tx
        .update(a2pAccounts)
        .set({
          ...config,
          ...(rotate
            ? {
                httpHash: hashCredential(creds.http),
                smppHash: hashCredential(creds.smpp),
              }
            : {}),
        })
        .where(eq(a2pAccounts.systemId, row.systemId));
      return {
        systemId: row.systemId,
        productId: row.product,
        apiSecret: rotate
          ? row.accountType === "SMPP"
            ? creds.smpp
            : creds.http
          : null,
        smppSecret: rotate && row.accountType === "BOTH" ? creds.smpp : null,
      };
    });
    res.set("Cache-Control", "no-store").json(result);
  } catch (e) {
    failure(res, e);
  }
});
