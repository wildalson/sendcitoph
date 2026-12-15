import {
  billingRecordsTable,
  db,
  events,
  jobs,
  messageRecordsTable as records,
  productsTable as products,
  tasksTable as tasks,
  usersTable as users,
} from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Decimal arithmetic stays in PostgreSQL, including the balance admission predicate.
// The conditional UPDATE rechecks available funds after a concurrent writer commits.
export async function reserveCredit(tx: Tx, owner: number, units: number) {
  if (!Number.isSafeInteger(units) || units <= 0)
    throw Error("Invalid segment count");
  const amount = sql`${users.smsRate} * ${units}::numeric`;
  const [row] = await tx
    .update(users)
    .set({
      reservedBalance: sql`${users.reservedBalance} + ${amount}`,
    })
    .where(
      and(
        eq(users.id, owner),
        eq(users.status, "active"),
        sql`${users.smsRate} > 0`,
        sql`${users.balance} - ${users.reservedBalance} >= ${amount}`,
      ),
    )
    .returning({ rate: users.smsRate, amount: sql<string>`${amount}::text` });
  return row;
}

// Transfer liability to the persisted recipient before the first supplier call.
// A restart releases only unsent, unallocated funds. Ambiguous attempts stay held.
export async function allocateCredit(tx: Tx, id: string, units: number) {
  if (!Number.isSafeInteger(units) || units < 1)
    throw Error("Invalid segment count");
  const cost = sql`${jobs.unitRate} * ${units}::numeric`;
  const [row] = await tx
    .update(jobs)
    .set({ unallocated: sql`${jobs.unallocated} - ${cost}` })
    .where(
      and(
        eq(jobs.id, id),
        eq(jobs.status, "Sending"),
        sql`${jobs.unallocated} >= ${cost}`,
      ),
    )
    .returning({ amount: sql<string>`${cost}::text` });
  if (!row) throw Error("Invalid or missing job hold");
  return row.amount;
}

export async function releaseUnallocated(tx: Tx, id: string) {
  const [job] = await tx
    .select()
    .from(jobs)
    .where(eq(jobs.id, id))
    .for("update");
  if (!job || Number(job.unallocated) === 0) return;
  await tx
    .update(users)
    .set({
      reservedBalance: sql`${users.reservedBalance} - ${job.unallocated}::numeric`,
    })
    .where(eq(users.id, job.owner));
  await tx.update(jobs).set({ unallocated: "0" }).where(eq(jobs.id, id));
}

export async function refreshTaskCounters(taskIds: number[], tx?: Tx) {
  for (const id of new Set(taskIds)) {
    const refresh = async (query: Tx) => {
      await query
        .select({ id: tasks.id })
        .from(tasks)
        .where(eq(tasks.id, id))
        .for("update");
      await query.execute(sql`update tasks set delivered_count=t.ok, failed_count=t.failed, sent_count=t.sent, cost=t.charged
        from (select count(*) filter(where send_result='delivered') as ok, count(*) filter(where send_result='failed') as failed,
          count(*) as sent, coalesce(sum(cost) filter(where send_result='delivered'),0) as charged
          from message_records where task_id=${id}) t where tasks.id=${id}`);
    };
    if (tx) await refresh(tx);
    else await db.transaction(refresh);
  }
}
type Resolution = {
  outcome: "delivered" | "failed";
  reason?: string | null;
  at?: Date | null;
  admin?: { id: number; reference: string };
  rejectedBeforeAcceptance?: boolean;
};

// This is the sole terminal transition for real traffic. Record, wallet, ledger,
// counters and manual evidence either all commit or all roll back together.
export async function settleRecord(tx: Tx, id: number, update: Resolution) {
  const [row] = await tx
    .select({ record: records, owner: products.userId })
    .from(records)
    .innerJoin(products, eq(products.id, records.productId))
    .where(eq(records.id, id))
    .for("update", { of: records });
  if (!row || !row.owner) return "missing";
  const rec = row.record;
  if (rec.sendResult === "delivered" || rec.sendResult === "failed")
    return rec.sendResult === update.outcome ? "duplicate" : "conflict";
  if (update.rejectedBeforeAcceptance) {
    if (!rec.inFlight || update.outcome !== "failed") return "conflict";
  } else if (update.admin) {
    if (
      rec.inFlight ||
      !(
        rec.sendResult === "unknown" ||
        (rec.sendResult === "submitted" &&
          rec.createdAt.getTime() <= Date.now() - 86400000)
      )
    )
      return "conflict";
  } else if (rec.sendResult !== "submitted" || rec.inFlight) return "conflict";
  const delivered = update.outcome === "delivered";
  const at =
    update.at && Number.isFinite(update.at.getTime()) ? update.at : new Date();
  const amount = delivered ? rec.held : "0";
  if (delivered && Number(amount) <= 0) return "unfunded";
  const [wallet] = await tx
    .update(users)
    .set({
      reservedBalance: sql`${users.reservedBalance}-${rec.held}::numeric`,
      balance: sql`${users.balance}-${amount}::numeric`,
    })
    .where(eq(users.id, row.owner))
    .returning({ balance: users.balance });
  if (!wallet) throw Error("Missing wallet");
  if (delivered) {
    await tx.insert(billingRecordsTable).values({
      messageRecordId: id,
      productId: rec.productId,
      taskId: rec.taskId,
      type: "sms",
      amount,
      messageCount: rec.segments,
      balanceAfter: wallet.balance,
      description: "Delivered SMS: " + (rec.attemptId ?? "record-" + id),
    });
    await tx
      .update(products)
      .set({ balance: sql`${products.balance} - ${amount}::numeric` })
      .where(eq(products.id, rec.productId));
  }
  await tx
    .update(records)
    .set({
      inFlight: false,
      held: "0",
      sendResult: update.outcome,
      cost: amount,
      finishedAt: at,
      deliveredAt: delivered ? at : null,
      failReason: delivered ? null : (update.reason ?? "Delivery failed"),
    })
    .where(eq(records.id, id));
  if (update.admin)
    await tx
      .insert(events)
      .values({
        owner: row.owner,
        action: `Admin #${update.admin.id} reconciled record #${id} as ${update.outcome}. Supplier reference: ${update.admin.reference}`,
      });
  // At dispatch end the worker refreshes the full task once. Avoid an O(n²)
  // scan when an entire campaign is rejected before submission.
  if (!update.rejectedBeforeAcceptance)
    await refreshTaskCounters([rec.taskId], tx);
  return "settled";
}

export async function interruptJob(tx: Tx, id: string) {
  const [job] = await tx
    .update(jobs)
    .set({
      status: "Failed",
      error: "Dispatch interrupted. Check supplier records before retrying.",
    })
    .where(and(eq(jobs.id, id), eq(jobs.status, "Sending")))
    .returning();
  if (!job) return;
  await tx
    .update(records)
    .set({
      inFlight: false,
      sendResult: "unknown",
      failReason: "Interrupted during submission. Verify the supplier outcome.",
    })
    .where(and(eq(records.taskId, job.task), eq(records.inFlight, true)));
  await releaseUnallocated(tx, job.id);
  await tx
    .update(tasks)
    .set({ status: "failed" })
    .where(eq(tasks.id, job.task));
  await refreshTaskCounters([job.task], tx);
}
