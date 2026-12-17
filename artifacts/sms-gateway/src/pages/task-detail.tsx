import { ReportTime } from "@/components/ReportTime";
import { useParams, Link } from "wouter";
import {
  useGetTask,
  useListRecords,
  getListRecordsQueryKey,
} from "@workspace/api-client-react";
import {
  ArrowLeft,
  CheckCircle,
  XCircle,
  Send,
  TrendingUp,
} from "lucide-react";
import { DeliveryNote } from "@/components/DeliveryNote";
import { useLang } from "@/hooks/useLang";
import { useText } from "./login";
import { useAuth } from "@/hooks/useAuth";
import { useState } from "react";
import { can } from "@workspace/api-zod/permissions";
import { statusText } from "@workspace/api-zod/record-text";
import { workspaceParam } from "@/components/WorkspaceContext";
import { formatPhp } from "@/lib/amount";

const RESULT_STYLES: Record<string, string> = {
  accepted: "bg-green-500/10 text-green-700",
  delivered: "bg-green-500/10 text-green-700 border-green-500/20",
  failed: "bg-red-500/10 text-red-700 border-red-500/20",
};

export default function TaskDetailPage() {
  const params = useParams<{ id: string }>();
  const id = Number(params.id);
  const { lang, t } = useLang();
  const label = useText();
  const zh = lang === "zh";
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const pageSize = 50;
  const allowed = !!user && can(user, "viewDeliveryReports");
  const { data: task, isLoading } = useGetTask(id);
  const query = { taskId: id, page, pageSize };
  const { data: records, isError } = useListRecords(query, {
    query: { enabled: allowed, queryKey: getListRecordsQueryKey(query) },
  });
  const headers = [
    "Recipient|接收号码",
    "Sender ID|发送方 ID",
    "Status|发送状态",
    "Failure reason|失败原因",
    "Created time|创建时间",
    "Net charge|实扣金额",
  ].map((x) => label(x));
  const [recipient, sender, status, reason, created, amount] = headers;
  const returnTo =
    task && workspaceParam() === task.productId
      ? "/tasks?workspace=" + task.productId
      : "/tasks";

  if (isLoading) {
    return (
      <div className="p-6 max-w-5xl mx-auto">
        <div className="animate-pulse space-y-4">
          <div className="h-6 bg-muted rounded w-48" />
          <div className="h-32 bg-card rounded-lg" />
        </div>
      </div>
    );
  }

  if (!task) {
    return (
      <div className="p-6 max-w-5xl mx-auto text-center">
        <p className="text-muted-foreground">
          {label("Task not found.|未找到任务。")}
        </p>
        <Link href={returnTo}>
          <span className="text-primary text-sm mt-2 cursor-pointer inline-block">
            {label("Back to tasks|返回任务列表")}
          </span>
        </Link>
      </div>
    );
  }

  const stats = [
    {
      label: label("Total Recipients|接收号码数"),
      value: task.totalRecipients.toLocaleString(),
      icon: Send,
      color: "text-foreground",
    },
    {
      label: label("Sent Count|提交总数"),
      value: task.sentCount.toLocaleString(),
      icon: Send,
      color: "text-blue-700",
    },
    {
      label: label("Successful sends|提交成功"),
      value: task.successfulCount.toLocaleString(),
      icon: CheckCircle,
      color: "text-green-700",
    },
    {
      label: label("Failed|失败"),
      value: task.failedCount.toLocaleString(),
      icon: XCircle,
      color: "text-destructive",
    },
    {
      label: label("Success Rate|提交成功率"),
      value: `${task.successRate}%`,
      icon: TrendingUp,
      color: "text-amber-700",
    },
    {
      label: label("Billed cost|实扣金额"),
      value: formatPhp(task.cost),
      icon: TrendingUp,
      color: "text-primary",
    },
  ];

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-5">
      <div className="flex items-center gap-3">
        <Link href={returnTo}>
          <span className="p-1.5 rounded hover:bg-muted/60 text-muted-foreground hover:text-foreground transition-colors cursor-pointer inline-block">
            <ArrowLeft className="w-4 h-4" />
          </span>
        </Link>
        <div>
          <h1 className="text-base font-bold text-foreground">
            {zh && task.name === "Untitled broadcast"
              ? "未命名群发任务"
              : task.name}
          </h1>
          <p className="text-xs text-muted-foreground">
            {label("Task|任务")} #{task.id} · {task.productName} ·{" "}
            {new Date(task.createdAt).toLocaleString(zh ? "zh-CN" : "en-PH", {
              timeZone: "Asia/Manila",
            })}
          </p>
          {task.status === "pending" && task.scheduledAt && (
            <Link
              href="/studio/campaigns"
              className="mt-1 block text-xs font-medium text-primary"
            >
              {new Date(task.scheduledAt).toLocaleString(
                zh ? "zh-CN" : "en-PH",
                { timeZone: "Asia/Manila" },
              )}{" "}
              · {label("Manage schedule|管理定时任务")} →
            </Link>
          )}
        </div>
        <span
          className={`ml-auto px-2 py-0.5 rounded border text-xs capitalize ${
            task.status === "completed"
              ? "bg-green-500/10 text-green-700 border-green-500/20"
              : task.status === "failed"
                ? "bg-destructive/10 text-destructive border-destructive/20"
                : "bg-amber-500/10 text-amber-700 border-amber-500/20"
          }`}
        >
          {task.status === "cancelled"
            ? label("Cancelled|已取消")
            : t(task.status)}
        </span>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {stats.map((s) => {
          return (
            <div
              key={s.label}
              className="bg-card border border-card-border rounded-lg p-3"
            >
              <p className="text-xs text-muted-foreground mb-1">{s.label}</p>
              <p className={`text-xl font-bold font-mono ${s.color}`}>
                {s.value}
              </p>
            </div>
          );
        })}
      </div>

      {/* Message content */}
      <div className="bg-card border border-card-border rounded-lg p-4">
        <p className="text-xs font-medium text-muted-foreground mb-2">
          {label("Message content|短信内容")}
        </p>
        <p className="text-sm text-foreground font-mono bg-background rounded px-3 py-2 border border-border">
          {task.messageContent}
        </p>
      </div>
      {allowed && (
        <div className="bg-card border border-card-border rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <h3 className="text-sm font-semibold text-foreground">
              {label("Message records|发送记录")} ({records?.total ?? "—"})
            </h3>
            {records && records.total > pageSize && (
              <div className="flex items-center gap-3 text-sm">
                <button
                  disabled={page <= 1}
                  className="text-primary disabled:opacity-40"
                  onClick={() => setPage(page - 1)}
                >
                  {label("Previous|上一页")}
                </button>
                {page} / {Math.ceil(records.total / pageSize)}
                <button
                  disabled={page * pageSize >= records.total}
                  className="text-primary disabled:opacity-40"
                  onClick={() => setPage(page + 1)}
                >
                  {label("Next|下一页")}
                </button>
              </div>
            )}
          </div>
          {isError ? (
            <p role="alert" className="p-4">
              {label("Unable to load records.|无法加载发送记录。")}
            </p>
          ) : !records?.data.length ? (
            <p className="p-4 text-muted-foreground">
              {records ? t("noData") : "…"}
            </p>
          ) : (
            <div data-report="detail">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/30">
                    {headers.map((header, i) => (
                      <th
                        key={header}
                        scope="col"
                        style={{
                          width: [154, 142, 142, undefined, 154, 114][i],
                        }}
                        className="text-left last:text-right px-4 py-2.5 text-muted-foreground font-medium"
                      >
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {records.data.map((r) => (
                    <tr
                      key={r.id}
                      className="border-b border-border/50 hover:bg-muted/20 transition-colors"
                    >
                      <td
                        data-label={recipient}
                        className="recipient px-4 py-2.5 font-mono"
                      >
                        {r.recipient}
                      </td>
                      <td data-label={sender} className="px-4 py-2.5">
                        {!r.senderId || r.senderId === "Generic SID"
                          ? label("Generic SID|通用 SID")
                          : r.senderId}
                      </td>
                      <td data-label={status} className="px-4 py-2.5">
                        <span
                          className={
                            "px-1.5 py-0.5 rounded border text-xs " +
                            (RESULT_STYLES[r.sendResult] ?? "bg-muted")
                          }
                        >
                          {statusText(r.sendResult, zh)}
                        </span>
                      </td>
                      <td data-label={reason} className="wide px-4 py-2.5">
                        {r.failReason ? (
                          <DeliveryNote reason={r.failReason} />
                        ) : (
                          "—"
                        )}
                      </td>
                      <td
                        data-label={created}
                        className="px-4 py-2.5 text-muted-foreground"
                      >
                        <ReportTime value={r.createdAt} zh={zh} seconds />
                      </td>
                      <td
                        data-label={amount}
                        className="px-4 py-2.5 text-right font-mono"
                      >
                        {formatPhp(r.cost)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
