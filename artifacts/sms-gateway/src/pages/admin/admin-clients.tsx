import { PhpAmountInput } from "./PhpAmountInput";
import {
  ClientPasswordField,
  LoginReview,
  type NewLogin,
  passwordValid,
} from "./ClientAccess";
import { pendingAdjustment, adjustClientWallet } from "./admin-client-wallet";
import { useEffect, useState } from "react";
import { Link } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { Plus, Search, Trash2, Eye, X, Plug } from "lucide-react";

const DEFAULT_PERMS = {
  sendSms: true,
  sendBulkSms: true,
  uploadContacts: false,
  viewDeliveryReports: true,
  accessApiCredentials: false,
  useSenderId: true,
  exportReports: true,
};

interface ClientForm {
  username: string;
  password: string;
  phone: string;
  companyName: string;
  smsRate: number;
  balance: number;
  permissions: typeof DEFAULT_PERMS;
}

const EMPTY_FORM: ClientForm = {
  username: "",
  password: "",
  phone: "",
  companyName: "",
  smsRate: 0.25,
  balance: 0,
  permissions: { ...DEFAULT_PERMS },
};

export default function AdminClients() {
  const { token, user } = useAuth();
  const [clients, setClients] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");

  const [showForm, setShowForm] = useState(false);
  const [review, setReview] = useState<NewLogin | null>(null);
  const [form, setForm] = useState<ClientForm>(EMPTY_FORM);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);

  const [balanceModal, setBalanceModal] = useState<{
    id: number;
    username: string;
    balance: number;
    reserved: number;
  } | null>(null);
  const [balanceAmount, setBalanceAmount] = useState("");
  const [balanceNote, setBalanceNote] = useState("");
  const [balanceSaving, setBalanceSaving] = useState(false);

  async function loadClients() {
    setLoading(true);
    const r = await fetch("/api/admin/clients", {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await r.json();
    setClients(Array.isArray(data) ? data : []);
    setLoading(false);
  }

  useEffect(() => {
    loadClients();
  }, [token]);

  function closeCreate() {
    setShowForm(false);
    setForm(EMPTY_FORM);
    setFormError("");
  }

  async function handleCreate() {
    if (saving || !token) return;
    if (!form.username || !form.password) {
      setFormError("Username and password are required");
      return;
    }
    if (!passwordValid(form.password)) {
      setFormError("Use at least 10 characters, up to 72 UTF-8 bytes.");
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      const r = await fetch("/api/admin/clients", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(form),
      });
      const data = await r.json();
      if (!r.ok) {
        setFormError(data.error ?? "Could not create client");
        return;
      }
      if (!data.username) throw Error();
      closeCreate();
      setReview({ username: data.username, password: form.password });
      loadClients();
    } catch {
      setFormError("Could not confirm account creation. Check the client list before trying again.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: number, username: string) {
    if (!confirm(`Delete client "${username}"? This cannot be undone.`)) return;
    const response = await fetch(`/api/admin/clients/${id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      alert(data.error || "Unable to delete client");
      return;
    }
    loadClients();
  }

  async function handleBalanceAdjust() {
    if (!balanceModal) return;
    if (!user || !token || balanceSaving) return;
    setBalanceSaving(true);
    try {
      await adjustClientWallet(
        user.id,
        balanceModal.id,
        token,
        balanceAmount,
        balanceNote,
      );
      setBalanceModal(null);
      setBalanceAmount("");
      setBalanceNote("");
      loadClients();
    } catch (error) {
      alert(
        error instanceof Error ? error.message : "Balance adjustment failed",
      );
    } finally {
      setBalanceSaving(false);
    }
  }

  const filtered = clients.filter(
    (c) =>
      c.username.toLowerCase().includes(search.toLowerCase()) ||
      (c.companyName ?? "").toLowerCase().includes(search.toLowerCase()) ||
      (c.email ?? "").toLowerCase().includes(search.toLowerCase()),
  );

  const PERM_LABELS: Record<string, string> = {
    sendSms: "Send SMS",
    sendBulkSms: "Bulk SMS",
    uploadContacts: "Upload Contacts",
    viewDeliveryReports: "Delivery Reports",
    accessApiCredentials: "Assigned API access",
    useSenderId: "Sender ID",
    exportReports: "Export Reports",
  };

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-foreground">
            Client Management
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {clients.length} registered client accounts
          </p>
        </div>
        <button
          onClick={() => {
            setShowForm(true);
            setForm(EMPTY_FORM);
            setFormError("");
          }}
          className="flex items-center gap-1.5 bg-primary text-primary-foreground text-xs font-semibold px-3 py-2 rounded hover:bg-primary/90 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          New Client
        </button>
      </div>

      <div className="relative w-72">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by username, company, email..."
          className="w-full pl-9 pr-3 py-1.5 bg-card border border-border rounded text-xs text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:border-primary/50"
        />
      </div>

      <div className="bg-card border border-card-border rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/30">
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  Username
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  Company
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  Email
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  Account
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  Provider routes
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  Balance (₱)
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  Rate/segment (₱)
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  Joined
                </th>
                <th className="text-center px-4 py-3 text-muted-foreground font-medium">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 4 }).map((_, i) => (
                  <tr key={i} className="border-b border-border/50">
                    {Array.from({ length: 9 }).map((_, j) => (
                      <td key={j} className="px-4 py-3">
                        <div className="h-3 bg-muted rounded animate-pulse" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : filtered.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-12 text-center text-muted-foreground"
                  >
                    {search
                      ? "No clients match your search"
                      : "No clients yet. Create one to get started."}
                  </td>
                </tr>
              ) : (
                filtered.map((c) => (
                  <tr
                    key={c.id}
                    className="border-b border-border/50 hover:bg-muted/20 transition-colors"
                  >
                    <td className="px-4 py-2.5 font-medium text-foreground">
                      <Link
                        href={`/admin/clients/${c.id}`}
                        className="text-primary hover:underline"
                      >
                        {c.username}
                      </Link>
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {c.companyName ?? "—"}
                    </td>
                    <td className="px-4 py-2.5 text-muted-foreground">
                      {c.email || "—"}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`px-1.5 py-0.5 rounded border text-xs ${c.status === "active" ? "bg-green-500/10 text-green-700 border-green-500/20" : "bg-destructive/10 text-destructive border-destructive/20"}`}
                      >
                        {c.status}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <Link
                        href={`/admin/clients/${c.id}/studio/gateways`}
                        className="text-primary hover:underline"
                      >
                        Manage provider routes
                      </Link>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-primary">
                      ₱{c.balance.toFixed(2)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono">
                      ₱{c.smsRate.toFixed(2)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-muted-foreground">
                      {new Date(c.createdAt).toLocaleDateString("en-PH", { timeZone: "Asia/Manila" })}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center justify-center gap-1">
                        <Link href={`/admin/clients/${c.id}`}>
                          <span
                            className="p-1.5 rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground cursor-pointer inline-block transition-colors"
                            title="View details"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </span>
                        </Link>
                        <Link
                          href={`/admin/clients/${c.id}/studio/gateways`}
                          title="Configure provider routes"
                          className="p-1.5 rounded hover:bg-primary/10 text-muted-foreground hover:text-primary transition-colors"
                        >
                          <Plug className="w-3.5 h-3.5" />
                        </Link>
                        <button
                          onClick={() => {
                            setBalanceModal({
                              id: c.id,
                              username: c.username,
                              balance: c.balance,
                              reserved: c.reservedBalance,
                            });
                            const pending =
                              user && pendingAdjustment(user.id, c.id);
                            setBalanceAmount(pending?.amount ?? "");
                            setBalanceNote(pending?.description ?? "");
                          }}
                          className="p-1.5 rounded hover:bg-amber-500/10 text-muted-foreground hover:text-amber-700 transition-colors"
                          title="Add funds or deduct from balance"
                        >
                          <span className="flex items-center gap-1 whitespace-nowrap font-semibold text-primary"><Plus className="w-3.5 h-3.5" />Add funds</span>
                        </button>
                        <button
                          onClick={() => handleDelete(c.id, c.username)}
                          className="p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {review && <LoginReview login={review} onClose={setReview} />}

      {/* Create client modal */}
      {showForm && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-card border border-card-border rounded-lg w-full max-w-lg shadow-xl my-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h2 className="text-sm font-semibold text-foreground">
                Create Client Account
              </h2>
              <button onClick={closeCreate} disabled={saving} aria-label="Close">
                <X className="w-4 h-4 text-muted-foreground hover:text-foreground" />
              </button>
            </div>
            <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto">
              {formError && (
                <div className="px-3 py-2 rounded bg-destructive/10 border border-destructive/30 text-destructive text-xs">
                  {formError}
                </div>
              )}
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                  Account Information
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {(["username", "password", "phone", "companyName"] as const).map((key) =>
                    key === "password" ? (
                      <ClientPasswordField
                        key={key}
                        label="Password *"
                        value={form.password}
                        disabled={saving}
                        onChange={(password) => setForm((f) => ({ ...f, password }))}
                      />
                    ) : (
                      <label key={key} className="min-w-0">
                        <span className="block text-xs font-medium text-muted-foreground mb-1">
                          { { username: "Username *", phone: "Phone", companyName: "Company Name" }[key] }
                        </span>
                        <input
                          type="text"
                          disabled={saving}
                          autoComplete={key === "username" ? "off" : undefined}
                          value={form[key]}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, [key]: e.target.value }))
                          }
                          className="w-full bg-background border border-input rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50"
                        />
                      </label>
                    ),
                  )}
                  <div>
                    <label className="block text-xs font-medium text-muted-foreground mb-1">
                      SMS rate (₱/segment)
                    </label>
                    <PhpAmountInput
                      label="SMS rate"
                      value={form.smsRate}
                      onValue={(amount) =>
                        setForm((f) => ({
                          ...f,
                          smsRate: parseFloat(amount) || 0,
                        }))
                      }
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-muted-foreground mb-1">
                      Initial Balance (₱)
                    </label>
                    <PhpAmountInput
                      label="Opening balance"
                      value={form.balance}
                      onValue={(amount) =>
                        setForm((f) => ({
                          ...f,
                          balance: parseFloat(amount) || 0,
                        }))
                      }
                    />
                  </div>
                </div>
              </div>
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">
                  Permissions
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  {Object.entries(PERM_LABELS).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex items-center gap-2 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={(form.permissions as any)[key] ?? false}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            permissions: {
                              ...f.permissions,
                              [key]: e.target.checked,
                            },
                          }))
                        }
                        className="w-3.5 h-3.5 accent-primary"
                      />
                      <span className="text-xs text-foreground">{label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex gap-2 px-5 py-4 border-t border-border">
              <button
                onClick={closeCreate}
                disabled={saving}
                className="flex-1 px-3 py-2 rounded border border-border text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleCreate}
                disabled={saving}
                className="flex-1 px-3 py-2 rounded bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50"
              >
                {saving ? "Creating..." : "Create Client"}
              </button>
            </div>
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
                onClick={() => setBalanceModal(null)}
              >
                <X className="w-4 h-4 text-muted-foreground" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <p className="text-xs text-muted-foreground">
                Client:{" "}
                <span className="text-foreground font-medium">
                  {balanceModal.username}
                </span>
              </p>
              <p className="text-xs text-muted-foreground">
                Current balance:{" "}
                <span className="text-primary font-mono">
                  ₱{balanceModal.balance.toFixed(2)} · available ₱
                  {(balanceModal.balance - balanceModal.reserved).toFixed(2)}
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
                  placeholder="Payment reference, reason..."
                  className="w-full bg-background border border-input rounded px-3 py-2 text-sm text-foreground focus:outline-none focus:border-primary/50"
                />
              </div>
            </div>
            <div className="flex gap-2 px-5 py-4 border-t border-border">
              <button
                disabled={balanceSaving}
                onClick={() => setBalanceModal(null)}
                className="flex-1 px-3 py-2 rounded border border-border text-xs text-muted-foreground hover:text-foreground"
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
