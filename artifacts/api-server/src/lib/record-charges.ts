import { billingRecordsTable, messageRecordsTable } from "@workspace/db";
import { sql } from "drizzle-orm";
import { prepaidRecord } from "./delivery-charging";

// New debits cover the entire send. Each recipient carries its exact share,
// zeroed on refund. Older entries are linked to individual delivery receipts.
export const cost = sql<string>`case when ${prepaidRecord} then ${messageRecordsTable.cost}
  else coalesce((select b.amount from ${billingRecordsTable} b where b.message_record_id=${messageRecordsTable.id}),0) end`;
export const billed = sql<number>`case when ${prepaidRecord} then
  case when ${messageRecordsTable.cost}>0 then ${messageRecordsTable.segments} else 0 end
  else coalesce((select b.message_count from ${billingRecordsTable} b where b.message_record_id=${messageRecordsTable.id}),0) end`;
