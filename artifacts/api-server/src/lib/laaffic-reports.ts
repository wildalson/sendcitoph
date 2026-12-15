import crypto from "node:crypto";

type LaafficCredentials = {
  appId: string | null;
  apiKey: string | null;
  apiSecret: string | null;
};

type SendMessageInput = {
  recipient: string;
  content: string;
  senderId?: string;
};

export type LaafficSendResult = {
  recipient: string;
  status: "submitted" | "failed" | "unknown";
  messageId: string;
  error?: string;
};

type LaafficSendResponse = {
  status?: unknown;
  array?: { number?: unknown; msgId?: unknown }[];
};

type LaafficReportResponse = {
  status?: unknown;
  array?: { msgId?: unknown; status?: unknown; receiveTime?: unknown }[];
};

export type NormalizedReport = {
  messageId: string;
  sendResult: "submitted" | "delivered" | "failed";
  deliveredAt: Date | null;
  failReason: string | null;
};

const BASE_URL = "https://api.laaffic.com/v3/";
const REQUEST_TIMEOUT_MS = 20_000;

function createAuthHeaders(apiKey: string, apiSecret: string) {
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const sign = crypto
    .createHash("md5")
    .update(`${apiKey}${apiSecret}${timestamp}`)
    .digest("hex");

  return {
    "Content-Type": "application/json;charset=UTF-8",
    "Api-Key": apiKey,
    Timestamp: timestamp,
    Sign: sign,
  };
}

function normalizeMessageId(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return String(value);
  }
  if (typeof value === "string") return value.trim();
  return "";
}

function normalizeNumber(value: unknown): string {
  return typeof value === "string"
    ? value.trim().replace(/^\+/, "")
    : Number.isSafeInteger(value)
      ? String(value)
      : "";
}

function mapReportStatus(
  status: unknown,
): NormalizedReport["sendResult"] | null {
  if (typeof status !== "string" && typeof status !== "number") return null;
  const value = String(status).trim();
  if (value === "0") return "delivered";
  if (value === "-1") return "submitted";
  // Ignore malformed or unexpected textual statuses. Do not settle the
  // customer's balance based on a payload we cannot interpret.
  return /^-?[1-9][0-9]*$/.test(value) ? "failed" : null;
}

export async function sendMessagesOverLaafficHttp(
  credentials: LaafficCredentials,
  messages: SendMessageInput[],
): Promise<LaafficSendResult[]> {
  const { appId, apiKey, apiSecret } = credentials;
  if (!appId || !apiKey || !apiSecret) {
    return messages.map(({ recipient }) => ({
      recipient,
      status: "failed",
      messageId: "",
      error: "Missing Laaffic HTTP credentials",
    }));
  }

  const results: LaafficSendResult[] = [];
  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  for (const message of messages) {
    const { recipient, content, senderId } = message;
    if (signal.aborted) {
      results.push({
        recipient,
        status: "failed",
        messageId: "",
        error: "Laaffic submission was not attempted",
      });
      continue;
    }
    try {
      // Each recipient gets its own payload and provider message ID. Never
      // batch personalized content or different sender IDs into one request.
      const response = await fetch(new URL("sendSms", BASE_URL), {
        signal,
        redirect: "error",
        method: "POST",
        headers: createAuthHeaders(apiKey, apiSecret),
        body: JSON.stringify({
          appId,
          senderId: senderId || undefined,
          numbers: recipient,
          content,
        }),
      });

      if ([401, 403, 429].includes(response.status)) {
        results.push({
          recipient,
          status: "failed",
          messageId: "",
          error: `Laaffic HTTP send failed with status ${response.status}`,
        });
        continue;
      }
      if (!response.ok) throw new Error("Unexpected Laaffic HTTP status");

      const data = (await response.json()) as LaafficSendResponse;
      if (
        (data.status !== "0" && data.status !== 0) ||
        !Array.isArray(data.array)
      ) {
        throw new Error("Unrecognized Laaffic submission response");
      }
      const returned = data.array.filter(
        (item) => normalizeNumber(item?.number) === normalizeNumber(recipient),
      );
      const messageId =
        returned.length === 1 ? normalizeMessageId(returned[0]?.msgId) : "";
      if (!messageId)
        throw new Error("Laaffic did not return a unique provider message ID");

      results.push({ recipient, status: "submitted", messageId });
    } catch {
      results.push({
        recipient,
        status: "unknown",
        messageId: "",
        error:
          "Laaffic submission outcome is unknown. Check with the provider before retrying.",
      });
    }
  }
  return results;
}

export async function fetchLaafficReports(
  credentials: LaafficCredentials,
  messageIds: string[],
): Promise<Map<string, NormalizedReport>> {
  const { appId, apiKey, apiSecret } = credentials;
  const uniqueMessageIds = Array.from(new Set(messageIds.filter(Boolean)));
  const reports = new Map<string, NormalizedReport>();
  if (!uniqueMessageIds.length || !appId || !apiKey || !apiSecret)
    return reports;

  const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  for (let start = 0; start < uniqueMessageIds.length; start += 200) {
    if (signal.aborted) break;
    const batch = uniqueMessageIds.slice(start, start + 200);
    const expected = new Set(batch);
    const url = new URL("getReport", BASE_URL);
    url.searchParams.set("appId", appId);
    url.searchParams.set("msgIds", batch.join(","));

    try {
      const response = await fetch(url, {
        signal,
        redirect: "error",
        method: "GET",
        headers: createAuthHeaders(apiKey, apiSecret),
      });
      if (!response.ok) continue;

      const data = (await response.json()) as LaafficReportResponse;
      if (!Array.isArray(data.array)) continue;
      if (data.status !== undefined && data.status !== "0" && data.status !== 0)
        continue;

      const duplicates = new Set<string>();
      for (const report of data.array) {
        const messageId = normalizeMessageId(report?.msgId);
        if (!expected.has(messageId) || duplicates.has(messageId)) continue;
        if (reports.has(messageId)) {
          reports.delete(messageId);
          duplicates.add(messageId);
          continue;
        }
        const sendResult = mapReportStatus(report?.status);
        if (!sendResult) continue;
        const received =
          typeof report?.receiveTime === "string"
            ? new Date(report.receiveTime)
            : null;
        reports.set(messageId, {
          messageId,
          sendResult,
          deliveredAt:
            sendResult === "delivered" &&
            received &&
            Number.isFinite(received.getTime())
              ? received
              : null,
          failReason:
            sendResult === "failed" ? "Laaffic delivery report failed" : null,
        });
      }
    } catch {
      // A failed poll must not overwrite any local status. Keep earlier batches.
    }
  }
  return reports;
}
