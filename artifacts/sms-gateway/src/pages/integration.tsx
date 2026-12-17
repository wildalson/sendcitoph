import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { BookOpen, Copy, Plus, Pencil } from "lucide-react";
import { Link } from "wouter";
import { useText } from "@/pages/login";
type App = {
  systemId: string;
  owner: number;
  username: string;
  name: string;
  product: number;
  accountType: string;
  productType: string;
  enabled: boolean;
  allowedIps: string;
  tps: number;
};
type Form = {
  name: string;
  accountType: string;
  productType: string;
  enabled: boolean;
  allowedIps: string;
  tps: number;
  owner?: number;
};
type Secret = {
  systemId: string;
  apiSecret: string | null;
  smppSecret?: string | null;
  productId: number;
};
const initial: Form = {
  name: "",
  accountType: "HTTP",
  productType: "SMS",
  enabled: true,
  allowedIps: "",
  tps: 1,
};
const input =
  "border border-border bg-background rounded px-3 py-2 text-sm w-full";
const button =
  "px-4 py-2 rounded bg-primary text-primary-foreground text-sm font-medium disabled:opacity-50";
export function IntegrationAdmin({ clientId }: { clientId: string }) {
  return <Applications clientId={Number(clientId)} />;
}
export function AdminApplications() {
  return <Applications />;
}
export default function IntegrationPage() {
  return <Applications />;
}
function Applications({ clientId }: { clientId?: number }) {
  const { token, user } = useAuth(),
    admin = user?.role === "admin";
  const [rows, setRows] = useState<App[]>([]),
    [platform, setPlatform] = useState(false),
    [port, setPort] = useState<string | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [form, setForm] = useState<Form | null>(null),
    [edit, setEdit] = useState<App | null>(null),
    [secret, setSecret] = useState<Secret | null>(null),
    [filter, setFilter] = useState("all");
  const t = useText();
  const url = "/api/applications";
  const fetchApi = async (path: string, method = "GET", body?: unknown) => {
    const r = await fetch(path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json().catch(() => null);
    if (!r.ok) throw Error(data?.error || "Request failed");
    return data;
  };
  async function load() {
    setLoading(true);
    try {
      const result = await fetchApi(url);
      setRows(result.applications);
      setPlatform(result.platformEnabled);
      setPort(result.smppPort);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void load();
  }, [token, clientId]);
  async function save(rotate = false) {
    if (!admin || !form) return;
    setBusy(true);
    setError("");
    try {
      if (
        rotate &&
        !window.confirm(
          "Rotate this application secret? Existing connections will need the new secret.",
        )
      )
        return;
      const result: Secret = await fetchApi(
        edit ? `${url}/${edit.systemId}` : url,
        edit ? "PUT" : "POST",
        { ...form, rotate },
      );
      setSecret(result.apiSecret ? result : null);
      setForm(null);
      setEdit(null);
      await load();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const visible = rows.filter(
    (r) =>
      (clientId === undefined || r.owner === clientId) &&
      (filter === "all" || r.enabled === (filter === "active")),
  );
  return (
    <div className="p-5 space-y-4 max-w-[1500px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">
            {admin ? "Client API Provisioning" : "Assigned API Connections"}
          </h1>
          <p className="text-xs text-muted-foreground">
            {platform ? "Gateway enabled" : "Gateway not enabled on server"} ·
            {admin ||
            rows.some(
              (r) => r.accountType === "SMPP" || r.accountType === "BOTH",
            )
              ? `SMPP TLS port ${port || "not configured"}`
              : "Administrator-managed"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {admin && (
            <Link
              href="/admin/api-docs"
              className="inline-flex items-center gap-2 rounded border bg-card px-3 py-2 text-sm font-medium text-primary hover:bg-accent"
            >
              <BookOpen size={15} /> {t("API documentation|API 文档")}
            </Link>
          )}
          {admin && (
            <button
              className={button}
              onClick={() => {
                setEdit(null);
                setForm({ ...initial, owner: clientId });
                setSecret(null);
              }}
            >
              <Plus className="inline mr-2" size={15} />
              Assign HTTP / SMPP
            </button>
          )}
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {!admin && (
        <p className="text-sm text-muted-foreground">
          Your SendcitoPH administrator assigns connection credentials and
          manages all provider settings. Contact support to request a change or
          a new secret.
        </p>
      )}
      {admin && form && (
        <form
          className="bg-card border border-border rounded-lg p-4 space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h2 className="font-semibold">
            {edit ? "Edit application" : "Create application"}
          </h2>
          <div className="grid sm:grid-cols-2 gap-3">
            {admin && !edit && clientId === undefined && (
              <label className="text-xs">
                Client ID
                <input
                  required
                  type="number"
                  min={1}
                  className={input}
                  value={form.owner ?? ""}
                  onChange={(e) =>
                    setForm({ ...form, owner: Number(e.target.value) })
                  }
                />
              </label>
            )}
            <label className="text-xs">
              Account type
              <select
                className={input}
                disabled={!!edit}
                value={form.accountType}
                onChange={(e) =>
                  setForm({ ...form, accountType: e.target.value })
                }
              >
                <option>HTTP</option>
                <option>SMPP</option>
                {edit?.accountType === "BOTH" && <option>BOTH</option>}
              </select>
            </label>
            <label className="text-xs">
              Product type
              <select
                className={input}
                disabled={!!edit}
                value={form.productType}
                onChange={(e) =>
                  setForm({
                    ...form,
                    productType: e.target.value,
                    enabled: e.target.value === "VOICE" ? false : form.enabled,
                  })
                }
              >
                <option>SMS</option>
                <option value="VOICE">Voice (not available for sending)</option>
              </select>
            </label>
            <label className="text-xs">
              Application name
              <input
                required
                maxLength={80}
                className={input}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </label>
            <label className="text-xs">
              Submission limit (TPS)
              <input
                type="number"
                min={1}
                max={10}
                required
                className={input}
                value={form.tps}
                onChange={(e) =>
                  setForm({ ...form, tps: Number(e.target.value) })
                }
              />
            </label>
            <label className="text-xs sm:col-span-2">
              IP whitelist (comma or line separated; required for SMPP)
              <textarea
                rows={3}
                className={input}
                value={form.allowedIps}
                onChange={(e) =>
                  setForm({ ...form, allowedIps: e.target.value })
                }
                placeholder="203.0.113.10"
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={form.enabled}
                disabled={form.productType === "VOICE"}
                onChange={(e) =>
                  setForm({ ...form, enabled: e.target.checked })
                }
              />
              Active
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button className={button} disabled={busy}>
              {edit ? "Save changes" : "Create application"}
            </button>
            {edit && (
              <button
                type="button"
                disabled={busy}
                className="border border-border px-3 rounded text-xs"
                onClick={() => void save(true)}
              >
                Rotate secret
              </button>
            )}
            <button
              type="button"
              className="px-3 text-sm"
              onClick={() => {
                setForm(null);
                setEdit(null);
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {admin && secret && (
        <section className="border border-amber-500/50 bg-card rounded p-4 space-y-2">
          <h2 className="font-semibold text-amber-700">Save credentials now</h2>
          <p className="text-xs text-muted-foreground">
            API secrets are hashed and never displayed again. Store these
            securely.
          </p>
          {[
            ["API key / System ID", secret.systemId],
            ["API secret", secret.apiSecret],
            ...(secret.smppSecret ? [["SMPP secret", secret.smppSecret]] : []),
          ].map(([label, value]) => (
            <div key={label} className="flex items-center gap-2 text-xs">
              <span>{label}</span>
              <code className="break-all flex-1">{value}</code>
              <button
                aria-label={`Copy ${label}`}
                onClick={() =>
                  void navigator.clipboard
                    .writeText(value ?? "")
                    .catch(() => setError("Clipboard unavailable"))
                }
              >
                <Copy size={16} />
              </button>
            </div>
          ))}
          <button className="text-xs underline" onClick={() => setSecret(null)}>
            Hide credentials
          </button>
        </section>
      )}
      <div className="flex gap-2">
        {["all", "active", "deactivated"].map((x) => (
          <button
            key={x}
            onClick={() => setFilter(x)}
            className={`px-3 py-1 rounded text-xs border ${filter === x ? "border-primary text-primary" : "border-border text-muted-foreground"}`}
          >
            {x === "all"
              ? "All applications"
              : x === "active"
                ? "Active"
                : "Deactivated"}
          </button>
        ))}
      </div>
      <div className="border border-border bg-card rounded-lg overflow-x-auto">
        <table className="w-full text-sm whitespace-nowrap">
          <thead className="bg-muted/30 text-xs text-muted-foreground">
            <tr>
              {[
                ...(admin ? ["Client / App ID"] : []),
                "Account type",
                "API key",
                "API secret",
                "Status",
                "Product ID",
                ...(admin ? ["Action"] : []),
              ].map((h) => (
                <th key={h} className="text-left p-3 font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td className="p-4" colSpan={admin ? 7 : 5}>
                  Loading...
                </td>
              </tr>
            ) : visible.length === 0 ? (
              <tr>
                <td
                  className="p-4 text-muted-foreground"
                  colSpan={admin ? 7 : 5}
                >
                  No assigned applications
                </td>
              </tr>
            ) : (
              visible.map((r) => (
                <tr key={r.systemId} className="border-t border-border">
                  <>
                    {admin && (
                      <td className="p-3">
                        Client#{r.owner}-{r.systemId}
                        <div className="text-xs text-muted-foreground">
                          {r.username}
                        </div>
                      </td>
                    )}
                  </>
                  <td className="p-3">
                    {r.accountType} · {r.productType}
                    <div className="text-xs text-muted-foreground">
                      {r.name}
                    </div>
                  </td>
                  <td className="p-3 font-mono">{r.systemId}</td>
                  <td className="p-3 text-muted-foreground">
                    {admin
                      ? "•••••••• (rotate to reveal new)"
                      : "Provided by administrator"}
                  </td>
                  <td
                    className={`p-3 ${r.enabled ? "text-green-700" : "text-muted-foreground"}`}
                  >
                    {r.enabled ? "Active" : "Deactivated"}
                  </td>
                  <td className="p-3 font-mono">{r.product}</td>
                  {admin && (
                    <td className="p-3">
                      <button
                        className="flex items-center gap-1 text-primary"
                        onClick={() => {
                          setSecret(null);
                          setEdit(r);
                          setForm({ ...r });
                        }}
                      >
                        <Pencil size={13} />
                        Edit
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
