import { can } from "@workspace/api-zod/permissions";
import { useAuth } from "@/hooks/useAuth";
import { useEffect, useState } from "react";
import { Download, RefreshCw, Search } from "lucide-react";
import { ReportTime } from "@/components/ReportTime";
import { DeliveryNote } from "@/components/DeliveryNote";
import { formatPhp } from "@/components/ClientWallet";
import { useLang } from "@/hooks/useLang";
import { statusText } from "@workspace/api-zod/record-text";
import {
  WorkspaceContext,
  workspaceParam,
} from "@/components/WorkspaceContext";

const colors: Record<string, string> = {
  processing: "text-primary",
  accepted: "text-green-700",
  submitted: "text-blue-700",
  delivered: "text-green-700",
  failed: "text-red-700",
  unknown: "text-amber-700",
  simulated: "text-muted-foreground",
};
const labels: Record<string, string> = {
  "App name": "应用名称",
  "Message type": "消息类型",
  Operator: "运营商",
  Recipient: "接收号码",
  Status: "发送状态",
  "Billed cost": "实扣金额",
  "Held (PHP)": "冻结金额（PHP）",
  "Created time": "创建时间",
  "Sending time": "提交时间",
  "Message content": "短信内容",
  "Sender ID": "发送方 ID",
  "Message ID": "消息 ID",
  "Billed segments": "计费条数",
  "Finishing time": "完成时间",
  "Live records": "提交总数",
  "Successful sends": "提交成功",
  Failed: "失败",
  "Success rate": "提交成功率",
  Source: "提交来源",
  Results: "发送结果",
  Type: "业务类型",
  PORTAL: "网页端",
  VOICE: "语音",
  MMS: "彩信",
  SMS: "短信",
  Unknown: "未知",
  "Invalid date": "日期格式无效",
  "Invalid date range": "起始日期不能晚于结束日期",
  "USD conversion rate not configured": "尚未设置美元汇率",
  "Narrow filters to 10,000 records or fewer for export":
    "请缩小筛选范围，单次最多导出 10,000 条记录。",
  "Invalid workspace": "工作区无效",
};
const fields = [
  ["source", "Source", ["PORTAL", "HTTP", "SMPP"]],
  ["operator", "Operator", ["Globe", "Smart", "DITO", "Unknown"]],
  [
    "result",
    "Results",
    [
      "processing",
      "accepted",
      "submitted",
      "delivered",
      "failed",
      "unknown",
      "simulated",
    ],
  ],
  ["type", "Type", ["SMS", "VOICE"]],
  ["messageType", "Message type", ["SMS", "MMS"]],
] as const;
type Row = {
  id: number;
  appName: string;
  messageType: string;
  operator: string;
  recipient: string;
  result: string;
  cost: number;
  held?: string;
  createdTime: string;
  sendingTime: string | null;
  content: string;
  senderId: string;
  messageId: string;
  billedNumber: number;
  status: string;
  finishingTime: string | null;
  failReason?: string | null;
};
type Data = {
  rows: Row[];
  page: number;
  total: number;
  pageSize: number;
  currency: string;
  usdAvailable: boolean;
  rate: number | null;
  applications: string[];
  summary: {
    cost: number;
    billed: number;
    totalSent: number;
    successful: number;
    failed: number;
    successRate: number;
  };
};
const input =
  "text-xs border border-border rounded bg-background p-2 w-full h-9 min-w-0";
export default function RecordsPage() {
  const { token, user } = useAuth();
  const { lang } = useLang();
  const zh = lang === "zh";
  const tr = (s: string) => (zh ? (labels[s] ?? s) : s);
  const workspace = workspaceParam();

  const [filters, setFilters] = useState<Record<string, string>>({
      currency: localStorage.getItem("orbit_records_currency") || "PHP",
    }),
    [applied, setApplied] = useState(filters),
    [page, setPage] = useState(1),
    [data, setData] = useState<Data>(),
    [loading, setLoading] = useState(true),
    [refreshIndex, setRefreshIndex] = useState(0),
    [error, setError] = useState("");
  const set = (k: string, v: string) => setFilters((f) => ({ ...f, [k]: v }));
  const params = () =>
    new URLSearchParams(
      Object.entries({
        ...applied,
        productId: workspace ? String(workspace) : "",
        page: String(page),
      }).filter(([, v]) => v),
    );
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch("/api/records/management?" + params(), {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw Error(d.error || "Failed to load records");
        setData(d);
      })
      .catch((e) => {
        if (!controller.signal.aborted) {
          setError(e.message);
          setData(undefined);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [applied, page, token, refreshIndex, workspace]);
  async function download() {
    try {
      const q = params();
      q.set("export", "csv");
      q.set("lang", lang);
      const r = await fetch("/api/records/management?" + q, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) throw Error((await r.json()).error);
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement("a");
      a.href = url;
      a.download = "message-records.csv";
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  const money = (n: number) =>
    data?.currency === "USD" ? `$${n.toFixed(2)}` : formatPhp(n);
  const s = data?.summary;
  const simulated = data ? data.total - data.summary.totalSent : 0;
  const headers = [
    { label: "App name", width: 142 },
    { label: "Message type", width: 92 },
    { label: "Operator", width: 86 },
    { label: "Recipient", width: 130 },
    { label: "Status", width: 228 },
    { label: "Billed cost", width: 90, numeric: true },
    { label: "Held (PHP)", width: 86, numeric: true },
    { label: "Created time", width: 110 },
    { label: "Sending time", width: 110 },
    { label: "Message content", width: 196 },
    { label: "Sender ID", width: 110 },
    { label: "Message ID", width: 178 },
    { label: "Billed segments", width: 94, numeric: true },
    { label: "Finishing time", width: 110 },
  ].map((h) => ({ ...h, label: tr(h.label) }));
  return (
    <div className="p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">
          {zh ? "发送记录" : "Message records"}
        </h1>
        <label className="text-xs">
          {zh ? "币种" : "Currency"}{" "}
          <select
            className="border border-border bg-card rounded p-2"
            value={filters.currency}
            onChange={(e) => {
              const currency = e.target.value;
              localStorage.setItem("orbit_records_currency", currency);
              set("currency", currency);
              setApplied((f) => ({ ...f, currency }));
              setPage(1);
            }}
          >
            <option value="PHP">PHP</option>
            <option value="USD" disabled={data?.usdAvailable === false}>
              USD
            </option>
          </select>
        </label>
      </div>
      <WorkspaceContext path="/records" />
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {[
          ["Billed cost", s ? money(s.cost) : "—"],
          ["Billed segments", s?.billed],
          ["Live records", s?.totalSent],
          ["Successful sends", s?.successful],
          ["Failed", s?.failed],
          ["Success rate", s?.totalSent ? `${s.successRate.toFixed(2)}%` : "—"],
        ].map(([label, value]) => (
          <div
            key={label}
            className="bg-card border border-card-border rounded p-3"
          >
            <p className="text-xs text-muted-foreground">{tr(String(label))}</p>
            <p className="font-mono font-semibold text-lg mt-1">
              {value ?? "—"}
            </p>
          </div>
        ))}
      </div>
      <form
        className="bg-card border border-border rounded p-3 grid grid-cols-2 md:grid-cols-4 xl:grid-cols-6 gap-3 items-end"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied({ ...filters });
          setPage(1);
        }}
      >
        <label className="text-xs">
          {zh ? "起始日期" : "Date from"}
          <input
            className={input}
            type="date"
            value={filters.start || ""}
            onChange={(e) => set("start", e.target.value)}
          />
        </label>
        <label className="text-xs">
          {zh ? "结束日期" : "Date to"}
          <input
            className={input}
            type="date"
            value={filters.end || ""}
            onChange={(e) => set("end", e.target.value)}
          />
        </label>
        {fields.map(([key, label, options]) => (
          <label key={key} className="text-xs">
            {tr(label)}
            <select
              className={input}
              value={filters[key] || ""}
              onChange={(e) => set(key, e.target.value)}
            >
              <option value="">{zh ? "全部" : "All"}</option>
              {options.map((x) => (
                <option key={x} value={x}>
                  {key === "result" ? statusText(x, zh) : tr(x)}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label className="text-xs">
          {zh ? "移动网络代码（MNC）" : "MNC"}
          <input
            className={input}
            value={zh && filters.mnc === "unknown" ? "未知" : filters.mnc || ""}
            placeholder={zh ? "输入 MNC 或“未知”" : "MNC or unknown"}
            onChange={(e) =>
              set("mnc", e.target.value === "未知" ? "unknown" : e.target.value)
            }
          />
        </label>
        <label className="text-xs">
          {zh ? "应用名称" : "App name"}
          <input
            className={input}
            list="app-names"
            value={filters.app || ""}
            onChange={(e) => set("app", e.target.value)}
          />
          <datalist id="app-names">
            {data?.applications.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
        </label>
        <button className="bg-primary text-primary-foreground rounded p-2 text-xs flex items-center justify-center gap-1">
          <Search size={14} />
          {zh ? "筛选" : "Filter"}
        </button>
        <button
          type="button"
          className="border border-border rounded p-2 text-xs"
          onClick={() => {
            const next = { currency: filters.currency };
            setFilters(next);
            setApplied(next);
            setPage(1);
          }}
        >
          {zh ? "重置" : "Reset"}
        </button>
        <button
          type="button"
          className="border border-border rounded p-2 text-xs flex justify-center gap-1 disabled:opacity-50"
          onClick={() => setRefreshIndex((index) => index + 1)}
          disabled={loading}
        >
          <RefreshCw size={14} aria-hidden="true" />
          {zh ? "刷新" : "Refresh"}
        </button>
        {user && can(user, "exportReports") && (
          <button
            type="button"
            className="border border-border rounded p-2 text-xs flex justify-center gap-1 disabled:opacity-50"
            onClick={() => void download()}
            disabled={loading || !data?.total}
          >
            <Download size={14} />
            {zh ? "导出 CSV" : "Export CSV"}
          </button>
        )}
      </form>
      <p className="text-xs text-muted-foreground">
        {zh
          ? `按筛选条件汇总，时间为菲律宾时间（UTC+8）。模拟发送 ${simulated.toLocaleString()} 条，不计入提交总数。SMPP 网关受理即为提交成功，不代表手机已收到。提交失败自动退款。运营商根据号段推断，仅供参考。`
          : `Filtered totals · Philippine time (UTC+8) · ${simulated.toLocaleString()} simulations excluded from live counts. SMPP success means the gateway accepted the SMS. Handset delivery is unconfirmed. Failed sends are refunded. Operators may be estimated from prefixes.`}
        {data?.rate
          ? zh
            ? ` 1 美元折合 ${data.rate.toFixed(2)} 菲律宾比索，账单以菲律宾比索结算。`
            : ` USD display at ₱${data.rate.toFixed(2)}/USD. The ledger uses PHP.`
          : ""}
      </p>
      {error && (
        <p role="alert" className="text-red-700 text-sm">
          {zh
            ? (labels[error] ?? "操作失败，请检查筛选条件或稍后重试。")
            : error}
        </p>
      )}
      <div
        data-report="records"
        className="bg-card border border-border rounded"
      >
        <table className="w-full text-xs">
          <thead className="bg-muted/30">
            <tr>
              {headers.map((h) => (
                <th
                  key={h.label}
                  style={{ width: h.width }}
                  scope="col"
                  className={`p-3 text-left text-muted-foreground font-medium ${h.numeric ? "number" : ""}`}
                >
                  {h.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={headers.length} className="p-5">
                  {zh ? "正在加载发送记录…" : "Loading records…"}
                </td>
              </tr>
            ) : !data?.rows.length ? (
              <tr>
                <td
                  colSpan={headers.length}
                  className="p-5 text-muted-foreground"
                >
                  {zh ? "暂无符合条件的发送记录" : "No records found"}
                </td>
              </tr>
            ) : (
              data.rows.map((r) => {
                const state = r.status || r.result;
                return (
                  <tr key={r.id} className="border-t border-border">
                    <td data-label={headers[0].label} className="p-3">
                      {r.appName === "Unknown" && zh ? "未知" : r.appName}
                    </td>
                    <td data-label={headers[1].label} className="p-3">
                      {tr(r.messageType)}
                    </td>
                    <td data-label={headers[2].label} className="p-3">
                      {tr(r.operator)}
                    </td>
                    <td
                      data-label={headers[3].label}
                      className="p-3 font-mono recipient"
                    >
                      {r.recipient}
                    </td>
                    <td
                      data-label={headers[4].label}
                      className={`p-3 wide font-medium ${colors[state] ?? "text-muted-foreground"}`}
                    >
                      {statusText(state, zh)}
                      <DeliveryNote reason={r.failReason} />
                    </td>
                    <td
                      data-label={headers[5].label}
                      className="p-3 number font-mono"
                    >
                      {money(r.cost)}
                    </td>
                    <td
                      data-label={headers[6].label}
                      className="p-3 number font-mono"
                    >
                      {r.held && Number(r.held) > 0 ? formatPhp(r.held) : "—"}
                    </td>
                    <td data-label={headers[7].label} className="p-3">
                      <ReportTime zh={zh} value={r.createdTime} seconds />
                    </td>
                    <td data-label={headers[8].label} className="p-3">
                      <ReportTime zh={zh} value={r.sendingTime} seconds />
                    </td>
                    <td
                      data-label={headers[9].label}
                      className="p-3 wide"
                      title={r.content}
                    >
                      <span className="line-clamp-3">{r.content}</span>
                    </td>
                    <td data-label={headers[10].label} className="p-3">
                      {r.senderId || (zh ? "通用 SID" : "Generic SID")}
                    </td>
                    <td
                      data-label={headers[11].label}
                      className="p-3 identifier wide"
                    >
                      {r.messageId}
                    </td>
                    <td data-label={headers[12].label} className="p-3 number">
                      {r.billedNumber}
                    </td>
                    <td data-label={headers[13].label} className="p-3">
                      <ReportTime zh={zh} value={r.finishingTime} seconds />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 text-xs">
        <span>
          {zh ? `共 ${data?.total ?? 0} 条记录` : `${data?.total ?? 0} records`}
        </span>
        <button
          className="border rounded px-3 py-1"
          disabled={page === 1 || loading}
          onClick={() => setPage((p) => p - 1)}
        >
          {zh ? "上一页" : "Previous"}
        </button>
        <span>{zh ? `第 ${page} 页` : `Page ${page}`}</span>
        <button
          className="border rounded px-3 py-1"
          disabled={!data || page * data.pageSize >= data.total || loading}
          onClick={() => setPage((p) => p + 1)}
        >
          {zh ? "下一页" : "Next"}
        </button>
      </div>
    </div>
  );
}
