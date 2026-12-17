import type { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import {
  connectionFailure,
  useSmppTls,
  gatewayLookup,
  gatewayTls,
  requirePublicHost,
} from "./gateway-network";
import { measure } from "@workspace/api-zod/studio";

type SmppCredentials = {
  id?: string;
  host: string;
  port: number;
  systemId: string;
  password: string;
  appId?: string | null;
  smppTls?: boolean;
};

type SubmitMessageInput = {
  recipient: string;
  content: string;
  senderId: string;
};

type QueryMessageInput = {
  messageId: string;
  senderId: string;
};

type SubmitMessageResult = {
  recipient: string;
  status: "submitted" | "failed" | "unknown";
  messageId: string;
  error?: string;
};

export type QueryMessageResult = {
  messageId: string;
  sendResult: "submitted" | "delivered" | "failed";
  deliveredAt: Date | null;
  failReason: string | null;
  messageState: number;
};

type SmppResponse = {
  command_status?: number;
  message_id?: string;
  message_state?: number;
  final_date?: string | Date;
};

type SmppCommand = (
  options: Record<string, string | number>,
  response: (reply: SmppResponse) => void,
  sent?: (reply: SmppResponse) => void,
  failed?: (reply: SmppResponse, error?: Error) => void,
) => boolean;

interface SmppSession extends EventEmitter {
  bind_transceiver: SmppCommand;
  submit_sm: SmppCommand;
  query_sm: SmppCommand;
  unbind: SmppCommand;
  destroy(): void;
}

const require = createRequire(import.meta.url);
const smpp = require("smpp") as {
  connect(options: Record<string, unknown>): SmppSession;
};

const CONNECT_TIMEOUT_MS = 10_000;
const BIND_TIMEOUT_MS = 5_000;
const SUBMIT_TIMEOUT_MS = 15_000;
const QUERY_TIMEOUT_MS = 4_000;
const QUERY_SESSION_TIMEOUT_MS = 30_000;

function waitForSession<T>(
  session: SmppSession,
  start: (resolve: (value: T) => void, reject: (error: Error) => void) => void,
  timeoutMs: number,
  operation: string,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      session.removeListener("error", fail);
      session.removeListener("close", closed);
    };
    const succeed = (value: T) => {
      cleanup();
      resolve(value);
    };
    const fail = (error: Error) => {
      cleanup();
      reject(error);
    };
    const closed = () =>
      fail(new Error(`SMPP session closed during ${operation}`));
    const timer = setTimeout(
      () =>
        fail(
          Object.assign(new Error(`SMPP ${operation} timed out`), {
            code: "ETIMEOUT",
          }),
        ),
      timeoutMs,
    );

    session.once("error", fail);
    session.once("close", closed);
    try {
      start(succeed, fail);
    } catch {
      fail(new Error(`SMPP ${operation} failed`));
    }
  });
}

async function connect(
  credentials: SmppCredentials,
  tls: boolean,
): Promise<SmppSession> {
  const host = credentials.host.replace(/^\[|\]$/g, "");
  requirePublicHost(host);
  const session = smpp.connect({
    host,
    port: credentials.port,
    tls,
    ...(tls ? gatewayTls : { lookup: gatewayLookup }),
    ...(tls && !isIP(host) ? { servername: host } : {}),
    connectTimeout: CONNECT_TIMEOUT_MS,
  });
  // Preserve an error listener during handoffs between commands and cleanup.
  session.on("error", () => {});
  let tcpConnected = false;
  const onConnect = () => {
    tcpConnected = true;
  };
  session.once("connect", onConnect);
  const event = tls ? "secureConnect" : "connect";
  let onConnected: () => void = () => {};
  try {
    return await waitForSession<SmppSession>(
      session,
      (resolve) => {
        onConnected = () => resolve(session);
        session.once(event, onConnected);
      },
      CONNECT_TIMEOUT_MS,
      "connect",
    );
  } catch (error) {
    // The library's timeout ends at TCP connect and does not cover TLS handshake.
    session.destroy();
    throw new SessionFailure(connectionFailure(error, tls && tcpConnected));
  } finally {
    session.removeListener("connect", onConnect);
    session.removeListener(event, onConnected);
  }
}

// Only locally constructed explanations may be returned to the caller.
class SessionFailure extends Error {}
class BindRejected extends SessionFailure {}

function rejection(operation: "login" | "message", status?: number) {
  const detail = Number.isInteger(status) ? ` (SMPP status ${status})` : "";
  return `The gateway rejected the ${operation}${detail}.`;
}

async function bindTransceiver(
  session: SmppSession,
  credentials: SmppCredentials,
): Promise<void> {
  const response = await waitForSession<SmppResponse>(
    session,
    (resolve, reject) => {
      session.bind_transceiver(
        {
          system_id: credentials.systemId,
          password: credentials.password,
          system_type: credentials.appId ?? "",
        },
        resolve,
        undefined,
        () => reject(new Error("SMPP bind could not be sent")),
      );
    },
    BIND_TIMEOUT_MS,
    "bind",
  );
  if (response.command_status !== 0)
    throw new BindRejected(rejection("login", response.command_status));
}

// Only move to another server before any submit_sm is sent. The same
// endpoint list and transport are used for delivery queries.
async function openBoundSession(
  credentials: SmppCredentials,
): Promise<SmppSession> {
  let lastFailure = new SessionFailure("Could not connect to the SMS gateway.");
  // Select the same transport for every host, including failover.
  const tls = useSmppTls(credentials);
  for (const address of credentials.host.split(",")) {
    let session: SmppSession | undefined;
    try {
      session = await connect({ ...credentials, host: address.trim() }, tls);
      await bindTransceiver(session, credentials);
      return session;
    } catch (error) {
      session?.destroy();
      // Explicit login rejection or throttling applies to the account.
      if (error instanceof BindRejected) throw error;
      if (session) {
        const timeout = (error as NodeJS.ErrnoException | null)?.code;
        lastFailure = new SessionFailure(
          timeout === "ETIMEOUT" || timeout === "ETIMEDOUT"
            ? "The gateway login (SMPP bind) timed out."
            : "The connection closed during gateway login (SMPP bind).",
        );
      } else {
        lastFailure =
          error instanceof SessionFailure
            ? error
            : new SessionFailure(connectionFailure(error, false));
      }
    }
  }
  throw lastFailure;
}

function failed(recipient: string, error: string): SubmitMessageResult {
  return { recipient, status: "failed", messageId: "", error };
}

function unknown(recipient: string): SubmitMessageResult {
  return {
    recipient,
    status: "unknown",
    messageId: "",
    error:
      "SMPP submission outcome is unknown. Check with the provider before retrying.",
  };
}

async function submitSm(
  session: SmppSession,
  input: SubmitMessageInput,
): Promise<SubmitMessageResult> {
  const info = measure(input.content);
  if (info.segments !== 1 || !input.content.trim()) {
    return failed(
      input.recipient,
      "SMPP requires a nonempty single-segment message",
    );
  }

  const response = await waitForSession<SmppResponse | null>(
    session,
    (resolve, reject) => {
      session.submit_sm(
        {
          source_addr: input.senderId,
          source_addr_ton: input.senderId ? 5 : 0,
          source_addr_npi: 0,
          destination_addr: input.recipient,
          dest_addr_ton: 1,
          dest_addr_npi: 1,
          registered_delivery: 0,
          short_message: input.content,
          data_coding: info.encoding === "GSM-7" ? 1 : 8,
        },
        resolve,
        undefined,
        (_reply, error) => {
          // The library reports a closed socket with no write error. A write
          // error can follow a partial send, so leave its outcome unknown.
          if (error) reject(new Error("SMPP submit write failed"));
          else resolve(null);
        },
      );
    },
    SUBMIT_TIMEOUT_MS,
    "submit",
  );
  if (!response)
    return failed(input.recipient, "SMPP session closed before submission");
  if (response.command_status === 0) {
    const messageId = response.message_id?.trim();
    return messageId
      ? { recipient: input.recipient, status: "submitted", messageId }
      : unknown(input.recipient);
  }
  if (typeof response.command_status === "number") {
    return failed(
      input.recipient,
      rejection("message", response.command_status),
    );
  }
  return unknown(input.recipient);
}

function mapMessageState(
  messageState: number,
): QueryMessageResult["sendResult"] | null {
  switch (messageState) {
    case 2:
      return "delivered";
    case 3:
    case 4:
    case 5:
    case 8:
      return "failed";
    case 1:
    case 6:
      return "submitted";
    default:
      return null;
  }
}

async function querySm(
  session: SmppSession,
  input: QueryMessageInput,
  timeoutMs: number,
): Promise<QueryMessageResult | null> {
  const response = await waitForSession<SmppResponse>(
    session,
    (resolve, reject) => {
      session.query_sm(
        {
          message_id: input.messageId,
          source_addr_ton: input.senderId ? 5 : 0,
          source_addr_npi: 0,
          source_addr: input.senderId,
        },
        resolve,
        undefined,
        () => reject(new Error("SMPP query could not be sent")),
      );
    },
    timeoutMs,
    "query",
  );
  if (
    response.command_status !== 0 ||
    typeof response.message_state !== "number"
  ) {
    return null;
  }
  if (response.message_id && response.message_id !== input.messageId)
    return null;
  const sendResult = mapMessageState(response.message_state);
  if (!sendResult) return null;
  const date = response.final_date ? new Date(response.final_date) : null;
  return {
    messageId: input.messageId,
    sendResult,
    deliveredAt:
      sendResult === "delivered"
        ? date && Number.isFinite(date.getTime())
          ? date
          : new Date()
        : null,
    failReason:
      sendResult === "failed"
        ? `SMPP message state ${response.message_state}`
        : null,
    messageState: response.message_state,
  };
}

// Wait briefly for the SMSC to release the bind. Cleanup cannot reverse a
// successful submit_sm_resp or cause a second submission.
async function releaseBind(session: SmppSession) {
  try {
    await waitForSession<SmppResponse>(
      session,
      (resolve, reject) => {
        session.unbind({}, resolve, undefined, () =>
          reject(Error("Unbind failed")),
        );
      },
      1000,
      "unbind",
    );
  } catch {
    // A closed connection or missing unbind_resp is safe to discard.
  } finally {
    session.destroy();
  }
}

export async function sendMessagesOverSmpp(
  credentials: SmppCredentials,
  messages: SubmitMessageInput[],
): Promise<SubmitMessageResult[]> {
  if (messages.length === 0) return [];
  let session: SmppSession | undefined;
  try {
    session = await openBoundSession(credentials);
    const results: SubmitMessageResult[] = [];
    for (const [index, message] of messages.entries()) {
      let result: SubmitMessageResult;
      try {
        result = await submitSm(session, message);
      } catch {
        result = unknown(message.recipient);
      }
      results.push(result);
      if (result.status === "unknown") {
        // Do not keep using a session after a missing submit response.
        for (const remaining of messages.slice(index + 1)) {
          results.push(
            failed(remaining.recipient, "SMPP submission was not attempted"),
          );
        }
        break;
      }
    }
    return results;
  } catch (error) {
    const reason =
      error instanceof SessionFailure
        ? error.message
        : "Could not connect to the SMS gateway.";
    return messages.map(({ recipient }) => failed(recipient, reason));
  } finally {
    if (session) await releaseBind(session);
  }
}

export async function queryMessagesOverSmpp(
  credentials: SmppCredentials,
  messages: QueryMessageInput[],
): Promise<Map<string, QueryMessageResult>> {
  const reports = new Map<string, QueryMessageResult>();
  if (messages.length === 0) return reports;
  const session = await openBoundSession(credentials);
  const deadline = Date.now() + QUERY_SESSION_TIMEOUT_MS;
  try {
    for (const message of messages) {
      const timeRemaining = deadline - Date.now();
      if (timeRemaining <= 0) break;
      try {
        const report = await querySm(
          session,
          message,
          Math.min(timeRemaining, QUERY_TIMEOUT_MS),
        );
        if (report) reports.set(message.messageId, report);
      } catch {
        // Keep the local status unchanged and close the timed-out session.
        break;
      }
    }
    return reports;
  } finally {
    session.destroy();
  }
}
