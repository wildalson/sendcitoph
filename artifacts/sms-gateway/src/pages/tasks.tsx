import { workspaceParam } from "@/components/WorkspaceContext";
import { useState } from "react";
import { Link } from "wouter";
import {
  useListTasks,
  useDeleteTask,
  useListProducts,
} from "@workspace/api-client-react";
import { Plus, Trash2, Eye, ChevronLeft, ChevronRight } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { getListTasksQueryKey } from "@workspace/api-client-react";
import { can } from "@workspace/api-zod/permissions";
import { useAuth } from "@/hooks/useAuth";
import { useLang } from "@/hooks/useLang";
import { displaySendTime } from "@/lib/schedule";

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-amber-500/10 text-amber-700 border-amber-500/20",
  sending: "bg-blue-500/10 text-blue-700 border-blue-500/20",
  completed: "bg-green-500/10 text-green-700 border-green-500/20",
  failed: "bg-destructive/10 text-destructive border-destructive/20",
  cancelled: "bg-muted text-muted-foreground border-border",
};

export default function TasksPage() {
  const { t, lang } = useLang();
  const { user } = useAuth();
  const canSend = !!user && can(user, "sendSms");
  const [error, setError] = useState("");
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [productFilter, setProductFilter] = useState<number | undefined>(
    workspaceParam,
  );
  const pageSize = 20;

  const qc = useQueryClient();
  const { data, isLoading } = useListTasks(
    {
      page,
      pageSize,
      status: (statusFilter as any) || undefined,
      productId: productFilter,
    },
    {
      query: {
        queryKey: getListTasksQueryKey({
          page,
          pageSize,
          status: (statusFilter as any) || undefined,
          productId: productFilter,
        }),
      },
    },
  );
  const { data: products } = useListProducts();
  const deleteMut = useDeleteTask();

  async function handleDelete(id: number) {
    if (!confirm(lang === "zh" ? "确定删除该任务吗？" : "Delete this task?"))
      return;
    setError("");
    try {
      await deleteMut.mutateAsync({ id });
      await qc.invalidateQueries({ queryKey: getListTasksQueryKey() });
    } catch (e: any) {
      setError(e.data?.error ?? e.message);
    }
  }

  const totalPages = data ? Math.ceil(data.total / pageSize) : 1;

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-4">
      {!!productFilter && (
        <Link
          className="text-sm text-primary font-medium"
          href={"/workspaces/" + productFilter}
        >
          ←{" "}
          {products?.find((p) => p.id === productFilter)?.name ??
            t("workspace")}
        </Link>
      )}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-foreground">{t("smsTasks")}</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t("smsTasksSub")}
          </p>
        </div>
        {canSend && (
          <Link
            href={
              productFilter
                ? "/tasks/new?workspace=" + productFilter
                : "/tasks/new"
            }
          >
            <span className="inline-flex items-center gap-1.5 bg-primary text-primary-foreground text-xs font-semibold px-3 py-2 rounded hover:bg-primary/90 transition-colors cursor-pointer">
              <Plus className="w-3.5 h-3.5" />
              {t("createTask")}
            </span>
          </Link>
        )}
      </div>
      {error && (
        <p role="alert">
          {error}{" "}
          <Link className="text-primary" href="/studio/campaigns">
            {lang === "en" ? "Go to Campaigns" : "前往群发任务"}
          </Link>
        </p>
      )}

      {/* Filters */}
      <div className="flex flex-wrap gap-2">
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="bg-card border border-border rounded px-2 py-1.5 text-xs text-foreground focus:outline-none focus:border-primary/50"
        >
          <option value="">{t("allStatuses")}</option>
          <option value="pending">{t("pending")}</option>
          <option value="sending">{t("sending")}</option>
          <option value="completed">{t("completed")}</option>
          <option value="failed">{t("failed")}</option>
          <option value="cancelled">
            {lang === "en" ? "Cancelled" : "已取消"}
          </option>
        </select>
        <select
          value={productFilter ?? ""}
          onChange={(e) => {
            setProductFilter(
              e.target.value ? Number(e.target.value) : undefined,
            );
            setPage(1);
          }}
          className="bg-card border border-border rounded px-2 py-1.5 text-xs text-foreground focus:outline-none focus:border-primary/50"
        >
          <option value="">{t("allWorkspaces")}</option>
          {products
            ?.filter((p) => p.name.trim().toLowerCase() !== "account wallet")
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
      </div>

      {/* Table */}
      <div className="bg-card border border-card-border rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/30">
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  {t("id")}
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  {t("taskName")}
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  {t("workspace")}
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  {t("status")}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {t("total")}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {t("sent")}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {t("successful")}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {t("failed")}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {t("costPhp")}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {t("created")}
                </th>
                <th className="text-center px-4 py-3 text-muted-foreground font-medium">
                  {t("actions")}
                </th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="border-b border-border/50">
                    {Array.from({ length: 11 }).map((_, j) => (
                      <td key={j} className="px-4 py-3">
                        <div className="h-3 bg-muted rounded animate-pulse" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : data?.data.length === 0 ? (
                <tr>
                  <td
                    colSpan={11}
                    className="px-4 py-12 text-center text-muted-foreground"
                  >
                    {t("noTasks")}{" "}
                    {canSend && (
                      <Link
                        href={
                          productFilter
                            ? "/tasks/new?workspace=" + productFilter
                            : "/tasks/new"
                        }
                      >
                        <span className="text-primary cursor-pointer">
                          {t("createOne")}
                        </span>
                      </Link>
                    )}
                  </td>
                </tr>
              ) : (
                data?.data.map((task) => (
                  <tr
                    key={task.id}
                    className="border-b border-border/50 hover:bg-muted/20 transition-colors"
                  >
                    <td className="px-4 py-3 font-mono text-muted-foreground">
                      {task.id}
                    </td>
                    <td className="px-4 py-3 font-medium text-foreground max-w-[200px] truncate">
                      {lang === "zh" && task.name === "Untitled broadcast"
                        ? "未命名群发任务"
                        : task.name}
                      {task.status === "pending" && task.scheduledAt && (
                        <Link
                          href="/studio/campaigns"
                          className="block whitespace-normal text-xs font-medium text-primary"
                        >
                          {displaySendTime(new Date(task.scheduledAt))}
                        </Link>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">
                        {task.productName}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-1.5 py-0.5 rounded border ${STATUS_STYLES[task.status]}`}
                      >
                        {task.status === "cancelled"
                          ? lang === "en"
                            ? "Cancelled"
                            : "已取消"
                          : t(task.status) || task.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      {task.totalRecipients.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-blue-700">
                      {task.sentCount.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-green-700">
                      {task.successfulCount.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-destructive">
                      {task.failedCount.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right font-mono">
                      ₱{task.cost.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right text-muted-foreground">
                      {new Date(task.createdAt).toLocaleString(
                        lang === "zh" ? "zh-CN" : "en-PH",
                        {
                          timeZone: "Asia/Manila",
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        },
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-center gap-1">
                        <Link
                          href={
                            "/tasks/" +
                            task.id +
                            (productFilter ? "?workspace=" + productFilter : "")
                          }
                        >
                          <span className="p-1.5 rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground transition-colors cursor-pointer inline-block">
                            <Eye className="w-3.5 h-3.5" />
                          </span>
                        </Link>
                        {!task.sentCount && task.status !== "cancelled" && (
                          <button
                            aria-label={t("delete")}
                            onClick={() => handleDelete(task.id)}
                            className="p-1.5 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {data && data.total > pageSize && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-border">
            <span className="text-xs text-muted-foreground">
              {(page - 1) * pageSize + 1}–
              {Math.min(page * pageSize, data.total)}
              {lang === "zh" ? " / 共 " : " of "}
              {data.total}
              {lang === "zh" ? " 条" : ""}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="p-1.5 rounded hover:bg-muted/60 disabled:opacity-40 disabled:cursor-not-allowed text-muted-foreground"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs text-muted-foreground px-2">
                {page} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="p-1.5 rounded hover:bg-muted/60 disabled:opacity-40 disabled:cursor-not-allowed text-muted-foreground"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
