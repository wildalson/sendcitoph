import { can as permitted } from "@workspace/api-zod/permissions";
import { Router } from "express";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { and, eq, desc, inArray, lte, gte, sql } from "drizzle-orm";
import {
  db,
  a2pAccounts,
  a2pRequests,
  studio,
  connections,
  jobs,
  archives,
  events,
  details,
  inboundMessages,
  loginAuditTable,
  productsTable,
  tasksTable,
  usersTable,
  messageRecordsTable,
  type User,
} from "@workspace/db";
import {
  campaign,
  managedCampaign,
  phone,
  plan,
  stateSchema,
  type Campaign,
  type State,
  type Gateway,
} from "@workspace/api-zod/studio";
import { open, seal, digest } from "../lib/vault";
import {
  assignGatewaySender,
  checkGatewayLabel,
  GatewayError,
  providerRoute,
  readGateway,
  verifyHost,
} from "../lib/provider-route";
import { plainSmppForAll } from "../lib/gateway-network";
import {
  cost as clientCharge,
  billed as billedSegments,
} from "../lib/record-charges";
import { deliveryReason } from "../lib/delivery-reason";
import { submitHttp } from "../lib/http-upstream";
import { sendMessagesOverSmpp } from "../lib/smpp-client";
import {
  refreshTaskCounters,
  prepaidRecord,
  reserveCredit,
  chargeJob,
  allocateCredit,
  releaseUnallocated,
  settleRecord,
  interruptJob,
} from "../lib/delivery-charging";
import { logger } from "../lib/logger";
import {
  A2pError,
  allowedIp,
  equalCredential,
  integrationEnabled,
  validateSubmit,
} from "../lib/a2p-policy";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
const router = Router();
const sandboxOnly = process.env.ORBIT_SANDBOX_ONLY === "true";
class InputError extends Error {}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new InputError(message);
}
class Forbidden extends Error {}
function requireAccess(allowed: boolean) {
  if (!allowed)
    throw new Forbidden("This action requires additional permissions.");
}
async function resolveOwner(actor: User, target: unknown) {
  if (target === undefined) return actor;
  requireAccess(actor.role === "admin");
  const id = Number(target);
  if (!Number.isSafeInteger(id) || id <= 0) return undefined;
  const [client] = await db
    .select()
    .from(usersTable)
    .where(and(eq(usersTable.id, id), eq(usersTable.role, "client")));
  return client;
}
async function workspace(tx: Tx, user: User) {
  const owner = user.id;
  await tx
    .insert(studio)
    .values({ owner, revision: 0, data: {} })
    .onConflictDoNothing();
  const [row] = await tx
    .select()
    .from(studio)
    .where(eq(studio.owner, owner))
    .for("update");
  const saved = await tx
    .select()
    .from(connections)
    .where(eq(connections.owner, owner));
  // Keep historical connections for receipt reconciliation only.
  const gateways = saved
    .map((g) => readGateway(g.data))
    .filter((g) => ["SMPP", "HTTPS", "HTTP"].includes(g.protocol))
    .sort((a, b) => a.priority - b.priority);
  const base: Gateway = {
    id: "test",
    name: "Sandbox",
    host: "",
    port: 443,
    protocol: "HTTPS",
    countries: "ALL",
    rate: 0,
    sender: "",
    priority: 100,
    enabled: true,
  };
  if (sandboxOnly) gateways.push(base);
  const products = await tx
    .select()
    .from(productsTable)
    .where(
      and(
        eq(productsTable.userId, owner),
        sql`lower(trim(${productsTable.name})) <> 'account wallet'`,
      ),
    );
  return {
    state: stateSchema.parse(row.data),
    revision: row.revision,
    products,
    gateways,
    saved,
  };
}
type Workspace = Awaited<ReturnType<typeof workspace>>;

// Dispatch takes a shared lock while recording the selected route. Wait for that
// write, then check for unsettled attempts in a fresh READ COMMITTED snapshot.
async function lockSettledGateway(tx: Tx, owner: number, id: string) {
  const [route] = await tx
    .select({ id: connections.id })
    .from(connections)
    .where(and(eq(connections.id, id), eq(connections.owner, owner)))
    .for("update");
  check(route, "This gateway is no longer available.");
  const [pending] = await tx
    .select({ id: details.record })
    .from(details)
    .innerJoin(messageRecordsTable, eq(messageRecordsTable.id, details.record))
    .where(
      and(
        eq(details.gateway, id),
        sql`(${messageRecordsTable.inFlight} or ${messageRecordsTable.sendResult} in ('submitted','unknown'))`,
      ),
    )
    .limit(1);
  check(!pending, "Resolve outstanding sends for this gateway first.");
}

async function deleteGateway(tx: Tx, owner: number, w: Workspace, id: unknown) {
  const route = w.gateways.find((g) => g.id === id && g.id !== "test");
  check(route, "This gateway is no longer available.");
  const lastActive =
    route.enabled &&
    !w.gateways.some((g) => g.enabled && g.id !== route.id && g.id !== "test");
  // Keep pinned drafts unavailable until the user explicitly picks a new route.
  // Never silently reroute a scheduled or paused campaign.
  const [queued] = await tx
    .select({ id: jobs.id })
    .from(jobs)
    .where(
      and(
        eq(jobs.owner, owner),
        inArray(jobs.status, ["Scheduled", "Paused", "Sending"]),
        sql`(${jobs.data}->'c'->>'gateway' = ${route.id}
        or (${jobs.data}->'c'->>'gateway' in ('priority','cheapest','account','')
          and (${lastActive} or (${route.enabled} and ${jobs.status} = 'Sending'))))`,
      ),
    )
    .limit(1);
  check(
    !queued,
    "Wait for sending to finish or cancel campaigns that use this gateway, including paused campaigns.",
  );
  const { state } = w;
  check(
    !state.flows.some(
      (f) =>
        f.enabled &&
        (f.gateway === route.id ||
          (lastActive &&
            ["priority", "cheapest", "account", ""].includes(f.gateway))),
    ),
    "Disable or reassign automations that use this gateway first.",
  );
  await lockSettledGateway(tx, owner, route.id);
  await tx
    .delete(connections)
    .where(and(eq(connections.id, route.id), eq(connections.owner, owner)));
  const label = route.clientLabel || `Gateway ${route.priority}`;
  state.deletedGatewayLabels[route.id] = label;
  state.senders = state.senders.filter((s) => s.gateway !== route.id);
  state.rates = state.rates.filter((r) => r.gateway !== route.id);
  return `Deleted gateway ${label} (${route.id})`;
}

async function ledger(tx: Tx, w: Workspace) {
  const rows = await tx
    .select({
      record: messageRecordsTable,
      prepaid: prepaidRecord,
      clientCharge,
      billedSegments,
      publicId: a2pRequests.id,
      task: tasksTable.name,
      body: tasksTable.messageContent,
      sender: tasksTable.senderId,
      detail: details,
    })
    .from(messageRecordsTable)
    .innerJoin(tasksTable, eq(tasksTable.id, messageRecordsTable.taskId))
    .leftJoin(details, eq(details.record, messageRecordsTable.id))
    .leftJoin(a2pRequests, eq(a2pRequests.task, messageRecordsTable.taskId))
    .where(
      inArray(
        tasksTable.productId,
        w.products.map((p) => p.id),
      ),
    )
    .orderBy(desc(messageRecordsTable.id));
  return rows.map(
    ({
      record,
      prepaid,
      publicId,
      task,
      body,
      sender,
      detail,
      clientCharge,
      billedSegments,
    }) => ({
      clientCharge,
      billedSegments,
      prepaid,
      publicId,
      ...record,
      failReason: deliveryReason(record),
      task,
      content: body,
      sender,
      gateway: "account",
      estimate: record.cost,
      ...detail,
    }),
  );
}
// Never return the supplier's message ID or wholesale price from customer history or snapshots.
function clientRecord(row: any) {
  return {
    ...row,
    messageId: row.publicId ?? row.attemptId ?? "record-" + row.id,
    estimate: row.clientCharge,
    cost: row.clientCharge,
  };
}
router.get("/studio", async (req, res) => {
  const actor: User = (req as any).user;
  if (req.query.client !== undefined && actor.role !== "admin") {
    res.sendStatus(403);
    return;
  }
  const user = await resolveOwner(actor, req.query.client);
  if (!user) {
    res.sendStatus(404);
    return;
  }
  const owner = user.id;
  const admin = actor.role === "admin";
  res.json(
    await db.transaction(async (tx) => {
      const w = await workspace(tx, user);
      const history = await tx
        .select({ task: tasksTable, job: jobs })
        .from(tasksTable)
        .leftJoin(jobs, eq(jobs.task, tasksTable.id))
        .where(
          inArray(
            tasksTable.productId,
            w.products.map((p) => p.id),
          ),
        )
        .orderBy(desc(tasksTable.id));
      const files = await tx
        .select({
          id: archives.id,
          name: archives.name,
          created: archives.created,
          kind: archives.kind,
          digest: archives.digest,
        })
        .from(archives)
        .where(eq(archives.owner, owner))
        .orderBy(desc(archives.id));
      const audit = await tx
        .select()
        .from(events)
        .where(eq(events.owner, owner))
        .orderBy(desc(events.id))
        .limit(100);
      const logins = await tx
        .select()
        .from(loginAuditTable)
        .where(eq(loginAuditTable.userId, owner))
        .orderBy(desc(loginAuditTable.id))
        .limit(50);
      return {
        ...w,
        saved: undefined,
        admin,
        sandboxOnly,
        plainSmppForAll: admin && plainSmppForAll(),
        smsRate: Number(user.smsRate),
        reportsAllowed: admin || permitted(user, "viewDeliveryReports"),
        clientName: user.username,
        state: admin
          ? { ...w.state, tickets: [] }
          : {
              ...w.state,
              tickets: [],
              rates: [],
              invoices: [],
              senders: [],
              backupTime: "",
            },
        assignedSenders: admin
          ? []
          : w.state.senders
              .filter((sender) => sender.status === "Approved")
              .map(({ notes, reference, ...sender }) => ({
                ...sender,
                notes: "",
                reference: "",
              })),
        products: w.products.map(({ id, name }) => ({ id, name })),
        gateways: admin
          ? w.gateways
          : w.gateways.map((g) => ({
              ...g,
              host: "",
              port: 443,
              name:
                g.id === "test"
                  ? "Sandbox"
                  : g.clientLabel || `Gateway ${g.priority}`,
              rate: g.id === "test" ? 0 : Number(user.smsRate),
            })),
        history:
          admin || permitted(user, "viewDeliveryReports")
            ? history
            : history.map(({ task, job }) => ({
                task: { ...task, deliveredCount: 0, failedCount: 0 },
                job,
              })),
        files: admin
          ? files
          : files.filter(
              (f) =>
                f.kind === "Snapshot" && permitted(user, "viewDeliveryReports"),
            ),
        audit: admin ? audit : [],
        logins,
        records:
          admin || permitted(user, "viewDeliveryReports")
            ? (await ledger(tx, w)).map((row) =>
                admin ? row : clientRecord(row),
              )
            : [],
        exportAllowed: admin || permitted(user, "exportReports"),
        uploadAllowed: permitted(user, "uploadContacts"),
      };
    }),
  );
});
async function enqueue(
  tx: Tx,
  user: User,
  w: Workspace,
  c: Campaign,
  due: Date,
  flow = "",
  key = c.id,
  integration = false,
  appId?: string,
  expectedRate?: number,
  expectedRecipients?: number,
) {
  check(
    user.status === "active" && permitted(user, "sendSms"),
    "Sending disabled",
  );
  check(
    w.products.some((p) => p.id === c.product),
    "Choose a workspace",
  );
  // A stale browser must never turn a proposed simulation into a paid submission.
  check(
    sandboxOnly || (c.gateway !== "test" && !c.previewGateway),
    "Test sends are disabled. Refresh and confirm a live message.",
  );
  if (!integration)
    c =
      user.role === "client" || sandboxOnly
        ? managedCampaign(c, w.gateways, sandboxOnly)
        : c;
  // Only the updated composer supplies a reviewed count. An older tab may
  // have excluded numbers from its price preview. Never add them silently.
  const directNumbers =
    expectedRecipients !== undefined && !integration && !flow;
  const result = plan(c, w.state, w.gateways, due, { directNumbers });
  check(!result.error, result.error);
  check(
    expectedRecipients === undefined ||
      expectedRecipients === result.messages.length,
    "Recipient count changed. Refresh and review the total before sending.",
  );
  check(
    result.messages.length === 1 || permitted(user, "sendBulkSms"),
    "Bulk sending disabled",
  );
  const simulated = c.gateway === "test";
  const units = result.messages.reduce((sum, m) => sum + m.info.segments, 0);
  const credit = simulated
    ? { rate: "0", amount: "0" }
    : await reserveCredit(tx, user.id, units);
  if (!credit) {
    if (integration)
      throw new A2pError(
        402,
        "Insufficient available credit or missing retail rate",
      );
    throw new InputError(
      "Insufficient available credit or missing retail rate",
    );
  }
  check(
    simulated ||
      expectedRate === undefined ||
      expectedRate === Number(credit.rate),
    "Your SMS rate changed. Refresh to review the new price before sending.",
  );
  const firstSender = result.messages[0]?.routes[0]?.sender;
  const taskSender =
    firstSender &&
    result.messages.every((m) => m.routes[0]?.sender === firstSender)
      ? firstSender
      : c.sender;
  const [task] = await tx
    .insert(tasksTable)
    .values({
      productId: c.product,
      name: c.name,
      messageContent: c.body,
      senderId: taskSender,
      totalRecipients: result.messages.length,
      scheduledAt: due,
    })
    .returning();
  const targets = result.messages.map((m) => ({
    number: m.recipient,
    known: m.known,
    direct: directNumbers && !m.known,
    segments: m.info.segments,
  }));
  await tx.insert(jobs).values({
    id: key,
    owner: user.id,
    task: task.id,
    due,
    status: "Scheduled",
    unitRate: credit.rate,
    unallocated: credit.amount,
    data: { c, targets, flow, integration, appId },
  });
  if (!simulated && due.getTime() <= Date.now()) {
    await chargeJob(tx, key);
    return { ...task, cost: credit.amount };
  }
  return task;
}
export async function legacyQueue(user: User, c: Campaign, due: Date) {
  return db.transaction(async (tx) =>
    enqueue(tx, user, await workspace(tx, user), c, due),
  );
}
// Accept only after the task and idempotency record commit in one transaction.
export async function queueA2p(
  owner: number,
  appId: string,
  credentialHash: string,
  protocol: "HTTP" | "SMPP",
  ip: string,
  recipient: unknown,
  body: unknown,
  requestKey: string | null,
  receiptMode = 0,
  requestedSender: unknown = "",
) {
  if (!integrationEnabled()) throw new A2pError(503, "Integration disabled");
  const input = validateSubmit(recipient, body);
  if (typeof requestedSender !== "string" || requestedSender.length > 16)
    throw new A2pError(422, "Invalid sender ID");
  const sender = requestedSender.trim();
  const fingerprint = digest(JSON.stringify({ ...input, sender }));
  return db.transaction(async (tx) => {
    const [account] = await tx
      .select()
      .from(a2pAccounts)
      .where(and(eq(a2pAccounts.owner, owner), eq(a2pAccounts.systemId, appId)))
      .for("update");
    if (
      !account?.enabled ||
      account.productType !== "SMS" ||
      ![protocol, "BOTH"].includes(account.accountType) ||
      !equalCredential(
        protocol === "HTTP" ? account.httpHash : account.smppHash,
        credentialHash,
      ) ||
      !allowedIp(account.allowedIps, ip, protocol === "SMPP")
    )
      throw new A2pError(403, "Integration not authorized");
    const [user] = await tx
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, owner));
    if (
      !user ||
      user.status !== "active" ||
      user.role !== "client" ||
      !permitted(user, "sendSms") ||
      !permitted(user, "accessApiCredentials")
    )
      throw new A2pError(403, "Sending disabled");
    if (requestKey) {
      const [prior] = await tx
        .select()
        .from(a2pRequests)
        .where(
          and(
            eq(a2pRequests.owner, owner),
            eq(a2pRequests.requestKey, requestKey),
            eq(a2pRequests.appId, appId),
          ),
        );
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new A2pError(
            409,
            "Idempotency key reused with different message",
          );
        return { messageId: prior.id, duplicate: true };
      }
    }
    const [recent] = await tx
      .select({ count: sql<number>`count(*)` })
      .from(a2pRequests)
      .where(
        and(
          eq(a2pRequests.owner, owner),
          gte(a2pRequests.createdAt, new Date(Date.now() - 1000)),
          eq(a2pRequests.appId, appId),
        ),
      );
    if (Number(recent.count) >= account.tps)
      throw new A2pError(429, "Submission rate exceeded");
    const w = await workspace(tx, user);
    const [pending] = await tx
      .select({ count: sql<number>`count(*)` })
      .from(jobs)
      .where(
        and(
          eq(jobs.owner, owner),
          inArray(jobs.status, ["Scheduled", "Sending"]),
        ),
      );
    if (Number(pending.count) >= 100)
      throw new A2pError(429, "Queue limit reached");
    // New routes have no fixed sender. plan() still requires an approved,
    // unexpired ID for this gateway and destination at admission and dispatch.
    if (sender)
      w.gateways = w.gateways.filter(
        (g) => g.id === "test" || !g.sender || g.sender === sender,
      );
    if (!sandboxOnly && !w.gateways.some((g) => g.enabled && g.id !== "test"))
      throw new A2pError(422, "No live route configured");
    const id = randomUUID();
    const c: Campaign = {
      id,
      name: "A2P " + protocol,
      product: account.product,
      body: input.body,
      lists: [],
      numbers: input.number,
      gateway: sandboxOnly ? "test" : "priority",
      sender,
      consent: true,
    };
    // Integration credentials attest recipient authorization. Existing pending/blocked contacts still fail plan().
    const planned = plan(c, w.state, w.gateways);
    if (planned.error) throw new A2pError(422, planned.error);
    if (!w.products.some((p) => p.id === account.product))
      throw new A2pError(422, "Workspace unavailable");
    const task = await enqueue(tx, user, w, c, new Date(), "", id, true, appId);
    await tx.insert(a2pRequests).values({
      id,
      owner,
      task: task.id,
      appId,
      requestKey,
      fingerprint,
      protocol,
      receiptMode,
    });
    return { messageId: id, duplicate: false };
  });
}
async function archive(
  tx: Tx,
  owner: number,
  kind: string,
  name: string,
  data: unknown,
) {
  const payload = seal({ owner, kind, data });
  const [row] = await tx
    .insert(archives)
    .values({ owner, kind, name, payload, digest: digest(payload) })
    .returning();
  check(
    digest(row.payload) === row.digest && open(row.payload).owner === owner,
    "Verification failed",
  );
}
async function automate(
  tx: Tx,
  user: User,
  w: Workspace,
  flow: State["flows"][number],
  numbers: string[],
  key: string,
) {
  if (!numbers.length) return;
  try {
    await enqueue(
      tx,
      user,
      w,
      { ...flow, lists: [], numbers: numbers.join(","), consent: false },
      new Date(),
      flow.id,
      key,
    );
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    await tx
      .insert(events)
      .values({ owner: user.id, action: flow.name + " · " + e.message });
  }
}
// Credential reads never enter the workspace payload or advance its revision.
router.post("/studio/gateway-credential", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const actor: User = (req as any).user;
  if (actor.role !== "admin") {
    res.status(403).json({ error: "Administrator access required." });
    return;
  }
  const { client, id, field, revision } = req.body ?? {};
  if (
    !["string", "number"].includes(typeof client) ||
    typeof id !== "string" ||
    id === "test" ||
    !Number.isSafeInteger(revision) ||
    (field !== "key" && field !== "password")
  ) {
    res.status(400).json({ error: "Invalid gateway credential request." });
    return;
  }
  const owner = await resolveOwner(actor, client);
  const [route] = owner
    ? await db
        .select({
          secret: connections.secret,
          data: connections.data,
          revision: studio.revision,
        })
        .from(connections)
        .innerJoin(studio, eq(studio.owner, connections.owner))
        .where(and(eq(connections.owner, owner.id), eq(connections.id, id)))
    : [];
  if (
    !owner ||
    !route ||
    !["SMPP", "HTTPS", "HTTP"].includes(readGateway(route.data).protocol)
  ) {
    res.status(404).json({ error: "This gateway is no longer available." });
    return;
  }
  if (route.revision !== revision) {
    res.status(409).json({ error: "Workspace changed. Refresh and retry." });
    return;
  }
  let value: unknown;
  try {
    value = open(route.secret)[field];
  } catch {
    // Never include vault errors or the encrypted payload in a response.
  }
  if (typeof value !== "string" || !value) {
    res.status(409).json({ error: "Saved credential unavailable." });
    return;
  }
  await db.insert(events).values({
    owner: owner.id,
    action: `Admin ${actor.username} · Viewed gateway ${id} · ${field}`,
  });
  res.json({ value });
});

router.post("/studio", async (req, res) => {
  const actor: User = (req as any).user;
  const admin = actor.role === "admin";
  const { action, revision, data, id, name, client } = req.body;
  try {
    const user = await resolveOwner(actor, client);
    if (!user) {
      res.sendStatus(404);
      return;
    }
    const owner = user.id;
    requireAccess(
      admin ||
        ![
          "Gateway",
          "RenameGateway",
          "DeleteGateway",
          "AssignSID",
          "Backup",
          "Restore",
          "Inspect",
        ].includes(action),
    );
    requireAccess(
      client === undefined ||
        [
          "Save",
          "Gateway",
          "RenameGateway",
          "DeleteGateway",
          "AssignSID",
          "Pause",
          "Resume",
          "Reschedule",
          "Cancel",
          "Backup",
          "Restore",
          "Inspect",
          "Download",
          "Snapshot",
        ].includes(action),
    );
    const result = await db.transaction(async (tx) => {
      const w = await workspace(tx, user);
      check(w.revision === revision, "Workspace changed. Refresh and retry.");
      let state = w.state;
      let description = action;
      switch (action) {
        case "Save": {
          state = stateSchema.parse(data);
          state.deletedGatewayLabels = w.state.deletedGatewayLabels;
          // Keep historical tickets intact when saving other workspace settings.
          state.tickets = w.state.tickets;
          if (!admin) {
            requireAccess(
              !state.rates.length &&
                !state.invoices.length &&
                !state.backupTime,
            );
            requireAccess(!state.senders.length);
            const stillBlocked = new Set(
              state.contacts
                .filter((c) => c.consent === "Blocked")
                .map((c) => c.phone),
            );
            requireAccess(
              w.state.contacts.every(
                (c) => c.consent !== "Blocked" || stillBlocked.has(c.phone),
              ),
            );
            requireAccess(
              permitted(user, "manageAutomation") ||
                JSON.stringify(state.flows) === JSON.stringify(w.state.flows),
            );
            state = {
              ...state,
              senders: w.state.senders,
              rates: w.state.rates,
              invoices: w.state.invoices,
              backupTime: w.state.backupTime,
            };
          }
          const old = new Map(w.state.contacts.map((c) => [c.phone, c]));
          const newContacts = state.contacts.filter(
            (c) => !old.has(c.phone),
          ).length;
          requireAccess(
            admin ||
              permitted(user, "uploadContacts") ||
              (newContacts <= 1 && !req.body.importContacts),
          );
          const added = state.contacts.filter(
            (c) =>
              c.consent === "Subscribed" &&
              old.get(c.phone)?.consent !== "Subscribed",
          );
          for (const flow of state.flows.filter(
            (f) =>
              permitted(user, "manageAutomation") &&
              f.enabled &&
              f.trigger === "Opt-in",
          )) {
            await automate(
              tx,
              user,
              { ...w, state },
              flow,
              added
                .filter(
                  (c) =>
                    !flow.lists.length ||
                    c.lists.some((l) => flow.lists.includes(l)),
                )
                .map((c) => c.phone),
              randomUUID(),
            );
          }
          description =
            "Updated " +
            Object.keys(state)
              .filter(
                (k) =>
                  JSON.stringify(state[k as keyof State]) !==
                  JSON.stringify(w.state[k as keyof State]),
              )
              .join(", ");
          break;
        }
        case "RenameGateway": {
          const gateway = w.gateways.find(
            (g) => g.id !== "test" && g.id === id,
          );
          check(gateway, "This gateway is no longer available.");
          check(typeof name === "string", "Enter a gateway name.");
          const label = checkGatewayLabel(w.gateways, gateway, name);
          // Change only the client-facing label, even for legacy connection settings.
          const [updated] = await tx
            .update(connections)
            .set({
              data: sql`jsonb_set(${connections.data}, '{clientLabel}', to_jsonb(${label}::text))`,
            })
            .where(
              and(eq(connections.id, gateway.id), eq(connections.owner, owner)),
            )
            .returning({ id: connections.id });
          check(updated, "This gateway is no longer available.");
          description = "Renamed gateway " + gateway.id;
          break;
        }
        case "AssignSID": {
          const { gateway, senders } = assignGatewaySender(
            w.gateways,
            state,
            data,
          );
          state.senders = senders;
          const [updated] = await tx
            .update(connections)
            .set({ data: gateway })
            .where(
              and(eq(connections.id, gateway.id), eq(connections.owner, owner)),
            )
            .returning({ id: connections.id });
          check(updated, "This gateway is no longer available.");
          description =
            "Gateway " +
            gateway.id +
            " · SID " +
            (gateway.sender || "aggregator default");
          break;
        }
        case "DeleteGateway": {
          description = await deleteGateway(tx, owner, w, id);
          break;
        }
        case "Gateway": {
          const g = providerRoute(data, w.gateways, sandboxOnly);
          check(
            !state.deletedGatewayLabels[g.id],
            "This gateway is no longer available.",
          );
          const existing = w.saved.find((x) => x.id === g.id);
          const credentials = req.body.credentials;
          if (credentials)
            check(
              typeof credentials.key === "string" &&
                credentials.key.trim().length > 0 &&
                typeof credentials.password === "string" &&
                credentials.password.length > 0 &&
                (credentials.app === undefined ||
                  typeof credentials.app === "string"),
              "Enter both the login and password for the gateway.",
            );
          let secret = existing?.secret;
          if (credentials) {
            const prior = existing && readGateway(existing.data);
            const same =
              prior &&
              prior.host === g.host &&
              prior.protocol === g.protocol &&
              prior.port === g.port &&
              Boolean(prior.smppTls) === Boolean(g.smppTls);
            // Keep existing callback authentication when rotating a login on
            // the same route. Never copy credentials to a new endpoint.
            const receipt =
              same && existing ? open(existing.secret).receipt : undefined;
            secret = seal({
              key: credentials.key.trim(),
              password: credentials.password,
              app: credentials.app?.trim() ?? "",
              receipt,
            });
          }
          check(secret, "Enter the gateway credentials.");
          if (existing) {
            const previous = readGateway(existing.data);
            if (
              credentials ||
              previous.protocol !== g.protocol ||
              previous.host !== g.host ||
              previous.port !== g.port ||
              Boolean(previous.smppTls) !== Boolean(g.smppTls)
            ) {
              await lockSettledGateway(tx, owner, g.id);
            }
            check(
              credentials ||
                (previous.host === g.host &&
                  previous.port === g.port &&
                  previous.protocol === g.protocol &&
                  Boolean(previous.smppTls) === Boolean(g.smppTls)),
              "Enter credentials again for a different endpoint",
            );
            await tx
              .update(connections)
              .set({ data: g, secret })
              .where(eq(connections.id, g.id));
          } else
            await tx
              .insert(connections)
              .values({ id: g.id, owner, data: g, secret });
          break;
        }
        case "Queue": {
          requireAccess(permitted(user, "sendSms"));
          const c = campaign.parse(data);
          const due = req.body.due ? new Date(req.body.due) : new Date();
          check(
            !req.body.due || due.getTime() > Date.now(),
            "Choose a future time",
          );
          await enqueue(
            tx,
            user,
            w,
            c,
            due,
            "",
            c.id,
            false,
            undefined,
            req.body.expectedRate,
            req.body.expectedRecipients,
          );
          state.drafts = state.drafts.filter((d) => d.id !== c.id);
          break;
        }
        case "Cancel":
        case "Reschedule": {
          const cancel = action === "Cancel";
          requireAccess(cancel || admin || permitted(user, "sendSms"));
          const due = cancel ? undefined : new Date(req.body.due);
          check(cancel || due!.getTime() > Date.now(), "Choose a future time");
          const [changed] = await tx
            .update(jobs)
            .set(cancel ? { status: "Cancelled" } : { due })
            .where(
              and(
                eq(jobs.id, id),
                eq(jobs.owner, owner),
                inArray(jobs.status, ["Scheduled", "Paused"]),
              ),
            )
            .returning();
          check(changed, "Queue status changed");
          if (cancel) await releaseUnallocated(tx, changed.id);
          await tx
            .update(tasksTable)
            .set(cancel ? { status: "cancelled" } : { scheduledAt: due })
            .where(eq(tasksTable.id, changed.task));
          break;
        }
        case "Pause":
        case "Resume": {
          requireAccess(
            admin || permitted(user, "sendSms") || action === "Pause",
          );
          const pause = action === "Pause";
          const [changed] = await tx
            .update(jobs)
            .set({ status: pause ? "Paused" : "Scheduled" })
            .where(
              and(
                eq(jobs.id, id),
                eq(jobs.owner, owner),
                eq(jobs.status, pause ? "Scheduled" : "Paused"),
              ),
            )
            .returning();
          check(changed, "Queue status changed");
          break;
        }
        case "Backup":
          await archive(tx, owner, action, name || "Manual", {
            state,
            saved: w.saved,
          });
          break;
        case "Snapshot": {
          requireAccess(admin || permitted(user, "viewDeliveryReports"));
          const ids = new Set(req.body.ids);
          await archive(
            tx,
            owner,
            action,
            name || "Report",
            (await ledger(tx, w)).filter((r) => ids.has(r.id)),
          );
          break;
        }
        case "Download":
        case "Restore":
        case "Inspect": {
          const file =
            req.body.file ??
            (
              await tx
                .select()
                .from(archives)
                .where(and(eq(archives.owner, owner), eq(archives.id, id)))
            )[0];
          check(
            file && digest(file.payload) === file.digest,
            "Invalid checksum",
          );
          const bundle = open(file.payload);
          check(
            bundle.owner === owner && bundle.kind === file.kind,
            "Invalid archive",
          );
          if (file.kind === "Snapshot") {
            requireAccess(admin || permitted(user, "viewDeliveryReports"));
            return admin ? bundle.data : bundle.data.map(clientRecord);
          }
          requireAccess(admin);
          if (action === "Download") return file;
          if (action === "Inspect") return bundle.data.state;
          const pending = await tx
            .select()
            .from(jobs)
            .where(
              and(
                eq(jobs.owner, owner),
                inArray(jobs.status, ["Sending", "Scheduled"]),
              ),
            );
          check(
            !pending.length,
            "Pause queued campaigns and wait for active sends first",
          );
          const [outstanding] = await tx
            .select({ id: messageRecordsTable.id })
            .from(messageRecordsTable)
            .innerJoin(
              productsTable,
              eq(productsTable.id, messageRecordsTable.productId),
            )
            .where(
              and(
                eq(productsTable.userId, owner),
                inArray(messageRecordsTable.sendResult, [
                  "unknown",
                  "submitted",
                ]),
              ),
            )
            .limit(1);
          check(
            !outstanding,
            "Resolve pending deliveries before restoring provider routes",
          );
          await archive(tx, owner, "Backup", "Before restore", {
            state,
            saved: w.saved,
          });
          state = stateSchema.parse(bundle.data.state);
          state.flows.forEach((f) => (f.enabled = false));
          const protectedNumbers = w.state.contacts.filter(
            (r) => r.consent !== "Subscribed",
          );
          const retained = new Set(protectedNumbers.map((c) => c.phone));
          state.contacts = [
            ...state.contacts.filter((r) => !retained.has(r.phone)),
            ...protectedNumbers,
          ];
          state.lists = Array.from(
            new Set([
              ...state.lists,
              ...protectedNumbers.flatMap((c) => c.lists),
            ]),
          );
          await tx.delete(connections).where(eq(connections.owner, owner));
          for (const g of bundle.data.saved)
            await tx.insert(connections).values(g);
          break;
        }
        default:
          throw new InputError("Unknown action");
      }
      await tx
        .update(studio)
        .set({ revision: revision + 1, data: state })
        .where(eq(studio.owner, owner));
      await tx.insert(events).values({
        owner,
        action:
          client === undefined
            ? description
            : `Admin ${actor.username} · ${description}`,
      });
      return { ok: true };
    });
    res.json(result);
  } catch (e: any) {
    res.status(e instanceof Forbidden ? 403 : 400).json({
      error:
        e instanceof InputError ||
        e instanceof GatewayError ||
        e instanceof Forbidden
          ? e.message
          : e.issues?.[0]
            ? e.issues[0].path.join(".") + " · " + e.issues[0].message
            : "Could not save. Check for duplicates or invalid values.",
    });
  }
});

type Message = ReturnType<typeof plan>["messages"][number];
async function submit(
  m: Message,
  w: Workspace,
  attemptId: string,
  noteRoute: (route: Message["routes"][number]) => Promise<void>,
) {
  let lastFailure = "No gateway is available for this SMS.";
  for (const route of m.routes) {
    const { g, sender } = route;
    if (sandboxOnly && g.id !== "test") continue;
    if (g.id === "test")
      return {
        route,
        messageId: "test-" + randomUUID(),
        status: "simulated" as const,
      };
    const endpoints = verifyHost(g);
    const credentials = open(w.saved.find((x) => x.id === g.id)!.secret);
    const input = {
      recipient: m.recipient.replace(/^\+/, ""),
      content: m.content,
      senderId: sender,
    };
    await noteRoute(route);
    if (g.protocol === "HTTPS" || g.protocol === "HTTP") {
      const response = await submitHttp(
        endpoints,
        {
          "Content-Type": "application/json",
          "X-API-Key": credentials.key,
          "Idempotency-Key": attemptId,
          Authorization: "Bearer " + credentials.password,
        },
        JSON.stringify({ ...input, appId: credentials.app }),
        (reason) => {
          lastFailure = reason;
        },
      );
      if (!response) continue;
      if ([401, 403, 429].includes(response.status)) {
        await response.body?.cancel().catch(() => {});
        lastFailure =
          response.status === 429
            ? "The gateway rate limit was reached (HTTP 429)."
            : `The gateway denied access (HTTP ${response.status}).`;
        continue;
      }
      // A definitive input rejection cannot have an accepted message ID.
      // Keep timeouts, conflicts and ambiguous responses for reconciliation.
      if ([400, 404, 405, 413, 415, 422].includes(response.status)) {
        await response.body?.cancel().catch(() => {});
        throw new InputError(
          `The gateway rejected the message (HTTP ${response.status}).`,
        );
      }
      const data = (await response.json()) as { messageId?: string };
      if (
        !response.ok ||
        typeof data.messageId !== "string" ||
        !data.messageId.trim() ||
        data.messageId.length > 255
      )
        throw Error("Unknown provider outcome");
      return {
        route,
        messageId: data.messageId.trim(),
        status: "submitted" as const,
      };
    }
    const [result] = await sendMessagesOverSmpp(
      {
        host: g.host,
        port: g.port,
        systemId: credentials.key,
        id: g.id,
        smppTls: g.smppTls,
        password: credentials.password,
        appId: credentials.app,
      },
      [input],
    );
    if (
      result?.status === "submitted" &&
      result.messageId &&
      result.messageId.length <= 255
    )
      return { route, ...result, status: "accepted" as const };
    if (result?.status !== "failed")
      throw Error("Confirm outcome with provider");
    lastFailure = result.error ?? "The gateway did not accept the SMS.";
  }
  throw new InputError(lastFailure);
}

async function dispatch(job: typeof jobs.$inferSelect) {
  const { c, targets, flow, integration, appId } = job.data as {
    c: Campaign;
    targets: {
      number: string;
      known: boolean;
      direct?: boolean;
      segments: number;
    }[];
    flow: string;
    integration?: boolean;
    appId?: string;
  };
  // Switching environments must not simulate or retain payment for queued live traffic.
  if (sandboxOnly && c.gateway !== "test") return "Failed";
  let failed = 0;
  for (const target of targets) {
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, job.owner));
    const w = await db.transaction((tx) => workspace(tx, user));
    const [integrationAccount] = integration
      ? await db
          .select()
          .from(a2pAccounts)
          .where(
            and(
              eq(a2pAccounts.owner, job.owner),
              eq(a2pAccounts.product, c.product),
              eq(a2pAccounts.systemId, appId ?? ""),
            ),
          )
      : [];
    // A queued Sandbox campaign stays simulated even if an operator later assigns a live gateway.
    const simulate = sandboxOnly || c.gateway === "test";
    const current = integration
      ? { ...c, gateway: simulate ? "test" : "priority", consent: true }
      : user.role === "client"
        ? {
            ...c,
            // Preserve the queued gateway. It must still be enabled for this
            // client when a scheduled job runs, or planning will reject it.
            gateway: simulate ? "test" : c.gateway,
            sender: "",
            consent: simulate,
          }
        : sandboxOnly
          ? managedCampaign(c, w.gateways, true)
          : c;
    const result = plan(
      {
        ...current,
        lists: [],
        numbers: target.number,
        consent: current.consent && !target.known,
      },
      w.state,
      integration && c.sender
        ? w.gateways.filter(
            (g) => g.id === "test" || !g.sender || g.sender === c.sender,
          )
        : w.gateways,
      new Date(),
      // Recheck the latest directory, including opt-outs after scheduling.
      { directNumbers: target.direct === true && !target.known },
    );
    const m = result.messages[0];
    const attemptId = randomUUID();
    // Persist an uncertain outcome before any external I/O. No restart replays it.
    const record = await db.transaction(async (tx) => {
      const cost = await allocateCredit(tx, job.id, target.segments);
      const [rec] = await tx
        .insert(messageRecordsTable)
        .values({
          taskId: job.task,
          productId: c.product,
          recipient: target.number,
          attemptId,
          messageId: attemptId,
          sendResult: "unknown",
          held: "0",
          cost,
          segments: target.segments,
          inFlight: true,
        })
        .returning();
      await tx.insert(details).values({
        record: rec.id,
        content: m?.content ?? c.body,
        gateway: "",
        sender: c.sender,
        estimate: "0",
      });
      return rec;
    });
    let resultStatus:
      | "unknown"
      | "accepted"
      | "submitted"
      | "failed"
      | "simulated" = "unknown";
    let attempted = false;
    let messageId: string = attemptId,
      reason: string | null = null;
    try {
      check(
        user.status === "active" &&
          (!integration ||
            (integrationEnabled() &&
              integrationAccount?.enabled &&
              permitted(user, "accessApiCredentials"))) &&
          permitted(user, "sendSms") &&
          (targets.length === 1 || permitted(user, "sendBulkSms")) &&
          w.products.some((p) => p.id === c.product),
        "Account or workspace unavailable",
      );
      check(
        !flow ||
          (permitted(user, "manageAutomation") &&
            w.state.flows.some((f) => f.id === flow && f.enabled)),
        "Automation paused",
      );
      check(!result.error, result.error);
      check(
        m && m.info.segments === target.segments,
        "Message segment count changed after scheduling",
      );
      check(
        simulate || Number(record.cost) > 0,
        "Live traffic requires a paid job",
      );
      if (simulate) {
        resultStatus = "simulated";
        await db
          .update(details)
          .set({ gateway: "test", sender: m.routes[0].sender })
          .where(eq(details.record, record.id));
      } else {
        const sent = await submit(m, w, attemptId, async (route) => {
          await db.transaction(async (tx) => {
            const [active] = await tx
              .select()
              .from(connections)
              .where(
                and(
                  eq(connections.id, route.g.id),
                  eq(connections.owner, job.owner),
                ),
              )
              .for("share");
            const old = w.saved.find((s) => s.id === route.g.id);
            check(
              active &&
                old &&
                active.secret === old.secret &&
                JSON.stringify(active.data) === JSON.stringify(old.data),
              "Route changed before submission",
            );
            await tx
              .update(details)
              .set({
                gateway: route.g.id,
                sender: route.sender,
                estimate: (route.price * target.segments).toFixed(6),
              })
              .where(eq(details.record, record.id));
            await tx
              .update(messageRecordsTable)
              .set({ sendingAt: new Date() })
              .where(eq(messageRecordsTable.id, record.id));
          });
          attempted = true;
        });
        resultStatus = sent.status;
        messageId = sent.messageId;
      }
    } catch (e) {
      failed++;
      if (!attempted || e instanceof InputError || e instanceof GatewayError) {
        resultStatus = "failed";
        reason =
          e instanceof InputError || e instanceof GatewayError
            ? e.message
            : "Unable to prepare provider submission";
      } else {
        resultStatus = "unknown";
        reason = "Confirm outcome with provider before retrying";
      }
    }
    if (resultStatus === "failed") {
      await db.transaction(async (tx) => {
        const settled = await settleRecord(tx, record.id, {
          outcome: "failed",
          reason,
          rejectedBeforeAcceptance: true,
        });
        if (settled !== "settled")
          throw Error("Unable to refund failed message");
      });
    } else {
      await db
        .update(messageRecordsTable)
        .set({
          messageId,
          sendResult: resultStatus,
          inFlight: false,
          failReason: reason,
          finishedAt:
            resultStatus === "simulated" || resultStatus === "accepted"
              ? new Date()
              : null,
        })
        .where(eq(messageRecordsTable.id, record.id));
    }
  }
  await refreshTaskCounters([job.task]);
  return failed === targets.length ? "Failed" : "Completed";
}

async function scheduledEvents() {
  const rows = await db
    .select({ user: usersTable })
    .from(studio)
    .innerJoin(usersTable, eq(usersTable.id, studio.owner))
    .where(eq(usersTable.status, "active"));
  for (const { user } of rows)
    await db.transaction(async (tx) => {
      const w = await workspace(tx, user);
      const { state } = w;
      const now = new Date().toLocaleString("sv-SE", {
        timeZone: state.timezone,
      });
      const day = now.slice(0, 10),
        time = now.slice(11, 16);
      const owner = user.id;
      const once = async (action: string, run: () => Promise<void>) => {
        const [done] = await tx
          .select()
          .from(events)
          .where(and(eq(events.owner, owner), eq(events.action, action)));
        if (done) return;
        await run();
        await tx.insert(events).values({ owner, action });
      };
      if (state.backupTime && time >= state.backupTime)
        await once("Backup " + day, () =>
          archive(tx, owner, "Backup", day, { state, saved: w.saved }),
        );
      for (const flow of state.flows.filter(
        (f) =>
          permitted(user, "manageAutomation") &&
          f.enabled &&
          f.trigger === "Daily" &&
          time >= f.time,
      )) {
        await once(flow.id + " " + day, () =>
          automate(
            tx,
            user,
            w,
            flow,
            state.contacts
              .filter(
                (c) =>
                  c.consent === "Subscribed" &&
                  c.lists.some((l) => flow.lists.includes(l)),
              )
              .map((c) => c.phone),
            randomUUID(),
          ),
        );
      }
    });
}
// The startup singleton lock must be held before running this recovery.
export async function recoverInterruptedJobs() {
  const stranded = await db
    .select({ id: jobs.id })
    .from(jobs)
    .where(eq(jobs.status, "Sending"));
  for (const row of stranded)
    await db.transaction((tx) => interruptJob(tx, row.id));
  if (stranded.length)
    logger.warn(
      { jobs: stranded.length },
      "Interrupted sends require provider reconciliation",
    );
}
let working = false;
let nextMaintenance = 0;
export async function processQueue() {
  if (working) return;
  working = true;
  try {
    if (Date.now() >= nextMaintenance) {
      nextMaintenance = Date.now() + 60000;
      await scheduledEvents().catch(() =>
        logger.error("Scheduled automation maintenance failed"),
      );
    }
    const [next] = await db
      .select()
      .from(jobs)
      .where(and(eq(jobs.status, "Scheduled"), lte(jobs.due, new Date())))
      .orderBy(jobs.due)
      .limit(1);
    if (!next) return;
    const job = await db.transaction(async (tx) => {
      await tx
        .select({ owner: studio.owner })
        .from(studio)
        .where(eq(studio.owner, next.owner))
        .for("update");
      const [claimed] = await tx
        .update(jobs)
        .set({ status: "Sending" })
        .where(
          and(
            eq(jobs.id, next.id),
            eq(jobs.status, "Scheduled"),
            lte(jobs.due, new Date()),
          ),
        )
        .returning();
      if (claimed && !sandboxOnly && Number(claimed.unallocated) > 0)
        await chargeJob(tx, claimed.id);
      if (claimed)
        await tx
          .update(tasksTable)
          .set({ status: "sending" })
          .where(eq(tasksTable.id, claimed.task));
      return claimed;
    });
    if (!job) return;
    try {
      const status = await dispatch(job);
      await db.transaction(async (tx) => {
        await releaseUnallocated(tx, job.id);
        await tx
          .update(jobs)
          .set({ status, error: null })
          .where(eq(jobs.id, job.id));
        await tx
          .update(tasksTable)
          .set({ status: status === "Completed" ? "completed" : "failed" })
          .where(eq(tasksTable.id, job.task));
      });
    } catch {
      await db.transaction((tx) => interruptJob(tx, job.id));
      logger.error(
        { task: job.task },
        "Dispatch interrupted. Reconcile uncertain outcomes.",
      );
    }
  } catch {
    logger.error(
      "Campaign worker failed. Check database and vault configuration.",
    );
  } finally {
    working = false;
  }
}

export const receipts = Router();
receipts.post("/receipts/:id", async (req, res) => {
  const [g] = await db
    .select()
    .from(connections)
    .where(eq(connections.id, req.params.id));
  const secret = g && open(g.secret).receipt;
  if (
    !secret ||
    !timingSafeEqual(
      Buffer.from(digest(req.headers.authorization ?? "")),
      Buffer.from(digest("Bearer " + secret)),
    )
  ) {
    res.sendStatus(403);
    return;
  }
  const { messageId, status, recipient, body } = req.body ?? {};
  if (typeof body === "string" && typeof recipient === "string") {
    const number = phone(recipient)?.number;
    const providerId =
      typeof messageId === "string" && messageId.trim()
        ? messageId.trim()
        : null;
    if (
      !number ||
      !body.trim() ||
      body.length > 5000 ||
      (providerId && providerId.length > 255)
    ) {
      res.sendStatus(422);
      return;
    }
    const optOut = [
      "STOP",
      "STOPALL",
      "UNSUBSCRIBE",
      "CANCEL",
      "END",
      "QUIT",
    ].includes(body.trim().toUpperCase());
    if (!optOut) {
      res.sendStatus(204);
      return;
    }
    await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(inboundMessages)
        .values({
          owner: g.owner,
          gateway: g.id,
          phone: number,
          body,
          providerId,
          optOut,
        })
        .onConflictDoNothing()
        .returning({ id: inboundMessages.id });
      if (!inserted) return;
      const [user] = await tx
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, g.owner));
      const w = await workspace(tx, user);
      const existing = w.state.contacts.find((c) => c.phone === number);
      const blocked = {
        firstName: "",
        lastName: "",
        company: "",
        city: "",
        custom1: "",
        tags: "",
        lists: [],
        ...existing,
        phone: number,
        consent: "Blocked",
      };
      const next = {
        ...w.state,
        contacts: [
          blocked,
          ...w.state.contacts.filter((c) => c.phone !== number),
        ],
      };
      await tx
        .update(studio)
        .set({ data: next, revision: w.revision + 1 })
        .where(eq(studio.owner, user.id));
      await tx
        .insert(events)
        .values({ owner: user.id, action: "Processed inbound opt-out" });
    });
    res.sendStatus(204);
    return;
  }
  if (
    typeof messageId !== "string" ||
    !messageId.trim() ||
    messageId.length > 255 ||
    !["delivered", "failed"].includes(status)
  ) {
    res.sendStatus(400);
    return;
  }
  const matches = await db
    .select({ id: messageRecordsTable.id })
    .from(details)
    .innerJoin(messageRecordsTable, eq(details.record, messageRecordsTable.id))
    .innerJoin(
      productsTable,
      eq(productsTable.id, messageRecordsTable.productId),
    )
    .where(
      and(
        eq(details.gateway, g.id),
        eq(productsTable.userId, g.owner),
        eq(messageRecordsTable.messageId, messageId),
      ),
    )
    .limit(2);
  if (!matches.length) {
    res.set("Retry-After", "5").sendStatus(503);
    return;
  }
  if (matches.length !== 1) {
    res.sendStatus(409);
    return;
  }
  const outcome = await db.transaction((tx) =>
    settleRecord(tx, matches[0].id, { outcome: status }),
  );
  if (!["duplicate", "settled"].includes(outcome)) {
    res.sendStatus(409);
    return;
  }
  res.sendStatus(204);
});
router.get("/sender-review", async (req, res) => {
  if ((req as any).user.role !== "admin") {
    res.sendStatus(403);
    return;
  }
  const rows = await db
    .select({
      id: usersTable.id,
      username: usersTable.username,
      data: studio.data,
    })
    .from(studio)
    .innerJoin(usersTable, eq(usersTable.id, studio.owner))
    .where(eq(usersTable.role, "client"));
  res.json(
    rows.flatMap(({ id, username, data }) =>
      stateSchema
        .parse(data)
        .senders.filter((s) => s.status === "Pending")
        .map(({ name, countries }) => ({ id, username, name, countries })),
    ),
  );
});
export default router;
