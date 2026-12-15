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
export const a2pAccounts = pgTable(
  "a2p_accounts",
  {
    owner: integer("owner")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    product: integer("product")
      .notNull()
      .references(() => productsTable.id, { onDelete: "cascade" }),
    systemId: text("system_id").primaryKey(),
    name: text("name").notNull().default("Legacy integration"),
    accountType: text("account_type").notNull().default("BOTH"),
    productType: text("product_type").notNull().default("SMS"),
    httpHash: text("http_hash").notNull(),
    smppHash: text("smpp_hash").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    allowedIps: text("allowed_ips").notNull().default(""),
    tps: integer("tps").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index("a2p_accounts_owner").on(t.owner)],
);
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
    appId: text("app_id"),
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
    uniqueIndex("a2p_app_request_key").on(t.appId, t.requestKey),
    index("a2p_owner_created").on(t.owner, t.createdAt),
  ],
);
