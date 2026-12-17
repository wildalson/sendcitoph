import { Link } from "wouter";
import { useText } from "@/pages/login";
import ApiDocs, { CodeSample, Fields } from "@/pages/api-docs";

function Provisioning() {
  const t = useText();
  const steps = [
    [
      "Check the client account|检查客户账户",
      "In Clients, open an active account. Enable Assigned API access and Send SMS, then save. Set a positive SMS rate and add funds.|在客户列表打开已启用的账户，勾选“已分配 API 访问权限”和“发送短信”并保存。设置正数费率并充值。",
    ],
    [
      "Set the delivery route|设置发送线路",
      "Configure the provider route on that client. Assign an approved Sender ID for each gateway or use the provider default. Verify the upstream connection before activation.|在该客户账户配置供应商线路。逐个网关分配已审批的签名，或使用供应商默认签名。启用前先验证上游连接。",
    ],
    [
      "Assign HTTP or SMPP|分配 HTTP 或 SMPP",
      "Open Client API Provisioning, select Assign HTTP / SMPP and enter the client ID. Choose SMS, a name and a submission limit. Create a separate application for each protocol.|在客户 API 管理中选择分配 HTTP / SMPP，输入客户 ID。选择短信、应用名称和提交速率。每个协议分别创建应用。",
    ],
    [
      "Verify source IPs|核对来源 IP",
      "Enter the client’s public outbound IPs, separated by commas or new lines. Up to 30 exact IPs are supported. SMPP requires an allowlist. An empty HTTP list allows any source IP.|填写客户的公网出口 IP，使用逗号或换行分隔，最多 30 个精确地址。SMPP 必须配置白名单，HTTP 留空则允许任意来源。",
    ],
    [
      "Hand over credentials|交付凭据",
      "Share the application key and one-time secret securely. Keep provider logins private. For SMPP, supply the verified TLS hostname and port. Rotate a lost secret through Edit → Rotate secret.|通过安全渠道交付应用密钥 ID 和仅展示一次的密文。供应商凭据不得外传。SMPP 还需提供已验证的 TLS 主机名和端口。丢失密文时请在编辑页面轮换。",
    ],
  ];
  return (
    <section className="grid items-start gap-7 lg:grid-cols-2 lg:gap-9">
      <div>
        <h2 className="text-lg font-semibold">
          {t("Connect a client|开通客户接入")}
        </h2>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          {t(
            "The client connects to SendcitoPH. Your provider route handles delivery separately. Creating an application does not enable the server’s API or a paused route.|客户连接 SendcitoPH，由供应商线路负责投递。创建应用不会打开服务器 API 或启用已暂停的线路。",
          )}
        </p>
        <ol className="space-y-5 my-6">
          {steps.map(([label, body], index) => (
            <li className="flex gap-3" key={label}>
              <span className="inline-grid size-7 shrink-0 place-items-center rounded-full bg-accent text-primary font-semibold text-xs">
                {index + 1}
              </span>
              <div>
                <h3 className="font-semibold text-sm leading-7">{t(label)}</h3>
                <p className="mt-0.5 text-[13px] leading-[1.65] text-muted-foreground">
                  {t(body)}
                </p>
              </div>
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm font-medium text-primary">
          <Link href="/admin/clients" className="hover:underline">
            {t("Manage clients|管理客户")} →
          </Link>
          <Link href="/admin/reconciliation" className="hover:underline">
            {t("Reconcile deliveries|核对发送结果")} →
          </Link>
        </div>
      </div>
      <div className="space-y-4 min-w-0">
        <h2 className="text-lg font-semibold">
          {t("Application management|应用管理接口")}
        </h2>
        <p className="text-[13px] leading-5 text-muted-foreground">
          {t(
            "These portal endpoints require a signed-in admin’s Bearer session token for changes. Keep the token private. Customer SMS credentials only work on the messaging API.|修改配置需使用已登录管理员的 Bearer 会话令牌。请妥善保管令牌。客户短信凭据仅适用于短信接口。",
          )}
        </p>
        <Fields
          rows={[
            [
              "GET /api/applications",
              t(
                "Lists assignments, platformEnabled and smppPort. Authorized clients can read only their own assignments.|列出已分配应用、platformEnabled 和 smppPort。获得授权的客户只能读取自己的应用。",
              ),
            ],
            [
              "POST /api/applications",
              t(
                "Creates an application and workspace. Up to 20 applications per client. HTTP 201 returns systemId, productId and apiSecret once.|创建应用及工作区，每位客户最多 20 个应用。HTTP 201 返回 systemId、productId 和仅显示一次的 apiSecret。",
              ),
            ],
            [
              "PUT /api/applications/{systemId}",
              t(
                "Submit the full configuration. Protocol and product type are fixed. Set enabled to false to deactivate or rotate to true for a new secret. Rotation invalidates the old secret.|提交完整配置。协议与产品类型不可修改。enabled 设为 false 可停用，rotate 设为 true 可轮换密文，旧密文立即失效。",
              ),
            ],
          ]}
        />
        <CodeSample
          title={t("POST · Example configuration|POST · 配置示例")}
          code={JSON.stringify(
            {
              owner: 123,
              name: "Order alerts",
              accountType: "HTTP",
              productType: "SMS",
              tps: 1,
              allowedIps: "203.0.113.10",
              enabled: false,
            },
            null,
            2,
          )}
        />
        <p className="text-xs leading-5 text-muted-foreground">
          {t(
            "Replace owner with the numeric client ID. Use 1–80 characters for name and an integer from 1 to 10 for tps. Deactivation blocks future submissions and status queries. An in-flight message may still be delivered.|owner 使用客户数字 ID。名称长度 1–80 字符，tps 为 1 至 10 的整数。停用后禁止新的提交和查询，已发出的消息仍可能送达。",
          )}
        </p>
      </div>
    </section>
  );
}

export default function AdminApiDocs() {
  return <ApiDocs provisioning={<Provisioning />} />;
}
