import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import {
  ArrowUpRight,
  Check,
  Copy,
  Download,
  KeyRound,
  Radio,
  Send,
  Search,
  CircleAlert,
  Languages,
} from "lucide-react";
import { can } from "@workspace/api-zod/permissions";
import { api, useText } from "@/pages/login";
import { useAuth } from "@/hooks/useAuth";
import { useLang } from "@/hooks/useLang";
import {
  errors,
  messagePath,
  messagingSpec,
  receipt,
  statusExample,
  statuses,
  statusPath,
} from "@/lib/messaging-api";

const origin = "https://" + window.location.host;
const json = (value: unknown) => JSON.stringify(value, null, 2);
const specLink =
  "data:application/json;charset=utf-8," +
  encodeURIComponent(json(messagingSpec(origin)));
const action =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border bg-card px-3.5 py-2.5 text-xs font-semibold hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";
const textStyle = "text-sm leading-6 text-muted-foreground";
const subhead = "mt-6 mb-2 font-semibold text-[15px]";
const split = "grid min-w-0 items-start gap-6 lg:grid-cols-2 lg:gap-9";
const column = "min-w-0 space-y-4";
const note =
  "rounded-lg bg-secondary/60 px-4 py-3 text-[13px] leading-5 text-secondary-foreground";

export function CodeSample({ title, code }: { title: string; code: string }) {
  const t = useText();
  const [state, set] = useState<"copy" | "ok" | "manual">("copy");
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      set("ok");
    } catch {
      set("manual");
    }
    window.setTimeout(() => set("copy"), 2400);
  }
  return (
    <div className="min-w-0 overflow-hidden rounded-xl bg-[#211b33] text-[#f5f2ff]">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-2 text-xs">
        <span className="font-medium text-[#dcd4ef]">{title}</span>
        <button
          type="button"
          onClick={copy}
          className="inline-flex items-center gap-1.5 rounded px-2 py-1.5 hover:bg-white/10"
          aria-live="polite"
        >
          {state === "ok" ? <Check size={14} /> : <Copy size={14} />}
          {state === "ok"
            ? t("Copied|已复制")
            : state === "manual"
              ? t("Select text to copy|请选中文本复制")
              : t("Copy|复制")}
        </button>
      </div>
      <pre
        className="whitespace-pre-wrap [overflow-wrap:anywhere] p-4 text-xs leading-[1.8] selection:bg-violet-600"
        tabIndex={0}
        aria-label={title}
      >
        <code>{code}</code>
      </pre>
    </div>
  );
}
export function Fields({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="divide-y border-y text-[13px]">
      {rows.map(([field, description]) => (
        <div
          key={field}
          className="grid gap-1 py-3 sm:grid-cols-[minmax(100px,0.38fr)_1fr] sm:gap-4"
        >
          <dt className="break-words font-mono text-xs font-semibold leading-5 text-primary">
            {field}
          </dt>
          <dd className="leading-5 text-muted-foreground">{description}</dd>
        </div>
      ))}
    </dl>
  );
}
function Method({ status }: { status: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2.5 mb-4">
      <span
        className={
          "rounded-md px-2.5 py-1 text-xs font-bold " +
          (status ? "bg-sky-50 text-sky-800" : "bg-emerald-50 text-emerald-800")
        }
      >
        {status ? "GET" : "POST"}
      </span>
      <h2 className="break-all font-mono text-base font-semibold sm:text-lg">
        {status ? statusPath : messagePath}
      </h2>
    </div>
  );
}

function HttpGuide({ status }: { status: boolean }) {
  const t = useText();
  const continuation = " \\\n";
  const authorization = '  -H "Authorization: Bearer $SENDCITO_TOKEN"';
  const send = [
    'curl --request POST "' + origin + messagePath + '"',
    authorization,
    '  -H "Idempotency-Key: $MESSAGE_KEY"',
    "  -H 'Content-Type: application/json'",
    `  --data '{
    "to": "+639XXXXXXXXX",
    "text": "Your order is ready for pickup.",
    "consent": true
  }'`,
  ].join(continuation);
  const get = [
    'curl "' + origin + messagePath + '/$MESSAGE_ID"',
    authorization,
  ].join(continuation);
  return (
    <section className={split}>
      <div className="min-w-0">
        <Method status={status} />
        {status ? (
          <>
            <p className={textStyle}>
              {t(
                "Set MESSAGE_ID to the messageId returned by POST. Use the same HTTP application and token format. Poll with increasing delays until the outcome is known.|将 POST 返回的 messageId 设为 MESSAGE_ID。使用同一 HTTP 应用和相同的令牌格式，逐步延长查询间隔，直到结果确定。",
              )}
            </p>
            <h3 className={subhead}>{t("Delivery states|送达状态")}</h3>
            <Fields
              rows={Object.entries(statuses).map(([key, label]) => [
                key,
                t(label),
              ])}
            />
          </>
        ) : (
          <>
            <p className={textStyle}>
              {t(
                "Send one approved message to one recipient. An accepted live request immediately deducts the SMS charge. A confirmed failure refunds it once.|每次请求向一位收件人发送一条经审批的短信。正式请求受理后立即扣费，确认失败后自动退款一次。",
              )}
            </p>
            <h3 className={subhead}>{t("Request headers|请求头")}</h3>
            <Fields
              rows={[
                [
                  "Authorization",
                  t(
                    "Set SENDCITO_TOKEN to API_KEY.API_SECRET on your server. Send the header as Bearer followed by a space and that token.|Bearer API_KEY.API_SECRET — 用句点连接 HTTP 应用的密钥 ID 和密文。将不含 Bearer 前缀的值保存到服务器的 SENDCITO_TOKEN。",
                  ),
                ],
                [
                  "Idempotency-Key",
                  t(
                    "Set MESSAGE_KEY to a unique reference per send. Use 1–128 letters, digits, dots, colons, underscores or hyphens.|将 MESSAGE_KEY 设为每次发送的唯一编号。允许 1–128 个英文字母、数字、句点、冒号、下划线或连字符。",
                  ),
                ],
                ["Content-Type", "application/json"],
              ]}
            />
            <h3 className={subhead}>{t("JSON body|JSON 请求体")}</h3>
            <Fields
              rows={[
                [
                  "to",
                  t(
                    "Required. One phone number as a string. Replace +639XXXXXXXXX with an authorized mobile number in international format.|必填。字符串格式的单个手机号码。将 +639XXXXXXXXX 替换为已授权的国际格式手机号。",
                  ),
                ],
                [
                  "text",
                  t(
                    "Required. One segment of final text. Up to 160 GSM-7 units or 70 UTF-16 units. Resolve all template fields first.|必填。一段已填充模板变量的短信。最多 160 个 GSM-7 单位或 70 个 UTF-16 单位。",
                  ),
                ],
                [
                  "consent",
                  t(
                    "Required. Boolean true. Only send to recipients who authorized this message. Opt-outs are enforced.|必填。布尔值 true。只能向已授权的收件人发送，退订号码会被拦截。",
                  ),
                ],
                [
                  "from",
                  t(
                    "Optional approved Sender ID. Omit to use the assigned default.|可选，已获批准的发送方 ID。省略则使用分配的默认签名。",
                  ),
                ],
              ]}
            />
          </>
        )}
      </div>
      <div className={column}>
        <CodeSample
          title={
            status
              ? t("cURL · Check status|cURL · 查询状态")
              : t("cURL · Send SMS|cURL · 发送短信")
          }
          code={status ? get : send}
        />
        <CodeSample
          title={status ? "200 · OK" : "202 · Accepted"}
          code={json(status ? statusExample : receipt)}
        />
        <div className={note}>
          {status
            ? t(
                "The recipient can be null before dispatch. deliveredAt stays null until confirmed delivery. HTTP delivery callbacks are unavailable. If the status is unknown, keep the message ID and contact your administrator.|发送前 recipient 可能为 null，确认送达前 deliveredAt 为 null。暂不支持 HTTP 回调。状态未知时，请保存消息 ID 并联系管理员。",
              )
            : t(
                "HTTP 202 confirms acceptance. Save messageId to check delivery. If the response is lost, repeat the identical request with the same key. A replay returns HTTP 200 and duplicate set to true, with no new send or charge.|HTTP 202 表示请求已受理。保存 messageId 以查询送达状态。若未收到响应，请使用原幂等键和相同内容重试。重复请求返回 HTTP 200 和 duplicate 为 true，不会重复发送或扣费。",
              )}
        </div>
        <p className={textStyle}>
          {t(
            "Keep credentials on your server. Never include them in a browser app, a screenshot or a support ticket.|凭据仅保存在服务端。请勿放在前端应用、截图或工单中。",
          )}
        </p>
      </div>
    </section>
  );
}
function SmppGuide({ port }: { port: string | null | undefined }) {
  const t = useText();
  return (
    <section className={split}>
      <div className="min-w-0">
        <h2 className="text-lg font-semibold mb-2">
          {t("Connect over SMPP 3.4|连接 SMPP 3.4")}
        </h2>
        <p className={textStyle}>
          {t(
            "Ask your administrator for the TLS hostname and allowlist your server’s static outbound IP. Submit only to authorized recipients.|请向管理员索取 TLS 主机名，并将服务器的固定出口 IP 加入白名单。只向已授权的收件人发送。",
          )}
        </p>
        <h3 className={subhead}>{t("Connection settings|连接设置")}</h3>
        <Fields
          rows={[
            [
              t("Transport|传输协议"),
              t(
                "TLS 1.2 or newer with certificate verification.|TLS 1.2 或更高版本，并验证证书。",
              ),
            ],
            [
              t("Port|端口"),
              port ??
                (port === null
                  ? t("No TLS port configured.|未配置 TLS 端口。")
                  : t(
                      "Use the port assigned by your administrator.|使用管理员提供的端口。",
                    )),
            ],
            [
              "system_id",
              t("API key of your SMPP application.|SMPP 应用的 API 密钥 ID。"),
            ],
            [
              "password",
              t(
                "SMPP secret issued by the administrator.|管理员提供的 SMPP 密码。",
              ),
            ],
            [
              t("Bind|绑定"),
              t(
                "Bind within 10 seconds. Use bind_transceiver for receipts or bind_transmitter for submission and query only.|请在 10 秒内绑定。使用 bind_transceiver 接收回执，bind_transmitter 只支持提交和查询。",
              ),
            ],
            [
              t("Session|会话"),
              t(
                "One bind per system ID. Wait for each response before sending another command. Send enquire_link every 30 seconds. Idle timeout is 75 seconds.|每个系统 ID 允许一个绑定。收到响应后再发送下一条指令。每 30 秒发送 enquire_link，空闲 75 秒后断开。",
              ),
            ],
          ]}
        />
      </div>
      <div className={column}>
        <CodeSample
          title={t("submit_sm · Example fields|submit_sm · 示例字段")}
          code={`source_addr = ""
destination_addr = "639XXXXXXXXX"
data_coding = 0
short_message = "Your order is ready for pickup."
registered_delivery = 1`}
        />
        <p className={textStyle}>
          {t(
            "Leave source_addr empty for the default sender or supply an approved ID. Use one text segment and DCS 0, 1, 3 or 8. Multipart, binary payloads and scheduling are unsupported.|source_addr 留空表示使用默认签名，也可指定已审批 ID。仅支持单段文本和 DCS 0、1、3 或 8。不支持长短信、二进制内容或定时发送。",
          )}
        </p>
        <h3 className="font-semibold">{t("Delivery receipts|送达回执")}</h3>
        <p className={textStyle}>
          {t(
            "Set registered_delivery to 0 for none, 1 for all final receipts or 2 for failures only. A transmitter must use 0. Save the message_id from submit_sm_resp for query_sm.|registered_delivery 为 0 表示无需回执，1 为全部最终回执，2 为仅失败回执。单发模式必须使用 0。保存 submit_sm_resp 的 message_id 用于 query_sm。",
          )}
        </p>
        <p className={textStyle}>
          {t(
            "Acknowledge deliver_sm with deliver_sm_resp within 15 seconds. Deduplicate by receipted_message_id. State 1 is pending, 2 delivered, 5 failed and 7 unknown.|请在 15 秒内用 deliver_sm_resp 确认 deliver_sm，按 receipted_message_id 去重。状态 1 为处理中，2 已送达，5 失败，7 未知。",
          )}
        </p>
        <div className={note}>
          {t(
            "Acceptance deducts the fee. A confirmed failure refunds it. If a submit response is lost, verify the outcome before retrying. SMPP sequence numbers cannot prevent a second charge.|提交受理时扣费，确认失败时退款。如未收到提交响应，请先核实结果再重试。SMPP 序列号无法防止重复扣费。",
          )}
        </div>
      </div>
    </section>
  );
}

function ErrorsGuide() {
  const t = useText();
  return (
    <section className={split}>
      <div>
        <h2 className="text-lg font-semibold mb-3">
          {t("HTTP errors|HTTP 错误")}
        </h2>
        <Fields
          rows={Object.entries(errors).map(([key, label]) => [key, t(label)])}
        />
      </div>
      <div className={column}>
        <CodeSample
          title="422 · Unprocessable Content"
          code={json({ error: "A single complete SMS segment is required" })}
        />
        <h3 className="font-semibold">{t("Submission limits|提交限制")}</h3>
        <p className={textStyle}>
          {t(
            "Your administrator sets 1–10 submissions per second per application. The account may have up to 100 scheduled or sending jobs. The HTTP API allows 1,200 requests per minute per IP, including status checks.|管理员为每个应用设置每秒 1–10 次提交。每个账户最多同时有 100 个定时或发送中的任务。每个 IP 每分钟最多 1,200 次 HTTP API 请求，包含状态查询。",
          )}
        </p>
        <h3 className="font-semibold">{t("SMPP responses|SMPP 响应")}</h3>
        <Fields
          rows={[
            [
              "ESME_RBINDFAIL",
              t(
                "Verify credentials, IP allowlist, application status and version 0x34.|检查凭据、IP 白名单、应用状态和版本 0x34。",
              ),
            ],
            [
              "ESME_RALYBND",
              t("Close the existing bind for this ID.|关闭此 ID 的现有绑定。"),
            ],
            [
              "ESME_RTHROTTLED",
              t(
                "Wait for the previous response and reduce the send rate.|等待上一条响应并降低发送速率。",
              ),
            ],
            [
              "ESME_RSUBMITFAIL",
              t(
                "Check encoding, message length, sender and destination.|检查编码、短信长度、签名和目标号码。",
              ),
            ],
            [
              "ESME_RINVMSGID",
              t(
                "Use the ID returned to this application.|使用该应用收到的消息 ID。",
              ),
            ],
          ]}
        />
      </div>
    </section>
  );
}

export default function ApiDocs({
  provisioning,
}: {
  provisioning?: ReactNode;
}) {
  const { user, token } = useAuth();
  const t = useText();
  const { lang, setLang } = useLang();
  const admin = !!provisioning && user?.role === "admin";
  const access = !!user && (admin || can(user, "accessApiCredentials"));
  const { data, isError } = useQuery({
    queryKey: ["api-docs", user?.id],
    enabled: access,
    queryFn: async () => {
      const result = await api("applications", token);
      return {
        enabled: result.platformEnabled as boolean,
        port: result.smppPort as string | null,
      };
    },
  });
  const path = admin ? "/admin/api-docs" : "/api-docs";
  const topics = [
    ...(admin
      ? [{ id: "setup", title: "Provisioning|开通应用", icon: KeyRound }]
      : []),
    { id: "send", title: "Send SMS|发送短信", icon: Send },
    { id: "status", title: "Check status|查询状态", icon: Search },
    { id: "smpp", title: "SMPP 3.4", icon: Radio },
    { id: "errors", title: "Errors & limits|错误与限制", icon: CircleAlert },
  ];
  const search = new URLSearchParams(useSearch());
  const topic =
    topics.find((item) => item.id === search.get("topic"))?.id ?? topics[0].id;
  const status = !access
    ? t("Ask your administrator for API access.|请联系管理员开通 API。")
    : isError
      ? t("API status unavailable|无法读取接口状态")
      : !data
        ? t("Checking API status…|正在查询接口状态…")
        : data.enabled
          ? t("Client API enabled|客户 API 已启用")
          : t("Client API disabled on server|服务器未启用客户 API");
  return (
    <div className="mx-auto max-w-[1320px] px-4 py-6 sm:px-7 sm:py-8 lg:px-10">
      <div className="flex flex-wrap justify-between gap-4 items-center">
        <div>
          <h1 className="font-semibold text-2xl tracking-tight">
            {t("API documentation|API 文档")}
          </h1>
          <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 items-center text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <span
                className={
                  "size-2 rounded-full " +
                  (data?.enabled ? "bg-emerald-600" : "bg-amber-500")
                }
              />
              {status}
            </span>
            <span className="font-mono break-all">{origin}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {admin && (
            <button
              className={action}
              onClick={() => setLang(lang === "en" ? "zh" : "en")}
            >
              <Languages size={15} />
              {lang === "en" ? "中文" : "EN"}
            </button>
          )}
          {access && (
            <Link
              className={action}
              href={admin ? "/admin/applications" : "/integration"}
            >
              {t(
                admin
                  ? "Client API Provisioning|客户 API 管理"
                  : "Assigned API|已分配 API",
              )}{" "}
              <ArrowUpRight size={15} />
            </Link>
          )}
          <a
            href={specLink}
            download="sendcitoph-sms-v1.json"
            className={
              action + " !bg-primary text-primary-foreground hover:opacity-90"
            }
          >
            <Download size={15} />
            {t("Download OpenAPI|下载 OpenAPI")}
          </a>
        </div>
      </div>
      <div className="mt-6 rounded-xl bg-card border shadow-sm">
        <nav
          className="flex flex-wrap gap-x-1 gap-y-0.5 px-2 sm:px-4 pt-2 border-b"
          aria-label={t("Documentation topics|文档主题")}
        >
          {topics.map(({ id, title, icon: Icon }) => (
            <Link
              key={id}
              href={path + "?topic=" + id}
              aria-current={topic === id ? "page" : undefined}
              className={
                "flex items-center gap-2 px-3 py-3 border-b-2 font-medium text-[13px] " +
                (topic === id
                  ? "text-primary border-primary"
                  : "text-muted-foreground hover:text-foreground border-transparent")
              }
            >
              <Icon size={15} />
              {t(title)}
            </Link>
          ))}
        </nav>
        <div key={topic} className="p-4 sm:p-7">
          {topic === "setup" ? (
            provisioning
          ) : topic === "smpp" ? (
            <SmppGuide port={data?.port} />
          ) : topic === "errors" ? (
            <ErrorsGuide />
          ) : (
            <HttpGuide status={topic === "status"} />
          )}
        </div>
      </div>
    </div>
  );
}
