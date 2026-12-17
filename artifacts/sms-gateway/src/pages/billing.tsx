import {
  workspaceParam,
  useWorkspaceUsage,
} from "@/components/WorkspaceContext";
import { Link } from "wouter";
import { amountText } from "@/lib/amount";
import { can } from "@workspace/api-zod/permissions";
import { useAuth } from "@/hooks/useAuth";
import { useState } from "react";
import {
  useListBilling,
  getListBillingQueryKey,
  useListProducts,
  type BillingRecord,
  type BillingListResponse,
} from "@workspace/api-client-react";
import { ChevronLeft, ChevronRight, Download } from "lucide-react";
import { useLang } from "@/hooks/useLang";
import {
  ClientWallet,
  formatPhp,
  useClientSummary,
} from "@/components/ClientWallet";

interface LedgerEntry extends BillingRecord {
  amountExact?: string;
  balanceAfter?: string | null;
}

function entryKind(row: LedgerEntry) {
  if (row.type === "sms" && row.messageCount < 0) return "refund";
  if (row.type === "sms") return row.messageCount > 0 ? "sms" : "deduction";
  return row.amount < 0 ? "deduction" : "recharge";
}

function walletChange(row: LedgerEntry) {
  const amount = row.amountExact ?? row.amount.toFixed(6);
  if (entryKind(row) === "refund") return amount.replace(/^-/, "");
  return row.type === "sms" &&
    !amount.startsWith("-") &&
    !/^0(?:\.0+)?$/.test(amount)
    ? `-${amount}`
    : amount;
}

function csvText(value: string) {
  const safe = /^[\t\r\n]|^\s*[=+@-]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function billingText(value: string, zh: boolean) {
  if (!zh) return value;
  const names = new Map([
    ["SMS usage charge", "短信发送扣费"],
    ["Unsent SMS refund", "未发送短信退款"],
    ["Failed SMS refund", "发送失败退款"],
    ["Account wallet", "账户余额"],
    ["Untitled broadcast", "未命名群发任务"],
  ]);
  return (
    names.get(value) ??
    value.replace(
      /^Opening balance \(PHP; admin #(\d+)\)$/,
      "初始余额（菲律宾比索，管理员 #$1）",
    )
  );
}
function manilaTime(value: string, zh: boolean) {
  return new Date(value).toLocaleString(zh ? "zh-CN" : "en-PH", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

function exportToCsv(records: LedgerEntry[], zh: boolean) {
  const headers = zh
    ? [
        "编号",
        "工作区",
        "类型",
        "任务",
        "余额变动（PHP）",
        "变动后余额（PHP）",
        "计费条数",
        "摘要",
        "交易时间（菲律宾时间）",
      ]
    : [
        "ID",
        "Workspace",
        "Type",
        "Task",
        "Wallet change (PHP)",
        "Balance after (PHP)",
        "Billed segments",
        "Description",
        "Created (Manila time)",
      ];
  const rows = records.map((row) => [
    row.id,
    csvText(billingText(row.productName, zh)),
    zh
      ? {
          refund: "短信退款",
          sms: "短信扣费",
          deduction: "扣减",
          recharge: "充值",
        }[entryKind(row)]
      : entryKind(row),
    csvText(billingText(row.taskName ?? "", zh)),
    amountText(walletChange(row)),
    row.balanceAfter == null ? "" : amountText(row.balanceAfter),
    row.messageCount,
    csvText(billingText(row.description ?? "", zh)),
    csvText(manilaTime(row.createdAt, zh)),
  ]);
  const csv = [headers.join(","), ...rows.map((row) => row.join(","))].join(
    "\r\n",
  );
  const blob = new Blob([zh ? "\uFEFF" + csv : csv], {
    type: "text/csv;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `billing-records-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export default function BillingPage() {
  const { t, lang } = useLang();
  const zh = lang === "zh";
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [productId, setProductId] = useState<number | undefined>(
    workspaceParam,
  );
  const pageSize = 20;

  const params = { page, pageSize, productId };
  const { data, isLoading, isError } = useListBilling<
    Omit<BillingListResponse, "data"> & { data: LedgerEntry[] }
  >(params, {
    query: {
      queryKey: getListBillingQueryKey(params),
      refetchInterval: 15_000,
    },
  });
  const { data: summary } = useWorkspaceUsage(productId);
  const wallet = useClientSummary();
  const { data: products } = useListProducts();
  const totalPages = data ? Math.ceil(data.total / pageSize) : 1;

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-bold text-foreground">
            {t("financialRecords")}
          </h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t("financialSub")}
          </p>
        </div>
        {user && can(user, "exportReports") && (
          <button
            onClick={() => data?.data && exportToCsv(data.data, zh)}
            disabled={!data?.data?.length}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded border border-border text-xs text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" />
            {t("exportCsv")}
          </button>
        )}
      </div>

      {!!productId && (
        <Link
          className="text-sm text-primary font-medium"
          href={"/workspaces/" + productId}
        >
          ← {products?.find((p) => p.id === productId)?.name ?? t("workspace")}
        </Link>
      )}
      <ClientWallet wallet={wallet.data?.wallet} loading={wallet.isLoading} />

      {summary && (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            {
              label: t("totalExpense"),
              value: formatPhp(
                summary.totalExpenseExact ?? summary.totalExpense.toFixed(6),
              ),
              color: "text-primary",
            },
            {
              label: zh ? "计费条数" : "Billed segments",
              value: summary.totalMessages.toLocaleString(),
              color: "text-foreground",
            },
            {
              label: zh ? "提交总数" : "Live records",
              value: summary.totalSent.toLocaleString(),
              color: "text-blue-700",
            },
            {
              label: t("successful"),
              value: summary.totalSuccessful.toLocaleString(),
              color: "text-green-700",
            },
            {
              label: t("failed"),
              value: summary.totalFailed.toLocaleString(),
              color: "text-destructive",
            },
            {
              label: zh ? "模拟记录" : "Simulated records",
              value: summary.totalSimulated?.toLocaleString() ?? "—",
              color: "text-muted-foreground",
            },
          ].map((s) => (
            <div
              key={s.label}
              className="bg-card border border-card-border rounded-lg p-3"
            >
              <p className="text-xs text-muted-foreground mb-1">{s.label}</p>
              <p className={`text-base font-bold font-mono ${s.color}`}>
                {s.value}
              </p>
            </div>
          ))}
        </div>
      )}

      <div className="flex gap-2">
        <select
          value={productId ?? ""}
          onChange={(e) => {
            setProductId(e.target.value ? Number(e.target.value) : undefined);
            setPage(1);
          }}
          className="bg-card border border-border rounded px-2 py-1.5 text-xs text-foreground focus:outline-none focus:border-primary/50"
        >
          <option value="">{t("allWorkspaces")}</option>
          {products?.map((p) => (
            <option key={p.id} value={p.id}>
              {billingText(p.name, zh)}
            </option>
          ))}
        </select>
      </div>

      <div className="bg-card border border-card-border rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/30">
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  {t("id")}
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  {t("workspace")}
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  {t("type")}
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  {t("task")}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {zh ? "余额变动（₱）" : "Wallet change (₱)"}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {zh ? "变动后余额（₱）" : "Balance after (₱)"}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {zh ? "计费条数" : "Billed segments"}
                </th>
                <th className="text-left px-4 py-3 text-muted-foreground font-medium">
                  {t("description")}
                </th>
                <th className="text-right px-4 py-3 text-muted-foreground font-medium">
                  {zh ? "交易时间（菲律宾时间）" : "Created (Manila)"}
                </th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i} className="border-b border-border/50">
                    {Array.from({ length: 9 }).map((_, j) => (
                      <td key={j} className="px-4 py-3">
                        <div className="h-3 bg-muted rounded animate-pulse" />
                      </td>
                    ))}
                  </tr>
                ))
              ) : isError || data?.data.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="px-4 py-12 text-center text-muted-foreground"
                  >
                    {isError
                      ? zh
                        ? "无法加载账单记录。"
                        : "Unable to load billing records."
                      : t("noBilling")}
                  </td>
                </tr>
              ) : (
                data?.data.map((b) => (
                  <tr
                    key={b.id}
                    className="border-b border-border/50 hover:bg-muted/20 transition-colors"
                  >
                    <td className="px-4 py-2.5 font-mono text-muted-foreground">
                      {b.id}
                    </td>
                    <td className="px-4 py-2.5">
                      <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">
                        {billingText(b.productName, zh)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`px-1.5 py-0.5 rounded border capitalize ${b.type === "sms" && entryKind(b) !== "refund" ? "bg-blue-500/10 text-blue-700 border-blue-500/20" : "bg-green-500/10 text-green-700 border-green-500/20"}`}
                      >
                        {entryKind(b) === "refund"
                          ? zh
                            ? "短信退款"
                            : "SMS refund"
                          : entryKind(b) === "sms"
                            ? zh
                              ? "短信扣费"
                              : "SMS charge"
                            : entryKind(b) === "deduction"
                              ? zh
                                ? "扣减"
                                : "Deduction"
                              : t("recharge")}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-foreground max-w-[120px] truncate">
                      {billingText(b.taskName ?? "—", zh)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-primary">
                      {formatPhp(walletChange(b))}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-foreground">
                      {formatPhp(b.balanceAfter)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-foreground">
                      {b.messageCount.toLocaleString()}
                    </td>
                    <td className="px-4 py-2.5 text-foreground max-w-[200px] truncate">
                      {billingText(b.description ?? "", zh)}
                    </td>
                    <td className="px-4 py-2.5 text-right text-muted-foreground">
                      {manilaTime(b.createdAt, zh)}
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
              {zh ? " / 共 " : " of "}
              {data.total}
              {zh ? " 条" : ""}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page === 1}
                className="p-1.5 rounded hover:bg-muted/60 disabled:opacity-40 text-muted-foreground"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <span className="text-xs text-muted-foreground px-2">
                {page} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="p-1.5 rounded hover:bg-muted/60 disabled:opacity-40 text-muted-foreground"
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
