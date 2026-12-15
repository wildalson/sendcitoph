import {
  pgTable,
  integer,
  text,
  timestamp,
  boolean,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { productsTable } from "./products";
import { tasksTable } from "./tasks";

// Customer-side integration credentials; never reuse a supplier's credentials.
export const a2pAccounts = pgTable("a2p_accounts", {
  owner: integer("owner")
    .primaryKey()
    .references(() => usersTable.id, { onDelete: "cascade" }),
  product: integer("product")
    .notNull()
    .references(() => productsTable.id, { onDelete: "cascade" }),
  systemId: text("system_id").notNull().unique(),
  httpHash: text("http_hash").notNull(),
  smppHash: text("smpp_hash").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  allowedIps: text("allowed_ips").notNull().default(""),
  tps: integer("tps").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
export const a2pRequests = pgTable(
  "a2p_requests",
  {
    id: text("id").primaryKey(),
    owner: integer("owner")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    task: integer("task")
      .notNull()
      .unique()
      .references(() => tasksTable.id, { onDelete: "cascade" }),
    requestKey: text("request_key"),
    fingerprint: text("fingerprint").notNull(),
    protocol: text("protocol").notNull(),
    receiptMode: integer("receipt_mode").notNull().default(0),
    receiptSentAt: timestamp("receipt_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex("a2p_owner_request_key").on(t.owner, t.requestKey),
    index("a2p_owner_created").on(t.owner, t.createdAt),
  ],
);
