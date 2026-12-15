import {
  connections,
  db,
  details,
  messageRecordsTable,
  productsTable,
  usersTable,
} from "@workspace/db";
import { and, eq, gte } from "drizzle-orm";
import { open } from "./vault";
import { gatewaySchema } from "@workspace/api-zod/studio";
import { logger } from "./logger";
import { queryMessagesOverSmpp } from "./smpp-client";
import { fetchLaafficReports } from "./laaffic-reports";
import {
  chargeDeliveredRecords,
  refreshTaskCounters,
} from "./delivery-charging";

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

    const changedTaskIds: number[] = [];
    const deliveredRecordIds: number[] = [];

    for (const group of groups.values()) {
      const first = group[0];
      let reports;
      try {
        const secret = first.connection ? open(first.connection.secret) : null;
        const appId = secret?.app ?? first.appId;
        const apiKey = secret?.key ?? first.apiKey;
        const apiSecret = secret?.password ?? first.apiSecret;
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
              password: apiSecret,
              appId,
            },
            group.slice(0, 50).map((r) => ({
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
      const updates = group
        .map((row) => ({ row, report: reports.get(row.record.messageId) }))
        .filter(
          (
            item,
          ): item is {
            row: (typeof group)[number];
            report: NonNullable<typeof item.report>;
          } => Boolean(item.report),
        );

      for (const { row, report } of updates) {
        const [changed] = await db
          .update(messageRecordsTable)
          .set({
            sendResult: report.sendResult,
            finishedAt:
              report.sendResult === "delivered" ||
              report.sendResult === "failed"
                ? (report.deliveredAt ?? new Date())
                : null,
            deliveredAt: report.deliveredAt,
            failReason: report.failReason,
          })
          .where(
            and(
              eq(messageRecordsTable.id, row.record.id),
              eq(messageRecordsTable.sendResult, "submitted"),
            ),
          )
          .returning({ id: messageRecordsTable.id });
        if (!changed) continue;
        changedTaskIds.push(row.record.taskId);
        if (report.sendResult === "delivered") {
          deliveredRecordIds.push(row.record.id);
        }
      }
    }

    if (changedTaskIds.length > 0) {
      try {
        await chargeDeliveredRecords(deliveredRecordIds);
        await refreshTaskCounters(changedTaskIds);
        logger.info(
          { updated: changedTaskIds.length },
          "Delivery reports refreshed",
        );
      } catch (err) {
        logger.error(
          { err, recordIds: deliveredRecordIds },
          "Failed to charge delivered records",
        );
      }
    }
  } catch (err) {
    logger.warn({ err }, "Delivery report polling failed");
  } finally {
    running = false;
  }
}

let pollerInterval: ReturnType<typeof setInterval> | null = null;
let pollerTimeout: ReturnType<typeof setTimeout> | null = null;

export function startDeliveryReportPoller() {
  pollerTimeout = setTimeout(() => {
    void pollDeliveryReports();
  }, 10_000);

  pollerInterval = setInterval(() => {
    void pollDeliveryReports();
  }, POLL_INTERVAL_MS);
}

export function stopDeliveryReportPoller() {
  if (pollerTimeout) clearTimeout(pollerTimeout);
  if (pollerInterval) clearInterval(pollerInterval);
}
