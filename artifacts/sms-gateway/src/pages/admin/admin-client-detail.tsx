import { PhpAmountInput } from "./PhpAmountInput";
import { ClientAccess } from "./ClientAccess";
import { pendingAdjustment, adjustClientWallet } from "./admin-client-wallet";
import { useEffect, useState } from "react";
import { useParams, Link } from "wouter";
import { IntegrationAdmin } from "@/pages/integration";
import { useAuth } from "@/hooks/useAuth";
import { ArrowLeft, Save, DollarSign, X, Server } from "lucide-react";

const PERM_LABELS: Record<string, string> = {
  sendSms: "Send SMS",
  sendBulkSms: "Bulk SMS",
  uploadContacts: "Upload Contacts",
  viewDeliveryReports: "Delivery Reports",
  accessApiCredentials: "Assigned API access",
  useSenderId: "Sender ID",
  exportReports: "Export Reports",
  manageAutomation: "Run SMS Automation",
};

const RESULT_STYLES: Record<string, string> = {
  accepted: "bg-green-500/10 text-green-700",
  delivered: "bg-green-500/10 text-green-700",
  failed: "bg-red-500/10 text-red-700",
};

const RESULT_LABELS: Record<string, string> = {
  accepted: "Accepted",
  submitted: "Submitted",
  delivered: "Delivered",
  failed: "Failed",
};

export default function AdminClientDetail() {
  const { id } = useParams<{ id: string }>();
  return <ClientDetail key={id} id={id} />;
}

function ClientDetail({ id }: { id: string }) {
  const { token, user } = useAuth();
  const [client, setClient] = useState<any>(null);
  const [loginName, setLoginName] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState("");
  const [balanceModal, setBalanceModal] = useState(false);
  const [balanceAmount, setBalanceAmount] = useState("");
  const [balanceNote, setBalanceNote] = useState("");
  const [balanceSaving, setBalanceSaving] = useState(false);

  async function load() {
    const r = await fetch(`/api/admin/clients/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await r.json();
    setClient(data);
    setLoginName(data.username ?? "");
    setLoading(false);
  }

  useEffect(() => {
    load();
  }, [id, token]);

  useEffect(() => {
    if (!loading && new URLSearchParams(window.location.search).get("edit") === "rate") {
      document.getElementById("client-sms-rate")?.focus();
    }
  }, [loading]);

  async function handleSave() {
    setSaving(true);
    setSaveMsg("");
    const r = await fetch(`/api/admin/clients/${id}`, {
      method: "PUT",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        username: client.username,
        email: client.email || undefined,
        phone: client.phone,
        companyName: client.companyName,
        smsRate: client.smsRate,
        status: client.status,
        permissions: client.permissions,
      }),
    });
    const data = await r.json();
    setSaving(false);
    if (r.ok) {
      await load();
      setSaveMsg("Saved!");
      setTimeout(() => setSaveMsg(""), 2000);
    } else setSaveMsg(data.error || "Could not save");
  }

  async function handleBalanceAdjust() {
    if (!user || !token || balanceSaving) return;
    setBalanceSaving(true);
    try {
      await adjustClientWallet(
        user.id,
        Number(id),
        token,
        balanceAmount,
        balanceNote,
      );
      setBalanceModal(false);
      setBalanceAmount("");
      setBalanceNote("");
      load();
    } catch (error) {
      alert(
        error instanceof Error ? error.message : "Balance adjustment failed",
      );
    } finally {
      setBalanceSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="p-6 max-w-5xl mx-auto">
        <div className="animate-pulse space-y-4">
          <div className="h-5 bg-muted rounded w-48" />
          <div className="h-32 bg-muted rounded" />
        </div>
      </div>
    );
  }

  if (!client || client.error) {
    return (
      <div className="p-6 text-center text-muted-foreground">
        Client not found.{" "}
        <Link href="/admin/clients">
          <span className="text-primary cursor-pointer">Back to list</span>
        </Link>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <Link href="/admin/clients">
          <span className="p-1.5 rounded hover:bg-muted/60 text-muted-foreground cursor-pointer inline-block">
            <ArrowLeft className="w-4 h-4" />
          </span>
        </Link>
        <div>
          <h1 className="text-lg font-bold text-foreground">
            {loginName}
          </h1>
          <p className="text-xs text-muted-foreground">
            {client.companyName ?? "No company"}{client.email && " · " + client.email}
          </p>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Link
            className="px-3 py-1.5 rounded border border-primary/40 text-primary text-xs"
            href={`/admin/clients/${id}/studio/gateways`}
          >
            Configure provider routes
          </Link>
          <Link className="px-3 py-1.5 rounded border border-primary/40 text-primary text-xs" href={`/admin/clients/${id}/studio/senders`}>
            Manage Sender IDs
          </Link>
          <button
            onClick={() => {
              setBalanceModal(true);
              const pending = user && pendingAdjustment(user.id, Number(id));
              setBalanceAmount(pending?.amount ?? "");
              setBalanceNote(pending?.description ?? "");
            }}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded border border-amber-500/30 text-amber-700 text-xs hover:bg-amber-500/10 transition-colors"
          >
            <DollarSign className="w-3.5 h-3.5" />
            Add funds / Adjust balance
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex items-center gap-1.5 bg-primary text-primary-foreground text-xs font-semibold px-3 py-1.5 rounded hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? "Saving..." : saveMsg || "Save Changes"}
          </button>
        </div>
      </div>

      <ClientAccess key={loginName} id={client.id} username={loginName} />
      <IntegrationAdmin clientId={id} />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Account info */}
        <div className="bg-card border border-card-border rounded-lg p-5">
          <h2 className="text-sm font-semibold text-foreground mb-4">
            Account Details
          </h2>
          <div className="space-y-3">
            {[
              { label: "Username", key: "username" },
              { label: "Email", key: "email" },
              { label: "Phone", key: "phone" },
              { label: "Company Name", key: "companyName" },
            ].map(({ label, key }) => (
              <div key={key}>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  {label}
                </label>
                <input
                  type="text"
                  value={client[key] ?? ""}
                  onChange={(e) =>
                    setClient((c: any) => ({ ...c, [key]: e.target.value }))
                  }
                  className="w-full bg-background border border-input rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50"
                />
              </div>
            ))}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="client-sms-rate" className="block text-xs font-medium text-muted-foreground mb-1">
                  Client SMS rate (₱/segment)
                </label>
                <PhpAmountInput
                  id="client-sms-rate"
                      label="SMS rate"
                  value={client.smsRate}
                  onValue={(amount) =>
                    setClient((c: any) => ({
                      ...c,
                      smsRate: parseFloat(amount) || 0,
                    }))
                  }
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Status
                </label>
                <select
                  value={client.status}
                  onChange={(e) =>
                    setClient((c: any) => ({ ...c, status: e.target.value }))
                  }
                  className="w-full bg-background border border-input rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50"
                >
                  <option value="active">Active</option>
                  <option value="suspended">Suspended</option>
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* Balance + permissions */}
        <div className="space-y-4">
          <div className="bg-card border border-card-border rounded-lg p-5">
            <h2 className="text-sm font-semibold text-foreground mb-3">
              Balance
            </h2>
            <p className="text-3xl font-bold font-mono text-primary">
              ₱{client.balance.toFixed(2)}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              SMS rate: ₱{client.smsRate.toFixed(2)} per segment
            </p>
          </div>

          <div className="bg-card border border-card-border rounded-lg p-5">
            <h2 className="text-sm font-semibold text-foreground mb-3">
              Permissions
            </h2>
            <div className="space-y-2">
              {Object.entries(PERM_LABELS).map(([key, label]) => (
                <label
                  key={key}
                  className="flex items-center justify-between cursor-pointer"
                >
                  <span className="text-xs text-foreground">{label}</span>
                  <input
                    type="checkbox"
                    checked={client.permissions?.[key] ?? false}
                    onChange={(e) =>
                      setClient((c: any) => ({
                        ...c,
                        permissions: {
                          ...c.permissions,
                          [key]: e.target.checked,
                        },
                      }))
                    }
                    className="w-3.5 h-3.5 accent-primary"
                  />
                </label>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="bg-card border border-card-border rounded-lg p-5 space-y-2">
        <div className="flex items-center gap-2">
          <Server className="w-4 h-4 text-primary" />
          <h2 className="text-sm font-semibold">Upstream provider routes</h2>
        </div>
        <p className="text-xs text-muted-foreground">
          Choose HTTP API or SMPP. For HTTP API, paste the provider’s URL.
          Separate backup hosts with commas. Use the SID column to assign an
          approved Sender ID and name each gateway for the client. Set the
          client rate in Account Details.
        </p>
        <Link
          href={`/admin/clients/${id}/studio/gateways`}
          className="inline-block text-sm text-primary hover:underline"
        >
          Manage provider routes
        </Link>
      </div>

      {/* Recent SMS records */}
      {client.records && client.records.length > 0 && (
        <div className="bg-card border border-card-border rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-border">
            <h3 className="text-sm font-semibold text-foreground">
              Recent SMS Records
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <th className="text-left px-4 py-2.5 text-muted-foreground font-medium">
                    Recipient
                  </th>
                  <th className="text-left px-4 py-2.5 text-muted-foreground font-medium">
                    Sender ID
                  </th>
                  <th className="text-left px-4 py-2.5 text-muted-foreground font-medium">
                    Content
                  </th>
                  <th className="text-left px-4 py-2.5 text-muted-foreground font-medium">
                    Status
                  </th>
                  <th className="text-right px-4 py-2.5 text-muted-foreground font-medium">
                    Cost (₱)
                  </th>
                  <th className="text-right px-4 py-2.5 text-muted-foreground font-medium">
                    Sent
                  </th>
                </tr>
              </thead>
              <tbody>
                {client.records.map((r: any) => (
                  <tr
                    key={r.id}
                    className="border-b border-border/50 hover:bg-muted/20 transition-colors"
                  >
                    <td className="px-4 py-2 font-mono text-foreground">
                      {r.recipient}
                    </td>
                    <td className="px-4 py-2 text-foreground">
                      {r.senderId || "Generic SID"}
                    </td>
                    <td className="px-4 py-2 max-w-[180px] text-foreground">
                      <span className="line-clamp-1">
                        {r.messageContent || "—"}
                      </span>
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={`px-1.5 py-0.5 rounded ${RESULT_STYLES[r.sendResult] ?? ""}`}
                      >
                        {RESULT_LABELS[r.sendResult] ?? r.sendResult}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-primary">
                      ₱{r.cost.toFixed(2)}
                    </td>
                    <td className="px-4 py-2 text-right text-muted-foreground">
                      {new Date(r.createdAt).toLocaleString("en-PH", { timeZone: "Asia/Manila" })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Billing history */}
      {client.billing && client.billing.length > 0 && (
        <div className="bg-card border border-card-border rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-border">
            <h3 className="text-sm font-semibold text-foreground">
              Balance History
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/30">
                  <th className="text-left px-4 py-2.5 text-muted-foreground font-medium">
                    Type
                  </th>
                  <th className="text-right px-4 py-2.5 text-muted-foreground font-medium">
                    Amount (₱)
                  </th>
                  <th className="text-left px-4 py-2.5 text-muted-foreground font-medium">
                    Description
                  </th>
                  <th className="text-right px-4 py-2.5 text-muted-foreground font-medium">
                    Date
                  </th>
                </tr>
              </thead>
              <tbody>
                {client.billing.map((b: any) => (
                  <tr
                    key={b.id}
                    className="border-b border-border/50 hover:bg-muted/20 transition-colors"
                  >
                    <td className="px-4 py-2">
                      <span
                        className={`px-1.5 py-0.5 rounded capitalize ${b.type === "recharge" || b.amount < 0 ? "bg-green-500/10 text-green-700" : "bg-blue-500/10 text-blue-700"}`}
                      >
                        {b.type === "recharge" ? "Top-up" : b.amount < 0 ? "Refund" : "Charge"}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono">
                      {b.type === "sms" && b.amount > 0 ? "−" : "+"}₱{Math.abs(b.amount).toFixed(2)}
                    </td>
                    <td className="px-4 py-2 text-foreground">
                      {b.description}
                    </td>
                    <td className="px-4 py-2 text-right text-muted-foreground">
                      {new Date(b.createdAt).toLocaleString("en-PH", { timeZone: "Asia/Manila" })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Balance modal */}
      {balanceModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-card border border-card-border rounded-lg w-full max-w-sm shadow-xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h2 className="text-sm font-semibold text-foreground">
                Recharge / Adjust Balance (PHP)
              </h2>
              <button
                disabled={balanceSaving}
                onClick={() => setBalanceModal(false)}
              >
                <X className="w-4 h-4 text-muted-foreground" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-muted-foreground">
                Current:{" "}
                <span className="text-primary font-mono">
                  ₱{client.balance.toFixed(2)}
                </span>
              </p>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Amount (₱) — positive to add, negative to deduct
                </label>
                <PhpAmountInput
                  signed
                  label="Balance adjustment"
                  disabled={balanceSaving}
                  value={balanceAmount}
                  onValue={setBalanceAmount}
                  placeholder="e.g. 500 or -100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-muted-foreground mb-1">
                  Note / Reference
                </label>
                <input
                  type="text"
                  disabled={balanceSaving}
                  maxLength={300}
                  value={balanceNote}
                  onChange={(e) => setBalanceNote(e.target.value)}
                  placeholder="Payment reference..."
                  className="w-full bg-background border border-input rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50"
                />
              </div>
            </div>
            <div className="flex gap-2 px-5 py-4 border-t border-border">
              <button
                disabled={balanceSaving}
                onClick={() => setBalanceModal(false)}
                className="flex-1 px-3 py-2 rounded border border-border text-xs text-muted-foreground"
              >
                Cancel
              </button>
              <button
                onClick={handleBalanceAdjust}
                disabled={balanceSaving}
                className="flex-1 px-3 py-2 rounded bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 disabled:opacity-50"
              >
                {balanceSaving ? "Saving..." : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
