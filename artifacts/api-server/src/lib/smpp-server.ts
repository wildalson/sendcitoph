import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { type Socket } from "node:net";
import { and, eq, isNull, inArray, gt } from "drizzle-orm";
import { a2pRequests, db, messageRecordsTable, details } from "@workspace/db";
import {
  authenticateIntegration,
  authorizeIntegrationHash,
  messageStatus,
} from "../routes/a2p";
import { queueA2p } from "../routes/studio";
import { A2pError, integrationEnabled } from "./a2p-policy";
import { logger } from "./logger";
const smpp = createRequire(import.meta.url)("smpp") as any;
const state = (status: string) =>
  ({
    queued: 1,
    processing: 1,
    submitted: 1,
    accepted: 6, // ACCEPTD, distinct from a handset delivery report
    delivered: 2,
    failed: 5,
    unknown: 7,
    simulated: 7,
  })[status] ?? 7;
const date = (d: Date) => d.toISOString().replace(/[-:T]/g, "").slice(2, 12);

// The listener is opt-in, TLS-only, and requires static client IP allowlisting.
export async function startSmppServer(onError: (error: Error) => void) {
  const port = Number(process.env.ORBIT_SMPP_PORT);
  if (!integrationEnabled() || !process.env.ORBIT_SMPP_PORT)
    return async () => {};
  if (
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !process.env.ORBIT_SMPP_TLS_KEY ||
    !process.env.ORBIT_SMPP_TLS_CERT
  )
    throw new Error("SMPP requires a valid port and TLS certificate/key");
  const owners = new Set<string>();
  const sockets = new Set<Socket>();
  const pending = new Set<Promise<void>>();
  let stopping = false;
  function track(operation: () => Promise<void>) {
    const work = operation();
    pending.add(work);
    void work.then(
      () => pending.delete(work),
      () => {
        pending.delete(work);
        logger.error("SMPP session operation failed");
      },
    );
  }
  const server = smpp.createServer(
    {
      key: readFileSync(process.env.ORBIT_SMPP_TLS_KEY),
      cert: readFileSync(process.env.ORBIT_SMPP_TLS_CERT),
      minVersion: "TLSv1.2",
      debug: false,
    },
    (session: any) => {
      let bound:
          | Awaited<ReturnType<typeof authenticateIntegration>>
          | undefined,
        busy = false,
        polling = false,
        receiver = false,
        closed = false;
      const ip = String(session.remoteAddress ?? "");
      session.on("error", () => session.close());
      if (stopping || server.sessions.length > 100) {
        session.close();
        return;
      }
      const disconnect = () => {
        closed = true;
        clearInterval(timer);
        if (bound) owners.delete(bound.systemId);
      };
      session.on("close", disconnect);
      session.socket.setTimeout(75000, () => session.close());
      const bindDeadline = setTimeout(() => {
        if (!bound) session.close();
      }, 10000);
      session.on("close", () => clearTimeout(bindDeadline));
      const answer = (
        pdu: any,
        status = 0,
        extra: Record<string, unknown> = {},
      ) => {
        if (!closed)
          session.send(pdu.response({ command_status: status, ...extra }));
      };
      const check = async () => {
        if (!bound) throw new A2pError(401, "Bind required");
        return authorizeIntegrationHash(bound.systemId, bound.hash, "SMPP", ip);
      };
      const pollReceipts = async () => {
        if (!bound || !receiver || polling || closed) return;
        polling = true;
        try {
          await check();
          const rows = await db
            .select({
              request: a2pRequests,
              record: messageRecordsTable,
              sender: details.sender,
            })
            .from(a2pRequests)
            .innerJoin(
              messageRecordsTable,
              eq(messageRecordsTable.taskId, a2pRequests.task),
            )
            .leftJoin(details, eq(details.record, messageRecordsTable.id))
            .where(
              and(
                eq(a2pRequests.owner, bound.owner),
                eq(a2pRequests.appId, bound.systemId),
                eq(a2pRequests.protocol, "SMPP"),
                gt(a2pRequests.receiptMode, 0),
                isNull(a2pRequests.receiptSentAt),
                inArray(messageRecordsTable.sendResult, [
                  "delivered",
                  "failed",
                ]),
              ),
            )
            .limit(10);
          for (const { request, record, sender } of rows) {
            if (closed) break;
            if (
              request.receiptMode === 2 &&
              record.sendResult === "delivered"
            ) {
              await db
                .update(a2pRequests)
                .set({ receiptSentAt: new Date() })
                .where(eq(a2pRequests.id, request.id));
              continue;
            }
            const delivered = record.sendResult === "delivered";
            const ack = await new Promise<boolean>((resolve) => {
              const timeout = setTimeout(() => {
                session.close();
                resolve(false);
              }, 15000);
              try {
                session.deliver_sm(
                  {
                    source_addr: record.recipient.replace(/^\+/, ""),
                    source_addr_ton: 1,
                    source_addr_npi: 1,
                    destination_addr: sender ?? "",
                    dest_addr_ton: sender && /^[+\d]+$/.test(sender) ? 1 : 5,
                    dest_addr_npi: sender && /^[+\d]+$/.test(sender) ? 1 : 0,
                    esm_class: 4,
                    receipted_message_id: request.id,
                    message_state: state(record.sendResult),
                    short_message: `id:${request.id} sub:001 dlvrd:${delivered ? "001" : "000"} submit date:${date(request.createdAt)} done date:${date(record.deliveredAt ?? new Date())} stat:${delivered ? "DELIVRD" : "UNDELIV"} err:${delivered ? "000" : "001"} text:`,
                  },
                  (pdu: any) => {
                    clearTimeout(timeout);
                    resolve(pdu.command_status === 0);
                  },
                );
              } catch {
                clearTimeout(timeout);
                resolve(false);
              }
            });
            if (!ack) break;
            await db
              .update(a2pRequests)
              .set({ receiptSentAt: new Date() })
              .where(eq(a2pRequests.id, request.id));
          }
        } catch {
          session.close();
        } finally {
          polling = false;
        }
      };
      const timer = setInterval(() => {
        if (!stopping && bound && receiver && !polling && !closed)
          track(pollReceipts);
      }, 3000);
      const handleRequest = async (pdu: any) => {
        if (pdu.isResponse()) return;
        if (pdu.command === "unbind") {
          answer(pdu);
          session.close();
          return;
        }
        if (pdu.command === "enquire_link") {
          answer(pdu, bound ? 0 : smpp.ESME_RINVBNDSTS);
          return;
        }
        if (stopping) {
          answer(pdu, smpp.ESME_RSYSERR);
          return;
        }
        if (busy) {
          answer(pdu, smpp.ESME_RTHROTTLED);
          return;
        }
        busy = true;
        try {
          if (
            pdu.command === "bind_transceiver" ||
            pdu.command === "bind_transmitter"
          ) {
            if (bound) {
              answer(pdu, smpp.ESME_RALYBND);
              return;
            }
            if (pdu.interface_version !== 0x34) {
              answer(pdu, smpp.ESME_RBINDFAIL);
              session.close();
              return;
            }
            const auth = await authenticateIntegration(
              String(pdu.system_id),
              String(pdu.password),
              "SMPP",
              ip,
            );
            if (closed) return;
            if (owners.has(auth.systemId)) {
              answer(pdu, smpp.ESME_RALYBND);
              session.close();
              return;
            }
            owners.add(auth.systemId);
            bound = auth;
            receiver = pdu.command === "bind_transceiver";
            clearTimeout(bindDeadline);
            answer(pdu, 0, { system_id: "SendcitoPH" });
            return;
          }
          if (!bound) {
            answer(pdu, smpp.ESME_RINVBNDSTS);
            return;
          }
          const auth = await check();
          if (pdu.command === "submit_sm") {
            const message = pdu.short_message?.message;
            // Only operator-assigned sender IDs. No multipart/binary or scheduled sends.
            if (
              pdu.esm_class ||
              pdu.message_payload ||
              pdu.sar_msg_ref_num !== undefined ||
              pdu.schedule_delivery_time ||
              pdu.validity_period ||
              ![0, 1, 3, 8].includes(pdu.data_coding) ||
              typeof message !== "string" ||
              ![0, 1, 2].includes(pdu.registered_delivery) ||
              (!receiver && pdu.registered_delivery)
            ) {
              answer(pdu, smpp.ESME_RSUBMITFAIL);
              return;
            }
            const result = await queueA2p(
              auth.owner,
              auth.systemId,
              auth.hash,
              "SMPP",
              ip,
              pdu.destination_addr,
              message,
              null,
              pdu.registered_delivery,
              String(pdu.source_addr ?? ""),
            );
            answer(pdu, 0, { message_id: result.messageId });
            return;
          }
          if (pdu.command === "query_sm") {
            const result = await messageStatus(
              auth.owner,
              String(pdu.message_id),
              auth.systemId,
            );
            answer(pdu, 0, {
              message_id: result.messageId,
              final_date: result.deliveredAt ? result.deliveredAt : "",
              message_state: state(result.status),
              error_code: result.status === "failed" ? 1 : 0,
            });
            return;
          }
          answer(pdu, smpp.ESME_RINVCMDID);
        } catch (e) {
          if (pdu.command.startsWith("bind_")) {
            answer(pdu, smpp.ESME_RBINDFAIL);
            session.close();
          } else
            answer(
              pdu,
              e instanceof A2pError
                ? e.status === 429
                  ? smpp.ESME_RTHROTTLED
                  : e.status === 404
                    ? smpp.ESME_RINVMSGID
                    : e.status === 422
                      ? smpp.ESME_RSUBMITFAIL
                      : smpp.ESME_RSYSERR
                : smpp.ESME_RSYSERR,
            );
        } finally {
          busy = false;
        }
      };
      session.on("pdu", (pdu: any) => track(() => handleRequest(pdu)));
    },
  );
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, process.env.ORBIT_SMPP_HOST || "127.0.0.1", () => {
      server.off("error", reject);
      server.on("error", onError);
      resolve();
    });
  });
  logger.info({ port }, "TLS SMPP listener ready");
  return async () => {
    stopping = true;
    const closed = new Promise<void>((resolve) => server.close(resolve));
    await Promise.allSettled(pending);
    for (const session of [...server.sessions]) session.close();
    // Give authenticated sessions time to flush responses while still closing
    // sockets that never completed the TLS handshake.
    const disconnectTimer = setTimeout(() => {
      for (const socket of sockets) socket.destroy();
    }, 4_000);
    await closed;
    clearTimeout(disconnectTimer);
  };
}
