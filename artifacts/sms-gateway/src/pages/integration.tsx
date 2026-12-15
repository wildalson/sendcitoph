import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useLang } from "@/hooks/useLang";
import { Server, KeyRound, ShieldCheck, Copy } from "lucide-react";

type Account = {
  systemId: string;
  product: number;
  enabled: boolean;
  tps: number;
  allowedIps: string;
};
type Config = {
  account: Account | null;
  products?: { id: number; name: string }[];
  platformEnabled: boolean;
  smppPort: string | null;
};
const panel = "bg-card border border-card-border rounded-lg p-5 space-y-4";
const field =
  "w-full rounded border border-border bg-background px-3 py-2 text-sm";
const button =
  "rounded bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground disabled:opacity-50";

export function IntegrationAdmin({ clientId }: { clientId: string }) {
  const { token } = useAuth();
  const [data, setData] = useState<Config>();
  const [form, setForm] = useState({
    product: 0,
    enabled: false,
    tps: 1,
    allowedIps: "",
  });
  const [credentials, setCredentials] = useState<{
    httpToken: string;
    smppPassword: string;
  } | null>(null);
  const [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const url = `/api/admin/clients/${clientId}/integration`;
  async function load() {
    try {
      const r = await fetch(url, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) throw Error("Could not load integration");
      const d: Config = await r.json();
      setData(d);
      setForm({
        product: d.account?.product ?? d.products?.[0]?.id ?? 0,
        enabled: d.account?.enabled ?? false,
        tps: d.account?.tps ?? 1,
        allowedIps: d.account?.allowedIps ?? "",
      });
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not load integration");
    }
  }
  useEffect(() => {
    setCredentials(null);
    void load();
  }, [clientId, token]);
  async function save(rotate = false) {
    if (
      rotate &&
      !window.confirm(
        "Rotate both client credentials? Existing integrations will stop authenticating until updated.",
      )
    )
      return;
    setBusy(true);
    setCredentials(null);
    setNotice("");
    try {
      const r = await fetch(url, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ...form, rotate }),
      });
      const output = await r.json();
      if (!r.ok) throw Error(output.error ?? "Could not save integration");
      setCredentials(output.credentials);
      await load();
      setNotice("Configuration saved");
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not save integration");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className={panel}>
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold text-sm">
          <Server size={16} /> Customer connections · HTTP / SMPP
        </h2>
        <span className="text-xs text-muted-foreground">
          {data?.platformEnabled ? "Platform enabled" : "Platform disabled"}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        Separate from carrier credentials. Enable the client's API Credentials
        permission before activation. Client must be authorized to contact
        recipients.
      </p>
      {data && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1 text-xs">
              Billing / routing workspace
              <select
                className={field}
                value={form.product}
                onChange={(e) =>
                  setForm({ ...form, product: Number(e.target.value) })
                }
              >
                <option value={0}>Choose workspace</option>
                {data.products?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs">
              Acceptance limit (messages/sec)
              <input
                className={field}
                type="number"
                min={1}
                max={10}
                value={form.tps}
                onChange={(e) =>
                  setForm({ ...form, tps: Number(e.target.value) })
                }
              />
            </label>
            <label className="space-y-1 text-xs sm:col-span-2">
              Allowed IP addresses (comma separated; required for SMPP)
              <input
                className={field}
                placeholder="203.0.113.10"
                value={form.allowedIps}
                onChange={(e) =>
                  setForm({ ...form, allowedIps: e.target.value })
                }
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) =>
                  setForm({ ...form, enabled: e.target.checked })
                }
              />{" "}
              Enable customer integration
            </label>
          </div>
          <div className="text-xs text-muted-foreground">
            System ID:{" "}
            <strong className="text-foreground">
              {data.account?.systemId ?? "Not created"}
            </strong>{" "}
            · TLS SMPP port: {data.smppPort ?? "Not configured"}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className={button}
              disabled={busy || !form.product}
              onClick={() => save()}
            >
              {data.account ? "Save configuration" : "Create credentials"}
            </button>
            {data.account && (
              <button
                className="border border-border rounded px-3 py-2 text-xs"
                disabled={busy || !form.product}
                onClick={() => save(true)}
              >
                Rotate both credentials
              </button>
            )}
          </div>
        </>
      )}
      {credentials && (
        <div className="rounded border border-amber-500/50 bg-amber-500/5 p-3 space-y-2">
          <p className="text-xs text-amber-400">
            Copy now. Secrets will not be displayed again. Share securely with
            the client.
          </p>
          {Object.entries(credentials).map(([key, value]) => (
            <div key={key} className="space-y-1">
              <label className="text-xs">
                {key === "httpToken" ? "HTTP bearer token" : "SMPP password"}
              </label>
              <div className="flex items-center gap-2">
                <code className="break-all text-xs flex-1">{value}</code>
                <button
                  title="Copy"
                  className="p-2 border rounded"
                  onClick={() =>
                    navigator.clipboard
                      .writeText(value)
                      .then(() => setNotice("Copied"))
                      .catch(() =>
                        setNotice("Copy unavailable; select text manually"),
                      )
                  }
                >
                  <Copy size={14} />
                </button>
              </div>
            </div>
          ))}
          <button
            className="text-xs underline"
            onClick={() => setCredentials(null)}
          >
            Hide secrets
          </button>
        </div>
      )}
      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
    </section>
  );
}
export default function IntegrationPage() {
  const { token } = useAuth();
  const { lang } = useLang();
  const [data, setData] = useState<Config>(),
    [error, setError] = useState("");
  const t = (en: string, zh: string) => (lang === "zh" ? zh : en);
  useEffect(() => {
    fetch("/api/integration", { headers: { Authorization: `Bearer ${token}` } })
      .then(async (r) => {
        if (!r.ok) throw Error("Connection information unavailable");
        setData(await r.json());
      })
      .catch(() => setError("Connection information unavailable"));
  }, [token]);
  const endpoint = `${window.location.origin}/api/v1/messages`;
  return (
    <main className="p-5 max-w-5xl mx-auto space-y-5">
      <div>
        <h1 className="text-xl font-semibold">
          {t("API connections", "API 连接")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t(
            "Connect your application directly to Orbit SMS.",
            "将您的应用直接连接到 Orbit SMS。",
          )}
        </p>
      </div>
      <section className={panel}>
        <h2 className="font-semibold flex gap-2 items-center">
          <ShieldCheck size={18} />
          {t("Connection settings", "连接设置")}
        </h2>
        <div className="text-sm">
          {error ||
            (!data
              ? t("Loading…", "加载中…")
              : data.account?.enabled && data.platformEnabled
                ? t("Enabled", "已启用")
                : t(
                    "Not enabled — contact your account manager",
                    "未启用，请联系账号管理员",
                  ))}
        </div>
        {data?.account && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
            <p>
              System ID: <code>{data.account.systemId}</code>
            </p>
            <p>Max acceptance: {data.account.tps} msg/s</p>
            <p>
              IP allowlist:{" "}
              {data.account.allowedIps || "HTTP only (no IP limit)"}
            </p>
            <p>SMPP TLS port: {data.smppPort || "Not configured"}</p>
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {t(
            "Your account manager provides credentials securely.",
            "账号管理员将安全地提供连接密钥。",
          )}
        </p>
      </section>
      <section className={panel}>
        <h2 className="font-semibold flex gap-2 items-center">
          <KeyRound size={18} />
          HTTP API
        </h2>
        <p className="text-sm">
          POST <code className="break-all">{endpoint}</code>
        </p>
        <pre className="bg-background rounded p-3 text-xs overflow-x-auto whitespace-pre-wrap">{`Authorization: Bearer <token>\nIdempotency-Key: <unique-reference>\nContent-Type: application/json\n\n{\n  "to": "+639XXXXXXXXX",\n  "text": "Your authorized message",\n  "consent": true\n}`}</pre>
        <p className="text-xs text-muted-foreground">
          {t(
            "HTTP 202 means accepted into the queue, not delivered. Reuse the same unique key to retry a timed-out request. Check GET /api/v1/messages/{messageId}.",
            "HTTP 202 表示已入队而非已送达。请求超时后使用相同的唯一键重试。通过 GET /api/v1/messages/{messageId} 查询状态。",
          )}
        </p>
      </section>
      <section className={panel}>
        <h2 className="font-semibold flex gap-2 items-center">
          <Server size={18} />
          SMPP 3.4 (TLS)
        </h2>
        <p className="text-sm">
          {t(
            "Use the TLS host and port provided by your account manager, your system ID and SMPP password. Use bind_transceiver for delivery receipts.",
            "使用管理员提供的 TLS 主机、端口、系统 ID 和 SMPP 密码。通过 bind_transceiver 接收回执。",
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {t(
            "Static source IP required. Single segment text only; use an assigned sender or leave source_addr empty for the default. Query by Orbit message ID using query_sm. Do not automatically resend after an ambiguous timeout.",
            "需要固定来源 IP。仅支持单段文本；使用指定发送方或将 source_addr 留空。使用 query_sm 和 Orbit 消息 ID 查询。超时结果未知时请勿自动重发。",
          )}
        </p>
      </section>
    </main>
  );
}
