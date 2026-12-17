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
    .returning({ rate: users.smsRate, amount: sql<string>`(${amount})::text` });
  return row;
}

// One immutable debit per live task. The unique key also distinguishes new
// prepayments from historical messages funded by per-record holds.
const debitKey = (task: number) => "sms:send:" + task;
export const prepaidRecord = sql<boolean>`exists (
  select 1 from ${billingRecordsTable} debit
  where debit.adjustment_key='sms:send:' || ${records.taskId}::text
    and debit.product_id=${records.productId} and debit.task_id=${records.taskId}
)`;

async function funding(tx: Tx, id: string) {
  const [job] = await tx
    .select({
      owner: jobs.owner,
      task: jobs.task,
      product: tasks.productId,
      amount: jobs.unallocated,
      units: sql<number>`(${jobs.unallocated}/nullif(${jobs.unitRate},0))::integer`,
      charged: sql<boolean>`${billingRecordsTable.id} is not null`,
    })
    .from(jobs)
    .innerJoin(tasks, eq(tasks.id, jobs.task))
    .leftJoin(
      billingRecordsTable,
      sql`${billingRecordsTable.adjustmentKey}='sms:send:' || ${jobs.task}::text`,
    )
    .where(eq(jobs.id, id))
    .for("update", { of: jobs });
  if (!job) throw Error("Missing job");
  return job;
}

type Posting = {
  owner: number;
  product: number;
  task: number;
  amount: string;
  units: number;
};
async function postUsage(tx: Tx, entry: Posting, refundKey?: string) {
  const { owner, product, task, amount, units } = entry;
  if (!Number.isSafeInteger(units) || units <= 0 || !(Number(amount) > 0))
    throw Error("Invalid SMS posting");
  // Charges are positive expenses. Refunds are negative expenses and reverse
  // the original billed segments, even if the client rate has since changed.
  const expense = refundKey ? "-" + amount : amount;
  const [wallet] = await tx
    .update(users)
    .set({
      balance: sql`${users.balance}-${expense}::numeric`,
      reservedBalance: refundKey
        ? undefined
        : sql`${users.reservedBalance}-${amount}::numeric`,
    })
    .where(eq(users.id, owner))
    .returning({ balance: users.balance });
  if (!wallet) throw Error("Missing wallet");
  const [workspace] = await tx
    .update(products)
    .set({ balance: sql`${products.balance}-${expense}::numeric` })
    .where(and(eq(products.id, product), eq(products.userId, owner)))
    .returning({ id: products.id });
  if (!workspace) throw Error("Wallet owner changed");
  await tx
    .update(tasks)
    .set({ cost: sql`${tasks.cost}+${expense}::numeric` })
    .where(eq(tasks.id, task));
  await tx.insert(billingRecordsTable).values({
    taskId: task,
    productId: product,
    type: "sms",
    amount: expense,
    adjustmentKey: refundKey ?? debitKey(task),
    messageCount: refundKey ? -units : units,
    balanceAfter: wallet.balance,
    description: refundKey
      ? refundKey.startsWith("sms:unused:")
        ? "Unsent SMS refund"
        : "Failed SMS refund"
      : "SMS usage charge",
  });
}

// Send Now calls this inside the enqueue transaction. Future jobs keep a
// reservation until the worker claims them. A second call cannot charge again.
export async function chargeJob(tx: Tx, id: string) {
  const job = await funding(tx, id);
  if (!job.charged && Number(job.amount) > 0) await postUsage(tx, job);
}

// Allocate from the debit before external I/O. An unknown outcome stays paid.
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
    .returning({ amount: sql<string>`(${cost})::text` });
  if (!row) throw Error("Invalid or missing job funding");
  return row.amount;
}

export async function releaseUnallocated(tx: Tx, id: string) {
  const job = await funding(tx, id);
  if (Number(job.amount) === 0) return;
  if (job.charged) {
    await postUsage(tx, job, "sms:unused:" + job.task);
  } else {
    await tx
      .update(users)
      .set({
        reservedBalance: sql`${users.reservedBalance} - ${job.amount}::numeric`,
      })
      .where(eq(users.id, job.owner));
  }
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
      await query.execute(sql`update tasks set delivered_count=t.ok, failed_count=t.failed, sent_count=t.sent,
        cost=case when exists (select 1 from billing_records where adjustment_key='sms:send:' || tasks.id::text)
          then tasks.cost else t.charged end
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

// This settles rejections, receipts and manual reviews. Record, wallet, ledger,
// counters and manual evidence either all commit or all roll back together.
export async function settleRecord(tx: Tx, id: number, update: Resolution) {
  const [row] = await tx
    .select({ record: records, owner: products.userId, prepaid: prepaidRecord })
    .from(records)
    .innerJoin(products, eq(products.id, records.productId))
    .where(eq(records.id, id))
    .for("update", { of: records });
  if (!row || !row.owner) return "missing";
  const rec = row.record;
  if (rec.sendResult === "accepted") return "conflict";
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
  const amount = delivered ? (row.prepaid ? rec.cost : rec.held) : "0";
  if (delivered && Number(amount) <= 0) return "unfunded";
  if (row.prepaid) {
    if (!delivered)
      await postUsage(
        tx,
        {
          owner: row.owner,
          product: rec.productId,
          task: rec.taskId,
          amount: rec.cost,
          units: rec.segments,
        },
        "sms:failed:" + id,
      );
  } else {
    // Finish old held messages under their original policy.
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
    await tx.insert(events).values({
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
  // The worker persists sendingAt immediately before the first provider call.
  // A precharged record interrupted earlier was never submitted.
  const unsent = await tx
    .select({ id: records.id })
    .from(records)
    .where(
      and(
        eq(records.taskId, job.task),
        eq(records.inFlight, true),
        sql`${records.sendingAt} is null`,
        prepaidRecord,
      ),
    );
  for (const item of unsent) {
    const result = await settleRecord(tx, item.id, {
      outcome: "failed",
      rejectedBeforeAcceptance: true,
      reason: "Interrupted before submission",
    });
    if (result !== "settled") throw Error("Could not refund unsent SMS");
  }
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
