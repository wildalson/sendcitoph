import express from "express";
import request from "supertest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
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
            held,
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
        smppHash: "test-smpp",
        allowedIps: "192.0.2.1",
        accountType: "BOTH",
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
      await expect(
        queueA2p(
          f.owner,
          appId,
          "test-smpp",
          "SMPP",
          "192.0.2.1",
          number,
          "hello",
          null,
          0,
          "Unapproved",
        ),
      ).rejects.toMatchObject({ status: 422 });
      await expect(accept("one", "Unapproved")).rejects.toMatchObject({
        status: 422,
      });
      await expect(accept("one", "")).rejects.toMatchObject({ status: 422 });
      const accepted = await Promise.all([accept("one"), accept("one")]);
      expect(new Set(accepted.map((a) => a.messageId)).size).toBe(1);
      expect(accepted.filter((a) => a.duplicate).length).toBe(1);
      await expect(accept("two")).rejects.toMatchObject({ status: 409 });
      const portal = (body: string, sender = "ApprovedID") =>
        legacyQueue(
          account,
          {
            id: randomUUID(),
            product: f.product,
            name: "portal",
            sender,
            body,
            numbers: number,
            lists: [],
            gateway: "test",
            consent: false,
          },
          new Date(),
        );
      await expect(portal("one", "Unapproved")).rejects.toThrow(
        /approved Sender ID/,
      );
      await expect(portal("one", "")).rejects.toThrow(/approved Sender ID/);
      await expect(portal("a".repeat(161))).rejects.toThrow(/160 characters/);
      await expect(portal("好".repeat(71))).rejects.toThrow(/Insufficient/);
      expect((await snapshot(f)).wallet.reserved).toBe(rate);
      expect((await portal("one")).senderId).toBe("ApprovedID");
      expect((await snapshot(f)).wallet.reserved).toBe("0.246914");
      await expect(portal("one")).rejects.toThrow(/Insufficient/);
    });

    it("lists allocations for operators, isolates client choices and stops revoked queued sends", async () => {
      const { default: router, processQueue } =
        await import("../routes/studio");
      const a = await createFixture(),
        b = await createFixture();
      const [client] = await db
        .select()
        .from(tables.usersTable)
        .where(eq(tables.usersTable.id, a.owner));
      const as = (actor: typeof client) => {
        const app = express();
        app.use(express.json());
        app.use((req, _res, next) => {
          Object.assign(req, { user: actor });
          next();
        });
        app.use(router);
        return request(app);
      };
      const admin = as({ ...client, role: "admin" });
      const alice = as(client);
      const approved = {
        name: "ALPHA",
        status: "Approved",
        countries: "PH",
        gateway: "",
        expiry: "",
        notes: "internal",
        reference: "internal",
      };
      const senders = [
        approved,
        { ...approved, name: "BRAVO" },
        { ...approved, name: "OLD", expiry: "2000-01-01" },
        { ...approved, name: "WAIT", status: "Pending" },
      ];
      const save = (owner: number, revision: number, rows: unknown[]) =>
        admin
          .post("/studio")
          .send({
            client: owner,
            action: "Save",
            revision,
            data: { senders: rows },
          });
      await save(a.owner, 0, senders).expect(200);
      await save(b.owner, 0, [{ ...approved, name: "OTHER" }]).expect(200);
      await alice.get("/sender-review").expect(403);
      await alice.get("/studio?client=" + b.owner).expect(403);
      const { body: all } = await admin.get("/sender-review").expect(200);
      expect(all).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: a.owner,
            name: "ALPHA",
            status: "Approved",
          }),
          expect.objectContaining({
            id: a.owner,
            name: "OLD",
            status: "Expired",
          }),
          expect.objectContaining({
            id: a.owner,
            name: "WAIT",
            status: "Pending",
          }),
          expect.objectContaining({ id: b.owner, name: "OTHER" }),
        ]),
      );
      const { body: view } = await alice.get("/studio").expect(200);
      expect(view.assignedSenders.map((s: { name: string }) => s.name)).toEqual(
        ["ALPHA", "BRAVO"],
      );
      expect(view.assignedSenders[0]).toMatchObject({
        notes: "",
        reference: "",
      });
      await alice
        .post("/studio")
        .send({ action: "Save", revision: 1, data: { senders } })
        .expect(403);
      const queue = (sender: string, revision: number) =>
        alice.post("/studio").send({
          action: "Queue",
          revision,
          data: {
            id: randomUUID(),
            name: "Test",
            body: "Hello",
            product: a.product,
            numbers: "9171234567",
            lists: [],
            sender,
            consent: true,
            gateway: "test",
          },
        });
      await queue("OTHER", 1).expect(400);
      await queue("BRAVO", 1).expect(200);
      await processQueue();
      const observed = () =>
        db
          .select({
            result: tables.messageRecordsTable.sendResult,
            sender: tables.details.sender,
          })
          .from(tables.messageRecordsTable)
          .innerJoin(
            tables.details,
            eq(tables.details.record, tables.messageRecordsTable.id),
          )
          .where(eq(tables.messageRecordsTable.productId, a.product))
          .orderBy(tables.messageRecordsTable.id);
      expect(await observed()).toEqual([
        { result: "simulated", sender: "BRAVO" },
      ]);
      await queue("ALPHA", 2).expect(200);
      await save(a.owner, 3, [
        { ...approved, status: "Revoked" },
        senders[1],
      ]).expect(200);
      await processQueue();
      expect((await observed())[1]).toEqual({
        result: "failed",
        sender: "ALPHA",
      });
      expect((await snapshot(a)).ledger).toHaveLength(0);
      await as({
        ...client,
        permissions: JSON.stringify({ useSenderId: false }),
      })
        .get("/studio")
        .expect(200)
        .expect((res) => {
          expect(res.body.assignedSenders).toEqual([]);
        });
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
