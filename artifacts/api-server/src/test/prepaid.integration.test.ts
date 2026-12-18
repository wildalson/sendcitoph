import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { callRoute } from "./route-request";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

type Database = typeof import("@workspace/db");
type Charging = typeof import("../lib/delivery-charging");
type Resolution = Parameters<Charging["settleRecord"]>[2];
type Fixture = { owner: number; product: number; task: number; job: string };
const rate = "0.123457";

describe.skipIf(process.env.SENDCITO_TEST_DB !== "1")(
  "PostgreSQL prepaid delivery",
  () => {
    let tables: Database;
    let db: Database["db"];
    let charging: Charging;
    const fixtures: Fixture[] = [];

    beforeAll(async () => {
      const target = new URL(process.env.DATABASE_URL ?? "");
      if (
        !["postgres:", "postgresql:"].includes(target.protocol) ||
        target.pathname !== "/sendcitoph_test"
      )
        throw Error(
          "Prepaid integration tests require a DATABASE_URL for sendcitoph_test.",
        );
      tables = await import("@workspace/db");
      const check = await tables.pool.query(
        "select current_database() as database",
      );
      if (check.rows[0]?.database !== "sendcitoph_test")
        throw Error("Unexpected test database.");
      db = tables.db;
      charging = await import("../lib/delivery-charging");
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      for (const f of fixtures.splice(0)) {
        await db.transaction(async (tx) => {
          await tx
            .delete(tables.events)
            .where(eq(tables.events.owner, f.owner));
          await tx
            .delete(tables.billingRecordsTable)
            .where(eq(tables.billingRecordsTable.productId, f.product));
          await tx
            .delete(tables.messageRecordsTable)
            .where(eq(tables.messageRecordsTable.productId, f.product));
          await tx.delete(tables.jobs).where(eq(tables.jobs.owner, f.owner));
          await tx
            .delete(tables.tasksTable)
            .where(eq(tables.tasksTable.productId, f.product));
          await tx
            .delete(tables.productsTable)
            .where(eq(tables.productsTable.id, f.product));
          await tx
            .delete(tables.usersTable)
            .where(eq(tables.usersTable.id, f.owner));
        });
      }
    });

    afterAll(async () => {
      if (tables) await tables.pool.end();
    });

    async function createFixture(balance = "1.000000", reservedUnits = 0) {
      const name = "prepaid-" + randomUUID();
      const fixture = await db.transaction(async (tx) => {
        const [user] = await tx
          .insert(tables.usersTable)
          .values({
            username: name,
            email: name + "@example.invalid",
            password: "disabled-test-login",
            balance,
            smsRate: rate,
          })
          .returning();
        const [product] = await tx
          .insert(tables.productsTable)
          .values({
            userId: user.id,
            name,
            spid: name,
            type: "OTP",
            balance,
          })
          .returning();
        const [task] = await tx
          .insert(tables.tasksTable)
          .values({
            productId: product.id,
            name,
            messageContent: "Test",
            senderId: "TEST",
            status: "sending",
          })
          .returning();
        const hold = reservedUnits
          ? await charging.reserveCredit(tx, user.id, reservedUnits)
          : null;
        if (reservedUnits && !hold)
          throw Error("Test setup failed to reserve credit.");
        await tx.insert(tables.jobs).values({
          id: name,
          owner: user.id,
          task: task.id,
          data: {},
          due: new Date(),
          status: "Sending",
          unitRate: rate,
          unallocated: hold?.amount ?? "0",
        });
        return {
          owner: user.id,
          product: product.id,
          task: task.id,
          job: name,
        };
      });
      fixtures.push(fixture);
      return fixture;
    }

    async function attempt(
      f: Fixture,
      segments: number,
      inFlight = false,
      createdAt = new Date(),
      prepaid = false,
    ) {
      const attemptId = randomUUID();
      return db.transaction(async (tx) => {
        const held = await charging.allocateCredit(tx, f.job, segments);
        const [record] = await tx
          .insert(tables.messageRecordsTable)
          .values({
            taskId: f.task,
            productId: f.product,
            recipient: "+12025550100",
            attemptId,
            messageId: attemptId,
            sendResult: inFlight ? "unknown" : "submitted",
            held: prepaid ? "0" : held,
            cost: held,
            segments,
            inFlight,
            createdAt,
          })
          .returning();
        return record.id;
      });
    }

    const settle = (id: number, update: Resolution) =>
      db.transaction((tx) => charging.settleRecord(tx, id, update));

    async function snapshot(f: Fixture) {
      const {
        usersTable: users,
        productsTable: products,
        tasksTable: tasks,
        jobs,
        events,
        messageRecordsTable: records,
        billingRecordsTable: bills,
      } = tables;
      const [[wallet], [product], [task], [job], messages, ledger, audit] =
        await Promise.all([
          db
            .select({ balance: users.balance, reserved: users.reservedBalance })
            .from(users)
            .where(eq(users.id, f.owner)),
          db
            .select({ balance: products.balance })
            .from(products)
            .where(eq(products.id, f.product)),
          db.select().from(tasks).where(eq(tasks.id, f.task)),
          db.select().from(jobs).where(eq(jobs.id, f.job)),
          db
            .select()
            .from(records)
            .where(eq(records.taskId, f.task))
            .orderBy(records.id),
          db
            .select()
            .from(bills)
            .where(eq(bills.productId, f.product))
            .orderBy(bills.id),
          db
            .select()
            .from(events)
            .where(eq(events.owner, f.owner))
            .orderBy(events.id),
        ]);
      return { wallet, product, task, job, messages, ledger, audit };
    }

    it("uses a common wallet for API and portal traffic and preserves HTTP idempotency", async () => {
      vi.stubEnv("ORBIT_A2P_ENABLED", "true");
      vi.stubEnv("ORBIT_SANDBOX_ONLY", "false");
      const { queueA2p, legacyQueue } = await import("../routes/studio");
      const f = await createFixture("0.246914");
      const appId = randomUUID(),
        gateway = randomUUID(),
        key = randomUUID();
      const number = "+12025550100";
      const [account] = await db
        .update(tables.usersTable)
        .set({
          permissions: JSON.stringify({
            accessApiCredentials: true,
            sendSms: true,
          }),
        })
        .where(eq(tables.usersTable.id, f.owner))
        .returning();
      await db.insert(tables.a2pAccounts).values({
        owner: f.owner,
        product: f.product,
        systemId: appId,
        httpHash: "test-hash",
        smppHash: "unavailable",
        accountType: "HTTP",
        enabled: true,
        tps: 10,
      });
      await db.insert(tables.studio).values({
        owner: f.owner,
        revision: 0,
        data: {
          senders: [
            {
              name: "ApprovedID",
              status: "Approved",
              gateway,
              countries: "ALL",
              expiry: "",
              reference: "",
              notes: "",
            },
          ],
          contacts: [
            {
              phone: number,
              firstName: "",
              lastName: "",
              company: "",
              city: "",
              custom1: "",
              tags: "",
              lists: [],
              consent: "Subscribed",
            },
          ],
        },
      });
      // Admission only. This fixture never starts a queue or contacts a provider.
      await db.insert(tables.connections).values({
        id: gateway,
        owner: f.owner,
        secret: "not-usable",
        data: {
          id: gateway,
          name: "fixture",
          protocol: "HTTPS",
          host: "https://example.invalid/sms",
          port: 443,
          countries: "ALL",
          priority: 1,
          rate: 0.05,
          enabled: true,
          sender: "",
        },
      });
      const accept = (body: string, sender = "ApprovedID") =>
        queueA2p(
          f.owner,
          appId,
          "test-hash",
          "HTTP",
          "192.0.2.1",
          number,
          body,
          key,
          0,
          sender,
        );
      await expect(accept("one", "Unapproved")).rejects.toMatchObject({
        status: 422,
      });
      const accepted = await Promise.all([accept("one"), accept("one")]);
      expect(new Set(accepted.map((a) => a.messageId)).size).toBe(1);
      expect(accepted.filter((a) => a.duplicate).length).toBe(1);
      await expect(accept("two")).rejects.toMatchObject({ status: 409 });
      const portal = (body: string, gateway = "priority", due = new Date()) =>
        legacyQueue(
          account,
          {
            id: randomUUID(),
            product: f.product,
            name: "portal",
            sender: "",
            body,
            numbers: number,
            lists: [],
            gateway,
            consent: false,
          },
          due,
        );
      const scheduled = await portal(
        "later",
        "priority",
        new Date(Date.now() + 3600000),
      );
      const scheduledState = await snapshot(f);
      expect(scheduledState.wallet).toEqual({ balance: rate, reserved: rate });
      expect(scheduledState.ledger).toHaveLength(1);
      const [job] = await db
        .select()
        .from(tables.jobs)
        .where(eq(tables.jobs.task, scheduled.id));
      await db.transaction(async (tx) => {
        await tx
          .update(tables.jobs)
          .set({ status: "Cancelled" })
          .where(eq(tables.jobs.id, job.id));
        await charging.releaseUnallocated(tx, job.id);
      });
      expect((await snapshot(f)).wallet).toEqual({
        balance: rate,
        reserved: "0.000000",
      });
      await expect(portal("old preview", "test")).rejects.toThrow(
        /Test sends are disabled/,
      );
      await expect(portal("a".repeat(161))).rejects.toThrow(/160 characters/);
      await expect(portal("好".repeat(71))).rejects.toThrow(/Insufficient/);
      expect((await snapshot(f)).wallet).toEqual({
        balance: rate,
        reserved: "0.000000",
      });
      await portal("one");
      const queued = await snapshot(f);
      expect(queued.wallet).toEqual({
        balance: "0.000000",
        reserved: "0.000000",
      });
      expect(queued.ledger.map((b) => b.amount)).toEqual([rate, rate]);
      await expect(portal("one")).rejects.toThrow(/Insufficient/);
    });

    it("resets only the selected client's login and never returns the password", async () => {
      vi.stubEnv("AUTH_TOKEN_SECRET", randomUUID());
      const { default: router } = await import("../routes/admin");
      const { generateToken, verifyPassword } = await import("../lib/auth");
      const admin = await createFixture();
      const client = await createFixture();
      const { usersTable } = tables;
      await db
        .update(usersTable)
        .set({ role: "admin" })
        .where(eq(usersTable.id, admin.owner));
      const token = await generateToken(admin.owner);
      const oldToken = await generateToken(client.owner);
      const path = "/admin/clients/" + client.owner;
      const password = randomUUID();
      const reset = (token: string, value: string) =>
        callRoute(router, "PUT", path, { token, body: { password: value } });
      expect((await reset(oldToken, password)).status).toBe(403);
      expect((await reset(token, "short")).status).toBe(400);
      const before = await callRoute(router, "GET", path, { token });
      expect(before.status).toBe(200);
      const saved = await reset(token, password);
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ id: client.owner, balance: 1 });
      const [account] = await db
        .select()
        .from(usersTable)
        .where(eq(usersTable.id, client.owner));
      expect(account.password).not.toBe(password);
      expect(await verifyPassword(password, account.password)).toBe(true);
      const after = await callRoute(router, "GET", path, { token });
      expect(after).toEqual(before);
      for (const { body } of [saved, after]) {
        expect(body).not.toHaveProperty("password");
        expect(JSON.stringify(body)).not.toContain(password);
        expect(JSON.stringify(body)).not.toContain(account.password);
      }
      expect(
        (await callRoute(router, "GET", path, { token: oldToken })).status,
      ).toBe(401);
    });

    it("reveals only the requested gateway field to an admin without changing the login or revision", async () => {
      vi.stubEnv("ORBIT_VAULT_KEY", randomUUID());
      const { default: router } = await import("../routes/studio");
      const { seal } = await import("../lib/vault");
      const f = await createFixture();
      const other = await createFixture();
      const admin = { id: -1, username: "operator", role: "admin" } as const;
      const client = {
        id: f.owner,
        username: "client",
        role: "client",
      } as const;
      const id = randomUUID();
      const login = {
        key: randomUUID(),
        password: randomUUID(),
        receipt: randomUUID(),
        app: randomUUID(),
      };
      const secret = seal(login);
      await db.insert(tables.connections).values({
        id,
        owner: f.owner,
        secret,
        data: {
          id,
          name: "api.example.test",
          protocol: "HTTPS",
          host: "api.example.test",
          port: 443,
          countries: "PH",
          priority: 1,
          rate: 0,
          sender: "",
          enabled: true,
        },
      });
      const workspace = () =>
        callRoute(router, "GET", "/studio", {
          user: admin,
          query: { client: String(f.owner) },
        });
      const before = await workspace();
      expect(before.body).toMatchObject({ revision: 0 });
      const body = { client: String(f.owner), id, field: "key", revision: 0 };
      const path = "/studio/gateway-credential";
      const reveal = (patch: object = {}) =>
        callRoute(router, "POST", path, {
          user: admin,
          body: { ...body, ...patch },
        });
      expect(
        (await callRoute(router, "POST", path, { user: client, body })).status,
      ).toBe(403);
      expect((await reveal({ client: other.owner })).status).toBe(404);
      expect((await reveal({ id: randomUUID() })).status).toBe(404);
      expect((await reveal({ revision: 1 })).status).toBe(409);
      for (const field of ["receipt", "app", "constructor", ["password"]]) {
        expect((await reveal({ field })).status).toBe(400);
      }
      for (const field of ["key", "password"] as const) {
        expect(await reveal({ field })).toEqual({
          status: 200,
          body: { value: login[field] },
        });
      }
      const after = await workspace();
      expect(after.body).toMatchObject({
        revision: 0,
        audit: [expect.anything(), expect.anything()],
      });
      for (const value of [secret, ...Object.values(login)]) {
        expect(JSON.stringify([before.body, after.body])).not.toContain(value);
      }
      const [stored] = await db
        .select()
        .from(tables.connections)
        .where(eq(tables.connections.id, id));
      expect(stored.secret).toBe(secret);
    });

    it("lets only the admin rename an owned gateway without altering the connection or SID", async () => {
      const { default: router } = await import("../routes/studio");
      const f = await createFixture();
      const other = await createFixture();
      const id = randomUUID();
      const admin = { id: -1, username: "operator", role: "admin" } as const;
      const client = {
        id: f.owner,
        username: "client",
        role: "client",
      } as const;
      const data = {
        id,
        name: "test.invalid:2775",
        protocol: "SMPP",
        host: "test.invalid",
        port: 2775,
        smppTls: true,
        countries: "PH",
        priority: 1,
        rate: 0,
        sender: "EXAMPLE",
        enabled: true,
      };
      const row = { id, owner: f.owner, data, secret: "fixture-only" };
      await db.insert(tables.connections).values(row);
      const body = {
        action: "RenameGateway",
        id,
        name: "  Main  ",
        revision: 0,
      };
      const rename = (overrides: object = {}) =>
        callRoute(router, "POST", "/studio", {
          user: admin,
          body: { ...body, client: f.owner, ...overrides },
        });
      expect(
        (await callRoute(router, "POST", "/studio", { user: client, body }))
          .status,
      ).toBe(403);
      expect((await rename({ client: other.owner })).status).toBe(400);
      expect((await rename({ id: "test" })).status).toBe(400);
      expect((await rename({ name: "a".repeat(49) })).status).toBe(400);
      expect((await rename()).status).toBe(200);
      expect((await rename({ name: "Stale" })).status).toBe(400);
      const [saved] = await db
        .select()
        .from(tables.connections)
        .where(eq(tables.connections.id, id));
      expect(saved).toEqual({ ...row, data: { ...data, clientLabel: "Main" } });
      const read = () => callRoute(router, "GET", "/studio", { user: client });
      expect((await read()).body).toMatchObject({
        gateways: expect.arrayContaining([
          expect.objectContaining({ id, name: "Main", host: "" }),
        ]),
      });
      expect((await rename({ revision: 1, name: "" })).status).toBe(200);
      expect((await read()).body).toMatchObject({
        gateways: expect.arrayContaining([
          expect.objectContaining({ id, name: "Gateway 1" }),
        ]),
      });
    });

    it("deletes only an admin-selected, settled gateway and retains its billing history", async () => {
      const { default: router } = await import("../routes/studio");
      const f = await createFixture();
      const other = await createFixture();
      const id = randomUUID();
      const admin = { id: -1, username: "operator", role: "admin" } as const;
      const client = {
        id: f.owner,
        username: "client",
        role: "client",
      } as const;
      const data = {
        id,
        name: "test.invalid:2775",
        clientLabel: "Primary",
        protocol: "SMPP",
        host: "test.invalid",
        port: 2775,
        countries: "PH",
        priority: 1,
        rate: 0,
        sender: "",
        enabled: true,
      };
      await db
        .insert(tables.connections)
        .values({ id, owner: f.owner, data, secret: "fixture-only" });
      const invoice = {
        gateway: id,
        month: "2026-10",
        segments: 1,
        amount: 0.25,
        reference: "REF",
      };
      const sender = {
        name: "TEST",
        status: "Approved",
        countries: "PH",
        expiry: "",
        reference: "",
        notes: "",
      };
      await db.insert(tables.studio).values({
        owner: f.owner,
        revision: 0,
        data: {
          senders: [
            { ...sender, gateway: id },
            { ...sender, gateway: "" },
          ],
          rates: [{ gateway: id, country: "PH", rate: 0.1 }],
          invoices: [invoice],
        },
      });
      const body = {
        action: "DeleteGateway",
        client: f.owner,
        revision: 0,
        id,
      };
      const remove = (overrides: object = {}) =>
        callRoute(router, "POST", "/studio", {
          user: admin,
          body: { ...body, ...overrides },
        });
      expect(
        (
          await callRoute(router, "POST", "/studio", {
            user: client,
            body: { ...body, client: undefined },
          })
        ).status,
      ).toBe(403);
      expect((await remove({ client: other.owner })).status).toBe(400);
      expect((await remove({ id: "test" })).status).toBe(400);
      expect((await remove({ revision: 1 })).status).toBe(400);
      for (const [status, gateway] of [
        ["Paused", id],
        ["Scheduled", id],
        ["Sending", "priority"],
        ["Scheduled", "priority"],
      ]) {
        await db
          .update(tables.jobs)
          .set({ status, data: { c: { gateway } } })
          .where(eq(tables.jobs.id, f.job));
        expect((await remove()).body).toMatchObject({
          error: expect.stringContaining("campaigns"),
        });
      }
      await db
        .update(tables.jobs)
        .set({ status: "Completed" })
        .where(eq(tables.jobs.id, f.job));
      const [record] = await db
        .insert(tables.messageRecordsTable)
        .values({
          taskId: f.task,
          productId: f.product,
          recipient: "+12025550100",
          messageId: randomUUID(),
          sendResult: "submitted",
        })
        .returning();
      await db
        .insert(tables.details)
        .values({
          record: record.id,
          gateway: id,
          content: "Test",
          sender: "",
          estimate: "0",
        });
      for (const [sendResult, inFlight] of [
        ["submitted", false],
        ["unknown", false],
        ["accepted", true],
      ] as const) {
        await db
          .update(tables.messageRecordsTable)
          .set({ sendResult, inFlight })
          .where(eq(tables.messageRecordsTable.id, record.id));
        expect((await remove()).body).toMatchObject({
          error: expect.stringContaining("outstanding"),
        });
      }
      await db
        .update(tables.messageRecordsTable)
        .set({ sendResult: "accepted", inFlight: false })
        .where(eq(tables.messageRecordsTable.id, record.id));
      const before = await snapshot(f);
      expect((await remove()).body).toEqual({ ok: true });
      const after = await snapshot(f);
      expect(after.wallet).toEqual(before.wallet);
      expect(after.messages).toEqual(before.messages);
      expect(after.audit).toHaveLength(1);
      expect(
        await db
          .select()
          .from(tables.connections)
          .where(eq(tables.connections.id, id)),
      ).toHaveLength(0);
      const [row] = await db
        .select()
        .from(tables.studio)
        .where(eq(tables.studio.owner, f.owner));
      expect(row.revision).toBe(1);
      expect(row.data).toMatchObject({
        deletedGatewayLabels: { [id]: "Primary" },
        senders: [{ ...sender, gateway: "" }],
        rates: [],
        invoices: [invoice],
      });
      expect((await remove({ revision: 1 })).status).toBe(400);
    });

    const pay = (f: Fixture) =>
      db.transaction((tx) => charging.chargeJob(tx, f.job));
    const paidAttempt = (f: Fixture, segments: number, inFlight = false) =>
      attempt(f, segments, inFlight, new Date(), true);

    it("debits pending sends once and refunds only failed segments at the original rate", async () => {
      const f = await createFixture("1", 3);
      await pay(f);
      await pay(f);
      const first = await paidAttempt(f, 1);
      const second = await paidAttempt(f, 2);
      const pending = await snapshot(f);
      expect(pending.wallet).toEqual({
        balance: "0.629629",
        reserved: "0.000000",
      });
      expect(pending.ledger).toHaveLength(1);
      expect(pending.task.cost).toBe("0.370371");
      await db
        .update(tables.usersTable)
        .set({ smsRate: "0.50" })
        .where(eq(tables.usersTable.id, f.owner));
      expect(await settle(first, { outcome: "delivered" })).toBe("settled");
      expect((await snapshot(f)).wallet).toEqual(pending.wallet);
      const receipts = await Promise.all([
        settle(second, { outcome: "failed" }),
        settle(second, { outcome: "failed" }),
      ]);
      expect(receipts.sort()).toEqual(["duplicate", "settled"]);
      expect(await settle(second, { outcome: "delivered" })).toBe("conflict");
      const state = await snapshot(f);
      expect(state.wallet).toEqual({
        balance: "0.876543",
        reserved: "0.000000",
      });
      expect(state.product.balance).toBe(state.wallet.balance);
      expect(state.ledger.map((row) => [row.amount, row.messageCount])).toEqual(
        [
          ["0.370371", 3],
          ["-0.246914", -2],
        ],
      );
      expect(state.messages.map((row) => row.cost)).toEqual([rate, "0.000000"]);
      expect(state.task).toMatchObject({
        cost: rate,
        deliveredCount: 1,
        failedCount: 1,
      });
    });

    it("keeps the original charge after SMPP acceptance without a delivery receipt", async () => {
      const f = await createFixture("1", 1);
      await pay(f);
      const id = await paidAttempt(f, 1);
      await db
        .update(tables.messageRecordsTable)
        .set({
          messageId: randomUUID(),
          sendResult: "accepted",
          finishedAt: new Date(),
        })
        .where(eq(tables.messageRecordsTable.id, id));
      await charging.refreshTaskCounters([f.task]);
      expect(await settle(id, { outcome: "delivered" })).toBe("conflict");
      expect(await settle(id, { outcome: "failed" })).toBe("conflict");
      const state = await snapshot(f);
      expect(state.wallet).toEqual({
        balance: "0.876543",
        reserved: "0.000000",
      });
      expect(state.ledger.map((b) => b.amount)).toEqual([rate]);
      expect(state.messages[0]).toMatchObject({
        sendResult: "accepted",
        cost: rate,
        deliveredAt: null,
      });
      expect(state.task).toMatchObject({
        sentCount: 1,
        deliveredCount: 0,
        failedCount: 0,
        cost: rate,
      });
      const { cost, billed } = await import("../lib/record-charges");
      const [row] = await db
        .select({ cost, billed })
        .from(tables.messageRecordsTable)
        .where(eq(tables.messageRecordsTable.id, id));
      expect(row.cost).toBe(rate);
      expect(Number(row.billed)).toBe(1);
    });

    it("returns cancelled credit exactly once before or after posting", async () => {
      for (const posted of [false, true]) {
        const f = await createFixture("1", 2);
        if (posted) await pay(f);
        const cancel = () =>
          db.transaction((tx) => charging.releaseUnallocated(tx, f.job));
        await Promise.all([cancel(), cancel()]);
        const state = await snapshot(f);
        expect(state.wallet).toEqual({
          balance: "1.000000",
          reserved: "0.000000",
        });
        expect(state.ledger).toHaveLength(posted ? 2 : 0);
        expect(state.task.cost).toBe("0.000000");
      }
    });

    it("keeps uncertain sends paid, refunds unsent work and reconciles failures once", async () => {
      const f = await createFixture("1", 5);
      await pay(f);
      const rejected = await paidAttempt(f, 1, true);
      expect(
        await settle(rejected, {
          outcome: "failed",
          rejectedBeforeAcceptance: true,
        }),
      ).toBe("settled");
      const unknown = await paidAttempt(f, 2, true);
      await db
        .update(tables.messageRecordsTable)
        .set({ sendingAt: new Date() })
        .where(eq(tables.messageRecordsTable.id, unknown));
      await paidAttempt(f, 1, true);
      await db.transaction((tx) => charging.interruptJob(tx, f.job));
      const state = await snapshot(f);
      expect(state.wallet).toEqual({
        balance: "0.753086",
        reserved: "0.000000",
      });
      expect(state.messages.map((m) => m.sendResult)).toEqual([
        "failed",
        "unknown",
        "failed",
      ]);
      expect(state.task.cost).toBe("0.246914");
      const update: Resolution = {
        outcome: "failed",
        admin: { id: f.owner, reference: "confirmed failure" },
      };
      await expect(
        db.transaction(async (tx) => {
          await charging.settleRecord(tx, unknown, update);
          throw Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(await snapshot(f)).toEqual(state);
      expect(await settle(unknown, update)).toBe("settled");
      expect(await settle(unknown, update)).toBe("duplicate");
      const resolved = await snapshot(f);
      expect(resolved.wallet.balance).toBe("1.000000");
      expect(resolved.task.cost).toBe("0.000000");
      expect(resolved.audit).toHaveLength(1);
    });

    it("admits only one concurrent reservation when funds cover exactly one", async () => {
      const f = await createFixture("0.370371");
      const reserve = () =>
        db.transaction((tx) => charging.reserveCredit(tx, f.owner, 3));
      const accepted = (await Promise.all([reserve(), reserve()])).filter(
        Boolean,
      );
      expect(accepted).toEqual([{ rate, amount: "0.370371" }]);
      expect((await snapshot(f)).wallet).toEqual({
        balance: "0.370371",
        reserved: "0.370371",
      });
    });

    it("posts exactly one multipart charge for parallel receipts with SQL decimal precision", async () => {
      const f = await createFixture("90071992547.999999", 3);
      const id = await attempt(f, 3);
      const receipts = await Promise.all([
        settle(id, { outcome: "delivered" }),
        settle(id, { outcome: "delivered" }),
      ]);
      expect(receipts.sort()).toEqual(["duplicate", "settled"]);
      expect(await settle(id, { outcome: "failed" })).toBe("conflict");
      const state = await snapshot(f);
      expect(state.wallet).toEqual({
        balance: "90071992547.629628",
        reserved: "0.000000",
      });
      expect(state.product.balance).toBe("90071992547.629628");
      expect(state.ledger).toHaveLength(1);
      expect(state.ledger[0]).toMatchObject({
        messageRecordId: id,
        messageCount: 3,
        amount: "0.370371",
        balanceAfter: state.wallet.balance,
      });
      expect(state.messages[0]).toMatchObject({
        sendResult: "delivered",
        cost: "0.370371",
        held: "0.000000",
      });
      expect(state.task).toMatchObject({
        sentCount: 1,
        deliveredCount: 1,
        failedCount: 0,
        cost: "0.370371",
      });
    });

    it("rolls back record, balances, ledger, task counters and manual evidence together", async () => {
      const f = await createFixture("1", 2);
      const id = await attempt(
        f,
        2,
        false,
        new Date(Date.now() - 25 * 3600_000),
      );
      const update: Resolution = {
        outcome: "delivered",
        admin: { id: f.owner, reference: "supplier-receipt-rollback" },
      };
      const before = await snapshot(f);
      await expect(
        db.transaction(async (tx) => {
          expect(await charging.settleRecord(tx, id, update)).toBe("settled");
          throw Error("forced transaction rollback");
        }),
      ).rejects.toThrow("forced transaction rollback");
      expect(await snapshot(f)).toEqual(before);
      expect(await settle(id, update)).toBe("settled");
      const committed = await snapshot(f);
      expect(committed.audit).toHaveLength(1);
      expect(committed.audit[0].action).toContain("supplier-receipt-rollback");
      expect(committed.ledger).toHaveLength(1);
    });

    it("releases a failed receipt and the unsent balance exactly once", async () => {
      const f = await createFixture("1", 4);
      const id = await attempt(f, 2);
      const update: Resolution = {
        outcome: "failed",
        reason: "Carrier rejected destination",
      };
      expect(await settle(id, update)).toBe("settled");
      expect(await settle(id, update)).toBe("duplicate");
      expect((await snapshot(f)).wallet.reserved).toBe("0.246914");
      const release = () =>
        db.transaction((tx) => charging.releaseUnallocated(tx, f.job));
      await Promise.all([release(), release()]);
      const state = await snapshot(f);
      expect(state.wallet).toEqual({
        balance: "1.000000",
        reserved: "0.000000",
      });
      expect(state.job.unallocated).toBe("0.000000");
      expect(state.product.balance).toBe("1.000000");
      expect(state.messages[0]).toMatchObject({
        sendResult: "failed",
        failReason: update.reason,
        held: "0.000000",
        cost: "0.000000",
      });
      expect(state.task).toMatchObject({
        failedCount: 1,
        deliveredCount: 0,
        cost: "0.000000",
      });
      expect(state.ledger).toHaveLength(0);
    });

    it("keeps uncertain attempts funded across interruption until supplier evidence resolves them", async () => {
      const f = await createFixture("1", 4);
      const unknown = await attempt(f, 1, true);
      const submitted = await attempt(f, 1);
      const update: Resolution = {
        outcome: "failed",
        admin: { id: f.owner, reference: "supplier-case-123" },
      };
      expect(await settle(unknown, update)).toBe("conflict");
      const interrupt = () =>
        db.transaction((tx) => charging.interruptJob(tx, f.job));
      await interrupt();
      await interrupt();
      const interrupted = await snapshot(f);
      expect(interrupted.wallet).toEqual({
        balance: "1.000000",
        reserved: "0.246914",
      });
      expect(interrupted.job).toMatchObject({
        status: "Failed",
        unallocated: "0.000000",
      });
      expect(interrupted.task.status).toBe("failed");
      expect(interrupted.messages[0]).toMatchObject({
        id: unknown,
        sendResult: "unknown",
        inFlight: false,
        held: rate,
      });
      expect(interrupted.messages[1]).toMatchObject({
        id: submitted,
        sendResult: "submitted",
        held: rate,
      });
      expect(await settle(unknown, { outcome: "delivered" })).toBe("conflict");
      expect(await settle(submitted, update)).toBe("conflict");
      expect(await settle(unknown, update)).toBe("settled");
      expect(await settle(unknown, update)).toBe("duplicate");
      expect((await snapshot(f)).wallet.reserved).toBe(rate);
      expect(await settle(submitted, { outcome: "delivered" })).toBe("settled");
      const final = await snapshot(f);
      expect(final.wallet).toEqual({
        balance: "0.876543",
        reserved: "0.000000",
      });
      expect(final.ledger).toHaveLength(1);
      expect(final.audit).toHaveLength(1);
      expect(final.audit[0].action).toContain("supplier-case-123");
      expect(final.task).toMatchObject({
        sentCount: 2,
        failedCount: 1,
        deliveredCount: 1,
        cost: rate,
      });
    });
  },
);
