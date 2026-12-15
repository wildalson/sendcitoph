import { useState } from "react";
import {
  useListProducts,
  useCreateProduct,
  useDeleteProduct,
  getListProductsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Layers, X } from "lucide-react";
import { useLang } from "@/hooks/useLang";
import { ClientWallet, useClientSummary } from "@/components/ClientWallet";

const COLORS = [
  "#6d28d9",
  "#a855f7",
  "#2563eb",
  "#b45309",
  "#0f766e",
  "#b91c1c",
];

export default function WorkspacesPage() {
  const { t } = useLang();
  const qc = useQueryClient();
  const { data: products, isLoading } = useListProducts();
  const workspaces =
    products?.filter((p) => p.name.trim().toLowerCase() !== "account wallet") ??
    [];
  const wallet = useClientSummary();
  const createMut = useCreateProduct();
  const deleteMut = useDeleteProduct();

  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError(t("workspaceName") + " is required");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const autoSpid = `WS${Date.now()}`;
      await createMut.mutateAsync({
        data: { name: name.trim(), spid: autoSpid, type: "WS" },
      });
      qc.invalidateQueries({ queryKey: getListProductsQueryKey() });
      setShowForm(false);
      setName("");
    } catch (err: any) {
      setError(
        err?.data?.error || err?.message || "Failed to create workspace",
      );
    }
    setSaving(false);
  }

  async function handleDelete(id: number, wname: string) {
    if (!confirm(`Delete workspace "${wname}"? This cannot be undone.`)) return;
    setDeleteError("");
    try {
      await deleteMut.mutateAsync({ id });
      await qc.invalidateQueries({ queryKey: getListProductsQueryKey() });
    } catch (err) {
      const failure = err as { data?: { error?: string } };
      setDeleteError(failure?.data?.error ?? "Failed to delete workspace");
    }
  }

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-foreground">
            {t("workspaces")}
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t("workspacesSub")}
          </p>
        </div>
        <button
          onClick={() => {
            setShowForm(true);
            setName("");
            setError("");
          }}
          className="flex items-center gap-1.5 bg-primary text-primary-foreground text-xs font-semibold px-3 py-2 rounded hover:bg-primary/90 transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          {t("newWorkspace")}
        </button>
      </div>

      <ClientWallet wallet={wallet.data?.wallet} loading={wallet.isLoading} />
      {deleteError && (
        <p role="alert" className="text-xs text-destructive">
          {deleteError}
        </p>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <div
              key={i}
              className="bg-card border border-card-border rounded-lg p-4 animate-pulse"
            >
              <div className="h-4 bg-muted rounded w-2/3 mb-2" />
              <div className="h-3 bg-muted rounded w-1/3" />
            </div>
          ))}
        </div>
      ) : workspaces.length > 0 ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {workspaces.map((p, i) => (
            <div
              key={p.id}
              className="bg-card border border-card-border rounded-lg p-4 flex flex-col gap-3"
            >
              <div className="flex items-start justify-between">
                <div className="flex items-center gap-2">
                  <div
                    className="w-8 h-8 rounded-lg flex items-center justify-center"
                    style={{
                      backgroundColor: `${COLORS[i % COLORS.length]}20`,
                      border: `1px solid ${COLORS[i % COLORS.length]}40`,
                    }}
                  >
                    <Layers
                      className="w-4 h-4"
                      style={{ color: COLORS[i % COLORS.length] }}
                    />
                  </div>
                  <div>
                    <p className="text-sm font-semibold text-foreground">
                      {p.name}
                    </p>
                    <p className="text-xs text-muted-foreground">{p.type}</p>
                  </div>
                </div>
                <button
                  onClick={() => handleDelete(p.id, p.name)}
                  className="p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                  title={t("delete")}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="pt-2 border-t border-border/50 flex items-baseline justify-between gap-2 text-xs">
                <span className="text-muted-foreground">{t("created")}</span>
                <span className="text-foreground">
                  {new Date(p.createdAt).toLocaleDateString("en-PH", {
                    timeZone: "Asia/Manila",
                  })}
                </span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-card border border-card-border rounded-lg p-12 flex flex-col items-center gap-3 text-center">
          <Layers className="w-10 h-10 text-muted-foreground/40" />
          <p className="text-sm font-medium text-muted-foreground">
            {t("noWorkspaces")}
          </p>
          <p className="text-xs text-muted-foreground/60">
            {t("noWorkspacesSub")}
          </p>
          <button
            onClick={() => {
              setShowForm(true);
              setName("");
              setError("");
            }}
            className="mt-2 flex items-center gap-1.5 bg-primary text-primary-foreground text-xs font-semibold px-3 py-2 rounded hover:bg-primary/90 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            {t("createFirst")}
          </button>
        </div>
      )}

      {showForm && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4">
          <div className="bg-card border border-card-border rounded-lg w-full max-w-sm shadow-xl">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h2 className="text-sm font-semibold text-foreground">
                {t("newWorkspace")}
              </h2>
              <button onClick={() => setShowForm(false)}>
                <X className="w-4 h-4 text-muted-foreground hover:text-foreground" />
              </button>
            </div>
            <form onSubmit={handleCreate}>
              <div className="p-5 space-y-4">
                {error && (
                  <div className="px-3 py-2 rounded bg-destructive/10 border border-destructive/30 text-destructive text-xs">
                    {error}
                  </div>
                )}
                <div>
                  <label className="block text-xs font-medium text-muted-foreground mb-1">
                    {t("workspaceName")}{" "}
                    <span className="text-destructive">*</span>
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Marketing, OTP, Promotions"
                    autoFocus
                    className="w-full bg-background border border-input rounded px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:border-primary/50"
                  />
                </div>
              </div>
              <div className="flex gap-2 px-5 py-4 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="flex-1 px-3 py-2 rounded border border-border text-xs text-muted-foreground hover:text-foreground transition-colors"
                >
                  {t("cancel")}
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex-1 px-3 py-2 rounded bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors disabled:opacity-50"
                >
                  {saving ? t("saving") : t("createWorkspace")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
