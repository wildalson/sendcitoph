// The downloadable contract is limited to customer messaging. Do not include
// portal sessions, assigned credentials, or upstream provider configuration.
export const messagePath = "/api/v1/messages";
export const statusPath = messagePath + "/{messageId}";
export const receipt = {
  messageId: "c4ab575c-e547-42eb-8efa-bd9215623540",
  duplicate: false,
  status: "accepted",
};
export const statusExample = {
  messageId: receipt.messageId,
  status: "queued",
  createdAt: "2026-12-17T04:23:10.000Z",
  deliveredAt: null,
  recipient: null,
};
export const statuses = {
  queued: "Waiting for dispatch.|等待发送。",
  processing: "Submission is in progress.|正在提交。",
  accepted: "The SMPP gateway accepted the message. This is final and does not confirm handset delivery.|SMPP 网关已受理，提交成功。此为最终状态，未确认终端送达。",
  submitted:
    "The provider accepted the SMS. Awaiting a delivery receipt.|供应商已接收，等待送达回执。",
  delivered: "Delivery confirmed. No additional charge.|已送达，不再扣费。",
  failed:
    "Delivery failed or the send was cancelled. The charge is reversed.|发送失败或已取消，费用已退回。",
  unknown:
    "Ask the administrator to reconcile the attempt before resending. The charge remains pending review.|请先联系管理员核查，再决定是否重发。核查期间保留扣款。",
  simulated:
    "Historical or sandbox record. No delivery or charge.|历史模拟记录或沙盒记录，不发送、不扣费。",
};
export const errors = {
  400: "Check JSON and the Idempotency-Key header.|检查 JSON 和 Idempotency-Key 请求头。",
  401: "Check the API key, secret and Bearer format. Use the current secret after rotation.|检查密钥、密文和 Bearer 格式。轮换后请更新密文。",
  402: "Check available credit and the SMS rate with your administrator.|联系管理员检查可用余额和短信费率。",
  403: "Check the application's protocol, active status, IP list and permissions.|检查应用协议、启用状态、IP 白名单和权限。",
  404: "Check the message ID and use the application that submitted it.|检查消息 ID 并使用原提交应用。",
  409: "This key already identifies another message. Check the original before creating a new request.|该键已用于其他消息，请先核对原消息。",
  413: "Reduce the JSON body to a single message under 1 MB.|将 JSON 请求体缩小至 1 MB 以内，每次只提交一条短信。",
  422: "Check the number, consent, content length, approved sender and available route.|检查号码、授权、内容长度、签名审批和可用线路。",
  429: "Slow down and retry with the same key after the queue or rate limit clears.|降低频率，等队列或限流解除后用原键重试。",
  503: "The integration is disabled or unavailable. Check availability before retrying with the same key.|接口未启用或暂不可用。确认恢复后使用原键重试。",
};
const uuid = { type: "string", format: "uuid" };
const result = (description: string, schema: object, example?: object) => ({
  description,
  content: { "application/json": { schema, example } },
});
const errorResponses = (codes: (keyof typeof errors)[]) =>
  Object.fromEntries(
    codes.map((code) => [
      code,
      result(errors[code].split("|")[0], {
        type: "object",
        required: ["error"],
        properties: { error: { type: "string" } },
      }),
    ]),
  );
const accepted = {
  type: "object",
  required: Object.keys(receipt),
  properties: {
    messageId: uuid,
    duplicate: { type: "boolean" },
    status: { type: "string", enum: ["accepted"] },
  },
};
export function messagingSpec(origin: string) {
  return {
    openapi: "3.0.3",
    info: {
      title: "SendcitoPH SMS API",
      version: "1.0.0",
      description:
        "Live submissions debit the account immediately. Failed sends are refunded. Poll for delivery status with the same application.",
    },
    servers: [{ url: origin }],
    components: {
      securitySchemes: {
        application: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "API_KEY.API_SECRET",
          description: "Use credentials issued for your HTTP application.",
        },
      },
    },
    security: [{ application: [] }],
    paths: {
      [messagePath]: {
        post: {
          operationId: "sendMessage",
          summary: "Send one authorized SMS",
          parameters: [
            {
              in: "header",
              name: "Idempotency-Key",
              required: true,
              description:
                "Use a unique key per message. Reuse it with the same payload on retry.",
              schema: { type: "string", pattern: "^[a-zA-Z0-9_.:-]{1,128}$" },
            },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["to", "text", "consent"],
                  properties: {
                    to: {
                      type: "string",
                      description:
                        "One mobile number. Use international format including country code.",
                    },
                    text: {
                      type: "string",
                      minLength: 1,
                      maxLength: 160,
                      description:
                        "One complete segment, up to 160 GSM-7 units or 70 UTF-16 units. No unresolved placeholders.",
                    },
                    consent: {
                      type: "boolean",
                      enum: [true],
                      description: "The recipient has authorized this message.",
                    },
                    from: {
                      type: "string",
                      maxLength: 16,
                      description:
                        "Approved sender ID. Omit to use the assigned default.",
                    },
                  },
                },
              },
            },
          },
          responses: {
            202: result("Accepted for dispatch", accepted, receipt),
            200: result(
              "Previously accepted. No additional charge.",
              accepted,
              { ...receipt, duplicate: true },
            ),
            ...errorResponses([400, 401, 402, 403, 409, 413, 422, 429, 503]),
          },
        },
      },
      [statusPath]: {
        get: {
          operationId: "getMessage",
          summary: "Check delivery status",
          parameters: [
            { in: "path", name: "messageId", required: true, schema: uuid },
          ],
          responses: {
            200: result(
              "Current delivery state",
              {
                type: "object",
                required: Object.keys(statusExample),
                properties: {
                  messageId: uuid,
                  status: { type: "string", enum: Object.keys(statuses) },
                  createdAt: { type: "string", format: "date-time" },
                  deliveredAt: {
                    type: "string",
                    format: "date-time",
                    nullable: true,
                  },
                  recipient: { type: "string", nullable: true },
                },
              },
              statusExample,
            ),
            ...errorResponses([401, 403, 404, 429, 503]),
          },
        },
      },
    },
  };
}
