import { useParams, Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { useText } from "@/pages/login";
import { useWorkspaceUsage } from "@/components/WorkspaceContext";
import { formatPhp } from "@/lib/amount";
import { can } from "@workspace/api-zod/permissions";
import { useState } from "react";
import {
  useListProducts,
  useListTasks,
  useUpdateProduct,
  type Product,
  useCreateProduct,
  useDeleteProduct,
  getListProductsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Plus,
  Trash2,
  Layers,
  X,
  ArrowRight,
  Pencil,
  Send,
  Receipt,
  History,
  MessagesSquare,
} from "lucide-react";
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
  const { t, lang } = useLang();
  const zh = lang === "zh";
  const { id } = useParams<{ id?: string }>();
  const [, go] = useLocation();
  const [search, setSearch] = useState("");
  const qc = useQueryClient();
  const { data: products, isLoading, isError } = useListProducts();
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
      setError(zh ? "请输入工作区名称" : "Workspace name is required");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const autoSpid = `WS${Date.now()}`;
      const created = await createMut.mutateAsync({
        data: { name: name.trim(), spid: autoSpid, type: "WS" },
      });
      await qc.invalidateQueries({ queryKey: getListProductsQueryKey() });
      go("/workspaces/" + created.id);
      setShowForm(false);
      setName("");
    } catch (err: any) {
      setError(
        zh
          ? "无法创建工作区，请检查名称后重试。"
          : err?.data?.error || err?.message || "Failed to create workspace",
      );
    }
    setSaving(false);
  }

  async function handleDelete(id: number, wname: string) {
    if (
      !confirm(
        zh
          ? "确定删除工作区“" + wname + "”吗？此操作无法撤销。"
          : `Delete workspace "${wname}"? This cannot be undone.`,
      )
    )
      return;
    setDeleteError("");
    try {
      await deleteMut.mutateAsync({ id });
      await qc.invalidateQueries({ queryKey: getListProductsQueryKey() });
    } catch (err) {
      const failure = err as { data?: { error?: string } };
      setDeleteError(
        zh
          ? "无法删除，请检查工作区是否存在发送记录、账单、余额或 API 绑定。"
          : (failure?.data?.error ?? "Failed to delete workspace"),
      );
    }
  }

  if (isError)
    return (
      <p role="alert" className="p-6">
        {zh
          ? "工作区加载失败，请刷新重试。"
          : "Could not load workspaces. Please refresh."}
      </p>
    );
  if (id && !isLoading) {
    const project = workspaces.find((w) => w.id === Number(id));
    if (!project)
      return (
        <div className="p-6">
          <p>{zh ? "工作区不存在或您无权访问。" : "Workspace unavailable."}</p>
          <Link href="/workspaces" className="text-primary">
            ← {t("workspaces")}
          </Link>
        </div>
      );
    return <WorkspaceDetail key={id} project={project} projects={workspaces} />;
  }
  const matches = workspaces.filter((p) =>
    (p.name + " " + p.id).toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <div className="p-5 max-w-5xl mx-auto space-y-5">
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
      {workspaces.length > 0 && (
        <input
          type="search"
          className="w-full border bg-card px-3 py-2 rounded-lg text-sm"
          aria-label={t("search")}
          placeholder={
            zh ? "按工作区名称或编号搜索" : "Search by workspace name or ID"
          }
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      )}
      {workspaces.length > 0 && !matches.length && <p>{t("noData")}</p>}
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
          {matches.map((p, i) => (
            <div
              key={p.id}
              className="relative bg-card border border-card-border rounded-xl p-4 flex flex-col gap-3 transition hover:shadow-sm hover:border-primary/50 focus-within:ring-2 focus-within:ring-primary"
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
                  <div className="min-w-0">
                    <Link
                      href={"/workspaces/" + p.id}
                      className="text-sm font-semibold text-foreground break-all after:absolute after:inset-0 after:rounded-xl"
                    >
                      {p.name}
                    </Link>
                    <p className="text-xs text-muted-foreground mt-1">
                      ID · {p.id}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => handleDelete(p.id, p.name)}
                  className="relative z-10 p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                  title={t("delete")}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="pt-2 border-t border-border/50 flex items-baseline justify-between gap-2 text-xs">
                <span className="text-muted-foreground">{t("created")}</span>
                <span className="text-foreground">
                  {new Date(p.createdAt).toLocaleDateString(
                    zh ? "zh-CN" : "en-PH",
                    {
                      timeZone: "Asia/Manila",
                    },
                  )}
                </span>
              </div>
              <span className="flex items-center gap-2 text-primary font-semibold text-xs">
                {zh ? "进入工作区" : "Open workspace"} <ArrowRight size={14} />
              </span>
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
                    maxLength={160}
                    placeholder={
                      zh
                        ? "例如，验证码、会员通知、营销推广"
                        : "e.g. Marketing, OTP, Promotions"
                    }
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

function WorkspaceDetail({
  project,
  projects,
}: {
  project: Product;
  projects: Product[];
}) {
  const { user } = useAuth();
  const { lang, t } = useLang();
  const label = useText();
  const zh = lang === "zh";
  const [, go] = useLocation();
  const qc = useQueryClient();
  const update = useUpdateProduct();
  const [editing, edit] = useState(false);
  const [name, setName] = useState(project.name);
  const [error, showError] = useState("");
  const id = project.id;
  const usage = useWorkspaceUsage(id);
  const stats = usage.data;
  const { data: tasks, isError } = useListTasks({
    productId: id,
    pageSize: 5,
    page: 1,
  });
  const actions = [
    {
      to: "/tasks/new",
      icon: Send,
      text: "Compose SMS|发送短信",
      visible: user && can(user, "sendSms"),
    },
    {
      to: "/tasks",
      icon: History,
      text: "Task history|任务历史",
      visible: true,
    },
    {
      to: "/records",
      icon: MessagesSquare,
      text: "Message records|发送记录",
      visible: user && can(user, "viewDeliveryReports"),
    },
    {
      to: "/billing",
      icon: Receipt,
      text: "Billing details|费用明细",
      visible: true,
    },
  ];
  async function rename(e: React.FormEvent) {
    e.preventDefault();
    showError("");
    try {
      await update.mutateAsync({
        id,
        data: { name: name.trim(), spid: project.spid, type: project.type },
      });
      await qc.invalidateQueries({ queryKey: getListProductsQueryKey() });
      await qc.invalidateQueries({ queryKey: ["/api/tasks"] });
      edit(false);
    } catch {
      showError(
        label(
          "Unable to rename. Check the name or ask your administrator about an API-linked workspace.|重命名失败，请检查名称。已绑定 API 的工作区需由管理员修改。",
        ),
      );
    }
  }
  return (
    <div className="mx-auto max-w-5xl p-5 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <Link href="/workspaces" className="text-primary text-sm font-medium">
          ← {t("workspaces")}
        </Link>
        <select
          aria-label={label("Switch workspace|切换工作区")}
          className="max-w-[55%] rounded-lg border bg-card px-3 py-2 text-sm"
          value={id}
          onChange={(e) => go("/workspaces/" + e.target.value)}
        >
          {projects.map((w) => (
            <option value={w.id} key={w.id}>
              {w.name} · {w.id}
            </option>
          ))}
        </select>
      </div>
      <section className="rounded-xl border bg-card p-5 space-y-4">
        {editing ? (
          <form
            className="flex flex-wrap items-center gap-3 text-sm"
            onSubmit={rename}
          >
            <input
              aria-label={t("workspaceName")}
              required
              autoFocus
              maxLength={160}
              className="border rounded-lg px-3 py-2 grow min-w-0"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <button
              className="bg-primary text-primary-foreground rounded-lg px-4 py-2"
              disabled={update.isPending || !name.trim()}
            >
              {t("save")}
            </button>
            <button
              type="button"
              onClick={() => {
                edit(false);
                showError("");
              }}
            >
              {t("cancel")}
            </button>
          </form>
        ) : (
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-bold break-all">{project.name}</h1>
            <button
              className="inline-flex items-center gap-1 text-primary text-xs shrink-0"
              onClick={() => {
                setName(project.name);
                edit(true);
              }}
            >
              <Pencil size={14} />
              {label("Rename|重命名")}
            </button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          ID · {id}　{t("created")} ·{" "}
          {new Date(project.createdAt).toLocaleDateString(
            zh ? "zh-CN" : "en-PH",
            { timeZone: "Asia/Manila" },
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          {actions
            .filter((a) => a.visible)
            .map(({ to, icon: Icon, text }) => (
              <Link
                key={to}
                href={to + "?workspace=" + id}
                className={
                  "rounded-lg px-3 py-2 text-sm font-medium flex items-center gap-2 " +
                  (to === "/tasks/new"
                    ? "bg-primary text-primary-foreground"
                    : "border text-primary hover:bg-muted")
                }
              >
                <Icon size={15} />
                {label(text)}
              </Link>
            ))}
        </div>
      </section>
      <section className="space-y-3">
        <h2 className="text-base font-semibold">
          {label("Workspace usage · All time|工作区用量 · 累计")}
        </h2>
        {usage.isError ? (
          <p role="alert">{label("Usage unavailable|用量数据加载失败")}</p>
        ) : (
          <div className="grid gap-3 grid-cols-2 md:grid-cols-4">
            {[
              [t("successful"), stats?.totalSuccessful],
              [t("failed"), stats?.totalFailed],
              [label("Billed segments|计费条数"), stats?.totalMessages],
              [
                label("Net charges|实扣金额"),
                formatPhp(stats?.totalExpenseExact ?? stats?.totalExpense),
              ],
            ].map(([k, v]) => (
              <div key={k} className="bg-card border rounded-xl p-4">
                <p className="text-xs text-muted-foreground">{k}</p>
                <p className="font-semibold text-xl mt-1 tabular-nums break-all">
                  {v ?? "—"}
                </p>
              </div>
            ))}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          {label(
            "Usage and tasks are tracked per workspace. All workspaces share the account balance, contacts and assigned gateways.|工作区按项目统计发送任务和费用。各工作区共用账户余额、联系人和管理员分配的网关。",
          )}
        </p>
      </section>
      <section className="border rounded-xl bg-card overflow-hidden">
        <h2 className="font-semibold px-4 py-3">
          {label("Recent tasks|最近任务")}
        </h2>
        {isError ? (
          <p className="p-4">{label("Could not load tasks|任务加载失败")}</p>
        ) : tasks?.data.length ? (
          tasks.data.map((task) => (
            <Link
              key={task.id}
              href={"/tasks/" + task.id + "?workspace=" + id}
              className="flex items-center gap-3 px-4 py-3 border-t text-sm hover:bg-muted/40"
            >
              <span className="grow text-primary truncate">
                {zh && task.name === "Untitled broadcast"
                  ? "未命名群发任务"
                  : task.name}
              </span>
              <span className="text-xs text-muted-foreground">
                {task.status === "cancelled"
                  ? label("Cancelled|已取消")
                  : t(task.status)}
              </span>
              <span className="tabular-nums">{formatPhp(task.cost)}</span>
              <ArrowRight size={13} />
            </Link>
          ))
        ) : (
          <p className="p-4 text-sm text-muted-foreground">
            {tasks
              ? label("No tasks in this workspace yet.|此工作区暂无发送任务。")
              : "…"}
          </p>
        )}
      </section>
    </div>
  );
}
