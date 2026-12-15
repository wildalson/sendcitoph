import { Router, type Request, type Response } from "express";
import { and, eq } from "drizzle-orm";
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
  parseIps,
} from "../lib/a2p-policy";
import { queueA2p } from "./studio";
import { requireAdmin } from "../lib/auth";

export const a2pIngress = Router();
export const a2pAdmin = Router();
a2pAdmin.get("/integration", async (req, res) => {
  const actor = (req as any).user;
  if (actor.role !== "client" || !can(actor, "accessApiCredentials")) {
    res.sendStatus(403);
    return;
  }
  const [account] = await db
    .select({
      systemId: a2pAccounts.systemId,
      enabled: a2pAccounts.enabled,
      tps: a2pAccounts.tps,
      allowedIps: a2pAccounts.allowedIps,
    })
    .from(a2pAccounts)
    .where(eq(a2pAccounts.owner, actor.id));
  res.json({
    account: account ?? null,
    platformEnabled: integrationEnabled(),
    smppPort: process.env.ORBIT_SMPP_PORT || null,
  });
});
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
  if (!/^orbit\d+$/.test(systemId) || !password || password.length > 128)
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
    /^Bearer (orbit\d+)\.([A-Za-z0-9_-]{43})$/,
  );
  if (!raw) throw new A2pError(401, "Invalid credentials");
  return authenticateIntegration(raw[1], raw[2], "HTTP", req.ip ?? "");
}
export async function messageStatus(owner: number, id: string) {
  const [row] = await db
    .select({ request: a2pRequests, job: jobs, record: messageRecordsTable })
    .from(a2pRequests)
    .leftJoin(jobs, eq(jobs.id, a2pRequests.id))
    .leftJoin(
      messageRecordsTable,
      eq(messageRecordsTable.taskId, a2pRequests.task),
    )
    .where(and(eq(a2pRequests.owner, owner), eq(a2pRequests.id, id)));
  if (!row) throw new A2pError(404, "Message not found");
  const status =
    row.record?.sendResult ??
    (row.job?.status === "Failed"
      ? "unknown"
      : row.job?.status === "Cancelled"
        ? "failed"
        : row.job?.status === "Sending"
          ? "processing"
          : "queued");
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
    res.json(await messageStatus(auth.owner, req.params.id));
  } catch (e) {
    failure(res, e);
  }
});
const configPath = "/admin/clients/:id/integration";
a2pAdmin.get(configPath, async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const owner = Number(req.params.id);
  if (!Number.isSafeInteger(owner) || owner < 1) {
    res.sendStatus(400);
    return;
  }
  const [account] = await db
    .select({
      systemId: a2pAccounts.systemId,
      product: a2pAccounts.product,
      enabled: a2pAccounts.enabled,
      tps: a2pAccounts.tps,
      allowedIps: a2pAccounts.allowedIps,
    })
    .from(a2pAccounts)
    .where(eq(a2pAccounts.owner, owner));
  const products = await db
    .select({ id: productsTable.id, name: productsTable.name })
    .from(productsTable)
    .where(eq(productsTable.userId, owner));
  res.json({
    account: account ?? null,
    products,
    platformEnabled: integrationEnabled(),
    smppPort: process.env.ORBIT_SMPP_PORT || null,
  });
});
a2pAdmin.put(configPath, async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  try {
    const owner = Number(req.params.id),
      product = Number(req.body?.product),
      tps = Number(req.body?.tps);
    if (
      !Number.isSafeInteger(owner) ||
      owner < 1 ||
      !Number.isSafeInteger(product) ||
      product < 1 ||
      !Number.isInteger(tps) ||
      tps < 1 ||
      tps > 10 ||
      typeof req.body.enabled !== "boolean" ||
      typeof req.body.allowedIps !== "string"
    )
      throw new A2pError(400, "Invalid integration configuration");
    const allowedIps = parseIps(req.body.allowedIps);
    const rotate = req.body.rotate === true;
    const result = await db.transaction(async (tx) => {
      const [user] = await tx
        .select()
        .from(usersTable)
        .where(and(eq(usersTable.id, owner), eq(usersTable.role, "client")));
      if (!user) throw new A2pError(404, "Client not found");
      const [p] = await tx
        .select()
        .from(productsTable)
        .where(
          and(eq(productsTable.id, product), eq(productsTable.userId, owner)),
        );
      if (!p) throw new A2pError(400, "Select a client-owned workspace");
      if (req.body.enabled && !can(user, "accessApiCredentials"))
        throw new A2pError(
          422,
          "Enable API Credentials permission on the client first",
        );
      const creds = generateCredentials();
      const systemId = "orbit" + owner;
      const config = {
        product,
        tps,
        allowedIps,
        enabled: req.body.enabled,
        updatedAt: new Date(),
      };
      const [newAccount] = await tx
        .insert(a2pAccounts)
        .values({
          owner,
          systemId,
          httpHash: hashCredential(creds.http),
          smppHash: hashCredential(creds.smpp),
          ...config,
        })
        .onConflictDoNothing()
        .returning({ owner: a2pAccounts.owner });
      if (!newAccount)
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
          .where(eq(a2pAccounts.owner, owner));
      return {
        systemId,
        credentials:
          newAccount || rotate
            ? {
                httpToken: systemId + "." + creds.http,
                smppPassword: creds.smpp,
              }
            : null,
      };
    });
    res.set("Cache-Control", "no-store").json(result);
  } catch (e) {
    failure(res, e);
  }
});
