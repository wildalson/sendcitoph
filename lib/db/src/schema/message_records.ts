import {
  pgTable,
  serial,
  integer,
  boolean,
  text,
  numeric,
  timestamp,
  index,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";
import { tasksTable } from "./tasks";
import { productsTable } from "./products";

export const messageRecordsTable = pgTable(
  "message_records",
  {
    id: serial("id").primaryKey(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasksTable.id),
    productId: integer("product_id")
      .notNull()
      .references(() => productsTable.id),
    recipient: text("recipient").notNull(),
    sendResult: text("send_result", {
      enum: ["accepted", "submitted", "delivered", "failed", "simulated", "unknown"],
    })
      .notNull()
      .default("submitted"),
    failReason: text("fail_reason"),
    deliveredAt: timestamp("delivered_at"),
    sendingAt: timestamp("sending_at"),
    finishedAt: timestamp("finished_at"),
    operator: text("operator"),
    mnc: text("mnc"),
    deliveryLatency: integer("delivery_latency"),
    attemptId: text("attempt_id").unique(),
    inFlight: boolean("in_flight").notNull().default(false),
    held: numeric("held", { precision: 18, scale: 6 }).notNull().default("0"),
    segments: integer("segments").notNull().default(1),
    nextPollAt: timestamp("next_poll_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    cost: numeric("cost", { precision: 18, scale: 6 })
      .notNull()
      .default("0.250000"),
    messageId: text("message_id").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("records_due_poll").on(t.sendResult, t.nextPollAt, t.id),
    index("records_provider_id").on(t.messageId),
    index("idx_message_records_product_id").on(t.productId),
    index("idx_message_records_task_id").on(t.taskId),
    index("idx_message_records_send_result").on(t.sendResult),
    index("idx_message_records_created_at").on(t.createdAt),
  ],
);

export const insertMessageRecordSchema = createInsertSchema(
  messageRecordsTable,
).omit({ id: true, createdAt: true });
export type InsertMessageRecord = z.infer<typeof insertMessageRecordSchema>;
export type MessageRecord = typeof messageRecordsTable.$inferSelect;
