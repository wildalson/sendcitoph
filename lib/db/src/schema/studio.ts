import {
  pgTable,
  integer,
  text,
  jsonb,
  timestamp,
  serial,
  numeric,
  index,
  uniqueIndex,
  boolean,
} from "drizzle-orm/pg-core";
import { usersTable } from "./users";
import { tasksTable } from "./tasks";
import { messageRecordsTable } from "./message_records";
const owner = () =>
  integer("owner")
    .notNull()
    .references(() => usersTable.id, { onDelete: "cascade" });
export const studio = pgTable("studio", {
  owner: owner().primaryKey(),
  revision: integer().notNull(),
  data: jsonb().notNull(),
});
export const security = pgTable("security", {
  owner: owner().primaryKey(),
  totp: text(),
  google: text().unique(),
  recovery: text(),
  version: integer().notNull().default(0),
  minutes: integer().notNull().default(720),
  lastStep: integer().default(0),
});
export const connections = pgTable("connections", {
  id: text().primaryKey(),
  owner: owner(),
  data: jsonb().notNull(),
  secret: text().notNull(),
});
export const jobs = pgTable(
  "jobs",
  {
    id: text().primaryKey(),
    owner: owner(),
    task: integer()
      .notNull()
      .references(() => tasksTable.id, { onDelete: "cascade" }),
    data: jsonb().notNull(),
    unitRate: numeric("unit_rate", { precision: 10, scale: 6 }),
    unallocated: numeric("unallocated", { precision: 20, scale: 6 })
      .notNull()
      .default("0"),
    due: timestamp({ withTimezone: true }).notNull(),
    status: text().notNull(),
    error: text(),
  },
  (t) => [
    index("orbit_jobs_due").on(t.status, t.due),
    index("orbit_jobs_task").on(t.task),
  ],
);
export const details = pgTable("dispatch_details", {
  record: integer()
    .primaryKey()
    .references(() => messageRecordsTable.id, { onDelete: "cascade" }),
  gateway: text().notNull(),
  content: text().notNull(),
  sender: text().notNull(),
  estimate: text().notNull(),
});
export const archives = pgTable(
  "archives",
  {
    id: serial().primaryKey(),
    owner: owner(),
    kind: text().notNull(),
    name: text().notNull(),
    created: timestamp({ withTimezone: true }).notNull().defaultNow(),
    payload: text().notNull(),
    digest: text().notNull(),
  },
  (t) => [index("orbit_archives_owner").on(t.owner, t.id)],
);
export const events = pgTable(
  "studio_events",
  {
    id: serial().primaryKey(),
    owner: owner(),
    created: timestamp({ withTimezone: true }).defaultNow(),
    action: text().notNull(),
  },
  (t) => [index("orbit_events_owner").on(t.owner, t.id)],
);

export const inboundMessages = pgTable(
  "inbound_messages",
  {
    id: serial().primaryKey(),
    owner: owner(),
    gateway: text().notNull(),
    providerId: text("provider_id"),
    phone: text().notNull(),
    body: text().notNull(),
    optOut: boolean("opt_out").notNull(),
    received: timestamp({ withTimezone: true }).notNull().defaultNow(),
    reviewed: timestamp({ withTimezone: true }),
  },
  (table) => [
    index("orbit_inbound_owner").on(table.owner, table.id),
    uniqueIndex("orbit_inbound_provider").on(table.gateway, table.providerId),
  ],
);

// Global outbound approvals, separate from client workspaces and backups.
export const gatewayIpAllowlist = pgTable("gateway_ip_allowlist", {
  id: serial().primaryKey(),
  destination: text().notNull().unique(),
  createdBy: integer("created_by").references(() => usersTable.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
