import {
  connections,
  db,
  details,
  messageRecordsTable,
  productsTable,
  usersTable,
} from "@workspace/db";
import { and, eq, gte, lte, inArray, sql } from "drizzle-orm";
import { open } from "./vault";
import { gatewaySchema } from "@workspace/api-zod/studio";
import { logger } from "./logger";
import { queryMessagesOverSmpp } from "./smpp-client";
import { fetchLaafficReports } from "./laaffic-reports";
import { settleRecord } from "./delivery-charging";

const POLL_INTERVAL_MS = 60_000;
const LOOKBACK_DAYS = 7;
let running = false;

export async function pollDeliveryReports() {
  if (running) return;
  running = true;

  try {
    if (process.env.ORBIT_SANDBOX_ONLY === "true") return;
    const lookback = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000);
    const rows = await db
      .select({
        record: messageRecordsTable,
        gateway: details.gateway,
        sender: details.sender,
        connection: connections,
        owner: usersTable.id,
        appId: usersTable.httpApiKey,
        apiKey: usersTable.smppSystemId,
        apiSecret: usersTable.smppPassword,
      })
      .from(messageRecordsTable)
      .leftJoin(details, eq(details.record, messageRecordsTable.id))
      .leftJoin(connections, eq(details.gateway, connections.id))
      .leftJoin(
        productsTable,
        eq(messageRecordsTable.productId, productsTable.id),
      )
      .leftJoin(usersTable, eq(productsTable.userId, usersTable.id))
      .where(
        and(
          eq(messageRecordsTable.sendResult, "submitted"),
          gte(messageRecordsTable.createdAt, lookback),
          eq(messageRecordsTable.inFlight, false),
          lte(messageRecordsTable.nextPollAt, new Date()),
          sql`(coalesce(${details.gateway},'account')='account' or ${connections.data}->>'protocol' in ('SMPP','Laaffic'))`,
          // A provider ID reused on one route cannot safely identify a recipient.
          sql`not exists (select 1 from message_records other join products op on op.id=other.product_id
            left join dispatch_details od on od.record=other.id
            where other.message_id=${messageRecordsTable.messageId} and other.id<>${messageRecordsTable.id}
              and op.user_id=${productsTable.userId} and coalesce(od.gateway,'account')=coalesce(${details.gateway},'account'))`,
        ),
      )
      .orderBy(messageRecordsTable.nextPollAt, messageRecordsTable.id)
      .limit(250);
    if (!rows.length) return;
    // Advance the cursor even when a supplier times out or credentials are invalid.
    await db
      .update(messageRecordsTable)
      .set({ nextPollAt: new Date(Date.now() + POLL_INTERVAL_MS) })
      .where(
        inArray(
          messageRecordsTable.id,
          rows.map((r) => r.record.id),
        ),
      );

    const groups = new Map<string, typeof rows>();
    for (const row of rows) {
      if (
        row.gateway &&
        row.gateway !== "account" &&
        (!row.connection ||
          row.connection.owner !== row.owner ||
          !["Laaffic", "SMPP"].includes(
            gatewaySchema.safeParse(row.connection.data).data?.protocol ?? "",
          ))
      )
        continue;
      const key = `${row.owner}:${row.gateway ?? "account"}`;
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }

    const batches = [...groups.values()].flatMap((group) =>
      Array.from({ length: Math.ceil(group.length / 50) }, (_, i) =>
        group.slice(i * 50, (i + 1) * 50),
      ),
    );
    // Keep different routes moving without opening concurrent binds to one SMSC.
    for (const group of batches) {
      const first = group[0];
      let reports;
      try {
        const secret = first.connection ? open(first.connection.secret) : null;
        const appId = first.connection ? secret?.app : first.appId;
        const apiKey = first.connection ? secret?.key : first.apiKey;
        const apiSecret = first.connection ? secret?.password : first.apiSecret;
        const gateway = first.connection
          ? gatewaySchema.parse(first.connection.data)
          : null;
        if (gateway?.protocol === "SMPP") {
          if (
            !apiKey ||
            !apiSecret ||
            !(process.env.ORBIT_GATEWAY_HOSTS || "")
              .split(",")
              .includes(`${gateway.host}:${gateway.port}`)
          )
            continue;
          reports = await queryMessagesOverSmpp(
            {
              host: gateway.host,
              port: gateway.port,
              systemId: apiKey,
              smppTls: gateway.smppTls,
              password: apiSecret,
              appId,
            },
            group.map((r) => ({
              messageId: r.record.messageId,
              senderId: r.sender ?? "",
            })),
          );
        } else {
          if (!appId || !apiKey || !apiSecret) continue;
          reports = await fetchLaafficReports(
            { appId, apiKey, apiSecret },
            group.map((r) => r.record.messageId),
          );
        }
      } catch {
        logger.warn(
          { gateway: first.gateway ?? "account", owner: first.owner },
          "Could not query delivery reports",
        );
        continue;
      }
      for (const row of group) {
        const report = reports.get(row.record.messageId);
        if (!report || report.sendResult === "submitted") continue;
        const outcome = report.sendResult;
        try {
          const result = await db.transaction((tx) =>
            settleRecord(tx, row.record.id, {
              outcome,
              at: report.deliveredAt,
              reason: report.failReason,
            }),
          );
          if (result === "unfunded")
            logger.warn(
              { record: row.record.id },
              "Unfunded legacy delivery requires review",
            );
        } catch {
          logger.error(
            { record: row.record.id },
            "Could not settle receipt. Will retry next poll.",
          );
        }
      }
    }
  } catch {
    logger.warn("Delivery report polling failed");
  } finally {
    running = false;
  }
}
