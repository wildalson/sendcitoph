import { getClientPermissions } from "@workspace/api-zod/permissions";
import { randomUUID } from "node:crypto";
import { Router } from "express";
import {
  db,
  usersTable,
  loginAuditTable,
  messageRecordsTable,
  tasksTable,
  productsTable,
  billingRecordsTable,
  channelsTable,
  details,
} from "@workspace/db";
import { eq, desc, sql, and, inArray } from "drizzle-orm";
import { detectPhilippineOperator } from "../lib/ph-operators";
import { decimalAmount, adjustmentKey } from "../lib/admin-wallet";
import { seal } from "../lib/vault";
import {
  hashPassword,
  requireAdmin,
  revokeUserSessions,
  validNewPassword,
} from "../lib/auth";
import { prepaidRecord } from "../lib/delivery-charging";

const router = Router();

router.param("id", (_req, res, next, value) => {
  if (!/^[1-9][0-9]*$/.test(value) || Number(value) > 2147483647) {
    res.status(400).json({ error: "Invalid record ID" });
    return;
  }
  next();
});

function formatClient(c: any) {
  return {
    id: c.id,
    username: c.username,
    email: c.email ?? "",
    phone: c.phone,
    companyName: c.companyName,
    role: c.role,
    status: c.status,
    createdAt: c.createdAt,
    reservedBalance: Number(c.reservedBalance),
    smsRate: Number(c.smsRate),
    balance: Number(c.balance),
    emailVerified: c.emailVerified ?? false,
    phoneVerified: c.phoneVerified ?? false,
    permissions: getClientPermissions(c.permissions),
  };
}

router.get("/admin/settings", async (req, res) => {
  if (!(await requireAdmin(req, res))) return;
  const enabled = process.env.ORBIT_A2P_ENABLED === "true";
  const rate = Number(process.env.ORBIT_USD_PHP_RATE);
  res.json({
    sandbox: process.env.ORBIT_SANDBOX_ONLY === "true",
    http: enabled,
    smpp: enabled && Boolean(process.env.ORBIT_SMPP_PORT),
    publicRegistration: process.env.ENABLE_PUBLIC_REGISTRATION === "true",
    google: Boolean(process.env.GOOGLE_CLIENT_ID),
    emailOtp: Boolean(
      process.env.RESEND_API_KEY && process.env.ORBIT_EMAIL_FROM,
    ),
    usdRate: Number.isFinite(rate) && rate > 0 ? rate : null,
  });
});

router.get("/admin/stats", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const [clients] = await db
    .select({
      count: sql<string>`count(*)`,
      active: sql<string>`count(*) filter (where ${usersTable.status}='active')`,
      totalBalance: sql<string>`coalesce(sum(${usersTable.balance}),0)`,
    })
    .from(usersTable)
    .where(eq(usersTable.role, "client"));
  const totalClients = Number(clients.count),
    activeClients = Number(clients.active),
    totalBalance = Number(clients.totalBalance);
  const [revenue] = await db
    .select({
      total: sql<string>`coalesce(sum(${billingRecordsTable.amount}),0)`,
    })
    .from(billingRecordsTable)
    .where(
      and(
        eq(billingRecordsTable.type, "sms"),
        sql`${billingRecordsTable.messageCount}<>0`,
      ),
    );

  const [msgStats] = await db
    .select({
      totalSent: sql<number>`count(*) filter (where ${messageRecordsTable.sendResult} <> 'simulated')`,
      totalSimulated: sql<number>`count(*) filter (where ${messageRecordsTable.sendResult} = 'simulated')`,
      totalSuccessful: sql<number>`count(*) filter (where ${messageRecordsTable.sendResult} in ('accepted','delivered'))::integer`,
      totalDelivered: sql<number>`count(*) filter (where ${messageRecordsTable.sendResult} = 'delivered')`,
      totalFailed: sql<number>`count(*) filter (where ${messageRecordsTable.sendResult} = 'failed')`,
    })
    .from(messageRecordsTable);

  const totalSent = Number(msgStats?.totalSent ?? 0);
  const totalDelivered = Number(msgStats?.totalDelivered ?? 0);
  const totalFailed = Number(msgStats?.totalFailed ?? 0);
  const totalRevenue = Number(revenue.total);

  // Legacy account-route estimates reuse the customer's retail rate.
  // Admit only linked post-upgrade deliveries with a plausible provider cost.
  const [margin] = (
    await db.execute(sql`
      with delivered as (
        select
          case when ${prepaidRecord} then ${messageRecordsTable.cost} else ${billingRecordsTable.amount} end as charged,
          case
            when ${messageRecordsTable.attemptId} is not null
              and ${details.gateway} not in ('', 'account', 'test')
              and ${details.estimate} ~ '^[0-9]{1,15}([.][0-9]{1,18})?$'
            then round(${details.estimate}::numeric, 6)
          end as supplier_estimate
        from ${messageRecordsTable}
        inner join ${productsTable}
          on ${productsTable.id} = ${messageRecordsTable.productId}
        inner join ${usersTable}
          on ${usersTable.id} = ${productsTable.userId} and ${usersTable.role} = 'client'
        left join ${billingRecordsTable}
          on ${billingRecordsTable.messageRecordId} = ${messageRecordsTable.id}
          and ${billingRecordsTable.productId} = ${messageRecordsTable.productId}
          and ${billingRecordsTable.taskId} = ${messageRecordsTable.taskId}
          and ${billingRecordsTable.type} = 'sms'
          and ${billingRecordsTable.messageCount} > 0
          and ${billingRecordsTable.amount} > 0
        left join ${details}
          on ${details.record} = ${messageRecordsTable.id}
        where ${messageRecordsTable.sendResult} in ('accepted','delivered')
      ), matched as (
        select *, charged is not null and coalesce(supplier_estimate, 0) > 0 as comparable
        from delivered
      )
      select
        count(*) filter (where comparable) as included,
        count(*) filter (where not comparable) as excluded,
        count(*) filter (where comparable and charged < supplier_estimate) as losses,
        coalesce(sum(charged) filter (where comparable), 0)::text as charged,
        coalesce(sum(supplier_estimate) filter (where comparable), 0)::text as supplier_estimate,
        coalesce(sum(charged - supplier_estimate) filter (where comparable), 0)::text as gross_margin
      from matched
    `)
  ).rows;

  res.json({
    totalClients,
    activeClients,
    totalBalance: Math.round(totalBalance * 100) / 100,
    totalSent,
    totalSimulated: Number(msgStats.totalSimulated),
    totalDelivered,
    totalSuccessful: Number(msgStats.totalSuccessful),
    successRate: totalSent
      ? Math.round((msgStats.totalSuccessful / totalSent) * 10000) / 100
      : 0,
    totalFailed,
    deliveryRate:
      totalSent > 0 ? Math.round((totalDelivered / totalSent) * 1000) / 10 : 0,
    totalRevenue: Math.round(totalRevenue * 100) / 100,
    profitability: {
      included: Number(margin.included),
      excluded: Number(margin.excluded),
      losses: Number(margin.losses),
      charged: String(margin.charged),
      supplierEstimate: String(margin.supplier_estimate),
      grossMargin: String(margin.gross_margin),
    },
  });
});

router.get("/admin/clients", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const clients = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      email: usersTable.email,
      phone: usersTable.phone,
      companyName: usersTable.companyName,
      status: usersTable.status,
      smsRate: usersTable.smsRate,
      balance: usersTable.balance,
      permissions: usersTable.permissions,
      emailVerified: usersTable.emailVerified,
      phoneVerified: usersTable.phoneVerified,
      role: usersTable.role,
      reservedBalance: usersTable.reservedBalance,
      createdAt: usersTable.createdAt,
    })
    .from(usersTable)
    .where(eq(usersTable.role, "client"))
    .orderBy(desc(usersTable.createdAt));

  res.json(clients.map(formatClient));
});

router.post("/admin/clients", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const {
    username,
    email,
    password,
    phone,
    companyName,
    smsRate,
    balance,
    permissions,
    smppHost,
    smppPort,
    smppSystemId,
    smppPassword,
    httpApiKey,
  } = req.body;
  if (!username || !validNewPassword(password)) {
    res.status(400).json({
      error: "Username and password (10–72 UTF-8 bytes) are required",
    });
    return;
  }

  const rate = decimalAmount(
    smsRate === undefined ? "0.25" : smsRate,
    6,
    9999.999999,
  );
  const initial = decimalAmount(
    balance === undefined ? 0 : balance,
    4,
    100000000,
  );
  if (!rate || !initial || Number(rate) <= 0) {
    res.status(400).json({
      error:
        "Enter a positive SMS rate (up to six decimals) and non-negative opening balance (up to four decimals)",
    });
    return;
  }
  if (
    typeof username !== "string" ||
    !/^[a-zA-Z0-9_.-]{3,40}$/.test(username) ||
    (email != null &&
      email !== "" &&
      (typeof email !== "string" ||
        email.length > 254 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
  ) {
    res
      .status(400)
      .json({ error: "Check the username and any optional email address" });
    return;
  }
  if (
    [smppHost, smppPort, smppSystemId, smppPassword, httpApiKey].some(Boolean)
  ) {
    res.status(400).json({
      error: "Configure supplier credentials through Provider routes",
    });
    return;
  }
  const encoded = await hashPassword(password);
  const user = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(usersTable)
      .values({
        username,
        email: email ? email.toLowerCase() : null,
        password: encoded,
        phone: phone || null,
        companyName: companyName || null,
        role: "client",
        status: "active",
        smsRate: rate,
        balance: initial,
        permissions: JSON.stringify(getClientPermissions(permissions)),
      })
      .onConflictDoNothing()
      .returning();
    if (created && Number(initial) > 0) {
      const [wallet] = await tx
        .insert(productsTable)
        .values({
          userId: created.id,
          name: "Account wallet",
          spid: randomUUID(),
          type: "WS",
          balance: initial,
        })
        .returning({ id: productsTable.id });
      await tx.insert(billingRecordsTable).values({
        productId: wallet.id,
        type: "recharge",
        amount: initial,
        messageCount: 0,
        description: `Opening balance (PHP; admin #${adminId})`,
        adjustmentKey: `opening:${created.id}`,
        balanceAfter: initial,
      });
    }
    return created;
  });
  if (!user) {
    res.status(409).json({ error: "Username or email already taken" });
    return;
  }
  res.status(201).json(formatClient(user));
});

router.get("/admin/clients/:id", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const id = parseInt(req.params.id);
  const [user] = await db
    .select()
    .from(usersTable)
    .where(and(eq(usersTable.id, id), eq(usersTable.role, "client")));
  if (!user) {
    res.status(404).json({ error: "Client not found" });
    return;
  }

  const clientProducts = await db
    .select({ id: productsTable.id })
    .from(productsTable)
    .where(eq(productsTable.userId, id));
  const clientProductIds = clientProducts.map((p) => p.id);
  const billingHistory = await db
    .select()
    .from(billingRecordsTable)
    .where(
      clientProductIds.length > 0
        ? inArray(billingRecordsTable.productId, clientProductIds)
        : sql`false`,
    )
    .orderBy(desc(billingRecordsTable.createdAt))
    .limit(20);

  const records = await db
    .select({
      record: messageRecordsTable,
      senderId: sql<string>`coalesce(${details.sender},${tasksTable.senderId})`,
      messageContent: sql<string>`coalesce(${details.content},${tasksTable.messageContent})`,
    })
    .from(messageRecordsTable)
    .leftJoin(tasksTable, eq(messageRecordsTable.taskId, tasksTable.id))
    .leftJoin(details, eq(details.record, messageRecordsTable.id))
    .where(
      clientProductIds.length > 0
        ? inArray(messageRecordsTable.productId, clientProductIds)
        : sql`false`,
    )
    .orderBy(desc(messageRecordsTable.createdAt))
    .limit(20);

  res.json({
    ...formatClient(user),
    billing: billingHistory.map((b) => ({
      id: b.id,
      type: b.type,
      amount: Number(b.amount),
      description: b.description,
      createdAt: b.createdAt,
    })),
    records: records.map((r) => ({
      id: r.record.id,
      recipient: r.record.recipient,
      senderId: r.senderId || "Generic SID",
      messageContent: r.messageContent || "",
      sendResult: r.record.sendResult,
      cost: Number(r.record.cost),
      createdAt: r.record.createdAt,
    })),
  });
});

router.put("/admin/clients/:id", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const id = parseInt(req.params.id);
  const {
    username,
    email,
    phone,
    companyName,
    smsRate,
    status,
    permissions,
    password,
    smppHost,
    smppPort,
    smppSystemId,
    smppPassword,
    httpApiKey,
  } = req.body;

  const updates: Record<string, any> = {};
  if (username !== undefined) updates.username = username;
  if (email !== undefined) updates.email = email;
  if (phone !== undefined) updates.phone = phone || null;
  if (companyName !== undefined) updates.companyName = companyName || null;
  if (smsRate !== undefined) {
    const rate = decimalAmount(smsRate, 6, 9999.999999);
    if (!rate || Number(rate) <= 0) {
      res
        .status(400)
        .json({ error: "Enter a positive SMS rate with up to six decimals" });
      return;
    }
    updates.smsRate = rate;
  }
  if (status !== undefined) {
    if (status !== "active" && status !== "suspended") {
      res.status(400).json({ error: "Invalid account status" });
      return;
    }
    updates.status = status;
  }
  if (
    username !== undefined &&
    (typeof username !== "string" || !/^[a-zA-Z0-9_.-]{3,40}$/.test(username))
  ) {
    res.status(400).json({ error: "Invalid username" });
    return;
  }
  if (email !== undefined) {
    if (
      typeof email !== "string" ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      res.status(400).json({ error: "Invalid email" });
      return;
    }
    updates.email = email.toLowerCase();
  }
  if (permissions !== undefined)
    updates.permissions = JSON.stringify(getClientPermissions(permissions));
  if (password) {
    if (!validNewPassword(password)) {
      res.status(400).json({ error: "Password must be 10–72 UTF-8 bytes" });
      return;
    }
    updates.password = await hashPassword(password);
  }
  if (
    [smppHost, smppPort, smppSystemId, smppPassword, httpApiKey].some(
      (v) => v !== undefined,
    )
  ) {
    res.status(400).json({
      error: "Configure supplier credentials through Provider routes",
    });
    return;
  }
  if (Object.keys(updates).length === 0) {
    res.status(400).json({ error: "No account changes supplied" });
    return;
  }
  const updated = await db.transaction(async (tx) => {
    const [client] = await tx
      .select()
      .from(usersTable)
      .where(and(eq(usersTable.id, id), eq(usersTable.role, "client")))
      .for("update");
    if (!client) return undefined;
    const emailChanged =
      updates.email !== undefined && updates.email !== client.email;
    if (emailChanged) updates.emailVerified = false;
    if (phone !== undefined && (phone || null) !== client.phone)
      updates.phoneVerified = false;
    const [row] = await tx
      .update(usersTable)
      .set(updates)
      .where(eq(usersTable.id, id))
      .returning();
    if (
      password ||
      emailChanged ||
      row.username !== client.username ||
      row.status !== client.status
    ) {
      await revokeUserSessions(tx, id);
    }
    return row;
  });
  if (!updated) {
    res.status(404).json({ error: "Client not found" });
    return;
  }

  res.json(formatClient(updated));
});

router.delete("/admin/clients/:id", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const id = parseInt(req.params.id);
  const outcome = await db.transaction(async (tx) => {
    const [user] = await tx
      .select({
        balance: usersTable.balance,
        reserved: usersTable.reservedBalance,
      })
      .from(usersTable)
      .where(and(eq(usersTable.id, id), eq(usersTable.role, "client")))
      .for("update");
    if (!user) return 404;
    const [workspace] = await tx
      .select({ id: productsTable.id })
      .from(productsTable)
      .where(eq(productsTable.userId, id))
      .limit(1);
    const [audit] = await tx
      .select({ id: loginAuditTable.id })
      .from(loginAuditTable)
      .where(eq(loginAuditTable.userId, id))
      .limit(1);
    if (
      workspace ||
      audit ||
      Number(user.balance) !== 0 ||
      Number(user.reserved) !== 0
    )
      return 409;
    await tx.delete(usersTable).where(eq(usersTable.id, id));
    return 200;
  });
  if (outcome !== 200) {
    res.status(outcome).json({
      error:
        outcome === 404
          ? "Client not found"
          : "This account has a balance, workspace or audit history. Suspend it to retain its records.",
    });
    return;
  }
  res.json({ success: true });
});

router.post("/admin/clients/:id/balance", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const id = Number(req.params.id),
    { amount, description } = req.body ?? {};
  const value = decimalAmount(amount, 4, 100000000, true);
  const key = adjustmentKey(id, req.get("Idempotency-Key"));
  if (
    !Number.isSafeInteger(id) ||
    id < 1 ||
    !value ||
    Number(value) === 0 ||
    !key ||
    (description !== undefined &&
      (typeof description !== "string" || description.length > 300))
  ) {
    res.status(400).json({
      error:
        "Supply Idempotency-Key, a non-zero amount with up to four decimals and an optional note of up to 300 characters",
    });
    return;
  }
  const credit = Number(value) > 0;
  const absolute = value.replace(/^-/, "");
  const type = credit ? "recharge" : "sms";
  const memo = `${credit ? "Admin recharge" : "Admin deduction"} (PHP; admin #${adminId})${description?.trim() ? ": " + description.trim() : ""}`;
  const result = await db.transaction(async (tx) => {
    const [client] = await tx
      .select()
      .from(usersTable)
      .where(and(eq(usersTable.id, id), eq(usersTable.role, "client")))
      .for("update");
    if (!client) return { error: "Client not found", status: 404 };
    const [prior] = await tx
      .select()
      .from(billingRecordsTable)
      .where(eq(billingRecordsTable.adjustmentKey, key));
    if (prior) {
      if (
        Number(prior.amount) !== Number(absolute) ||
        prior.type !== type ||
        prior.description !== memo
      )
        return {
          error: "Idempotency key is already used for a different adjustment",
          status: 409,
        };
      return {
        balance: Number(prior.balanceAfter),
        transactionId: prior.id,
        duplicate: true,
      };
    }
    const wallets = await tx
      .select()
      .from(productsTable)
      .where(
        and(
          eq(productsTable.userId, id),
          eq(productsTable.name, "Account wallet"),
        ),
      )
      .limit(2);
    let wallet = wallets[0];
    if (wallets.length > 1 || (wallet && wallet.type !== "WS"))
      return {
        error:
          "This client's account wallet needs review before its balance can be adjusted",
        status: 409,
      };
    const [updated] = await tx
      .update(usersTable)
      .set({ balance: sql`${usersTable.balance}+${value}::numeric` })
      .where(
        and(
          eq(usersTable.id, id),
          credit
            ? undefined
            : sql`${usersTable.balance}+${value}::numeric >= ${usersTable.reservedBalance}`,
        ),
      )
      .returning({ balance: usersTable.balance });
    if (!updated)
      return {
        error: "Insufficient available balance for deduction",
        status: 422,
      };
    if (!wallet)
      [wallet] = await tx
        .insert(productsTable)
        .values({
          userId: id,
          name: "Account wallet",
          spid: randomUUID(),
          type: "WS",
        })
        .returning();
    await tx
      .update(productsTable)
      .set({
        balance: sql`${productsTable.balance}+${value}::numeric`,
      })
      .where(eq(productsTable.id, wallet.id));
    const [entry] = await tx
      .insert(billingRecordsTable)
      .values({
        productId: wallet.id,
        type,
        amount: absolute,
        messageCount: 0,
        description: memo,
        adjustmentKey: key,
        balanceAfter: updated.balance,
      })
      .returning({ id: billingRecordsTable.id });
    return {
      balance: Number(updated.balance),
      transactionId: entry.id,
      duplicate: false,
    };
  });
  if ("error" in result) {
    res.status(result.status ?? 400).json({ error: result.error });
    return;
  }
  res.json(result);
});

// Admin channels CRUD
router.get("/admin/channels", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;
  const channels = await db
    .select()
    .from(channelsTable)
    .orderBy(desc(channelsTable.createdAt));
  res.json(channels.map(({ password: _password, ...channel }) => channel));
});

router.post("/admin/channels", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const {
    name,
    protocol,
    host,
    port,
    username,
    password,
    maxBindings,
    channelType,
  } = req.body;
  if (!name || !host || !port || !username || !password) {
    res
      .status(400)
      .json({ error: "name, host, port, username, password are required" });
    return;
  }

  const [channel] = await db
    .insert(channelsTable)
    .values({
      name,
      protocol: protocol ?? "SMPP",
      host,
      port: Number(port),
      username,
      password: "vault:v1:" + seal(password),
      maxBindings: Number(maxBindings ?? 5),
      channelType: channelType ?? "transmitter",
      status: "active",
      productId: null,
    })
    .returning();

  res.status(201).json({ ...channel, password: undefined });
});

router.put("/admin/channels/:id", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const id = parseInt(req.params.id);
  const {
    name,
    protocol,
    host,
    port,
    username,
    password,
    maxBindings,
    channelType,
    status,
  } = req.body;

  const updates: Record<string, any> = {};
  if (name !== undefined) updates.name = name;
  if (protocol !== undefined) updates.protocol = protocol;
  if (host !== undefined) updates.host = host;
  if (port !== undefined) updates.port = Number(port);
  if (username !== undefined) updates.username = username;
  if (password) updates.password = "vault:v1:" + seal(password);
  if (maxBindings !== undefined) updates.maxBindings = Number(maxBindings);
  if (channelType !== undefined) updates.channelType = channelType;
  if (status !== undefined) updates.status = status;

  const [updated] = await db
    .update(channelsTable)
    .set(updates)
    .where(eq(channelsTable.id, id))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Channel not found" });
    return;
  }
  res.json({ ...updated, password: undefined });
});

router.delete("/admin/channels/:id", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const id = parseInt(req.params.id);
  await db.delete(channelsTable).where(eq(channelsTable.id, id));
  res.json({ success: true });
});

router.get("/admin/records", async (req, res) => {
  const adminId = await requireAdmin(req, res);
  if (!adminId) return;

  const page = parseInt(String(req.query.page ?? 1));
  const pageSize = parseInt(String(req.query.pageSize ?? 20));
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 1000000 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 250
  ) {
    res.status(400).json({ error: "Invalid page or page size" });
    return;
  }
  const sendResult = req.query.sendResult as string | undefined;

  const conditions = sendResult
    ? [eq(messageRecordsTable.sendResult, sendResult as any)]
    : [];
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const records = await db
    .select({
      record: messageRecordsTable,
      taskName: tasksTable.name,
      messageContent: sql<string>`coalesce(${details.content},${tasksTable.messageContent})`,
      senderId: sql<string>`coalesce(${details.sender},${tasksTable.senderId})`,
      productName: productsTable.name,
      clientId: usersTable.id,
      clientName: usersTable.username,
      clientCompany: usersTable.companyName,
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

  const totalRows = await db
    .select({ count: sql<number>`count(*)` })
    .from(messageRecordsTable)
    .where(whereClause);

  res.json({
    data: records.map((r) => ({
      id: r.record.id,
      clientId: r.clientId,
      clientName: r.clientName ?? "—",
      clientCompany: r.clientCompany ?? "",
      taskName: r.taskName ?? "—",
      messageContent: r.messageContent ?? "",
      senderId: r.senderId || "Generic SID",
      productName: r.productName ?? "",
      operator: detectPhilippineOperator(r.record.recipient),
      recipient: r.record.recipient,
      sendResult: r.record.sendResult,
      failReason: r.record.failReason,
      deliveredAt: r.record.deliveredAt,
      deliveryLatency: r.record.deliveryLatency,
      cost: Number(r.record.cost),
      createdAt: r.record.createdAt,
    })),
    total: Number(totalRows[0]?.count ?? 0),
    page,
    pageSize,
  });
});

export default router;
