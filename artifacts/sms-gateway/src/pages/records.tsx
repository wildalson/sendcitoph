import { can } from "@workspace/api-zod/permissions";
import { useAuth } from "@/hooks/useAuth";
import { useEffect, useState } from "react";
import { Download, RefreshCw, Search } from "lucide-react";
import { ReportTime } from "@/components/ReportTime";
import { DeliveryNote } from "@/components/DeliveryNote";
import { formatPhp } from "@/components/ClientWallet";
const deliveryStates: Record<string, { label: string; color: string }> = {
  processing: { label: "Submitting", color: "text-primary" },
  submitted: { label: "Awaiting receipt", color: "text-blue-700" },
  delivered: { label: "Delivered", color: "text-green-700" },
  failed: { label: "Failed", color: "text-red-700" },
  unknown: { label: "Outcome uncertain", color: "text-amber-700" },
  simulated: { label: "Simulated", color: "text-muted-foreground" },
};

const fields = [
  ["source", "Source", ["PORTAL", "HTTP", "SMPP"]],
  ["operator", "Operator", ["Globe", "Smart", "DITO", "Unknown"]],
  [
    "result",
    "Results",
    ["processing", "submitted", "delivered", "failed", "unknown", "simulated"],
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
const input = "text-xs border border-border rounded bg-background p-2 w-full";
export default function RecordsPage() {
  const { token, user } = useAuth();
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
      Object.entries({ ...applied, page: String(page) }).filter(([, v]) => v),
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
  }, [applied, page, token, refreshIndex]);
  async function download() {
    try {
      const q = params();
      q.set("export", "csv");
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
      setError(String(e));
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
    { label: "Sender ID", width: 96 },
    { label: "Message ID", width: 178 },
    { label: "Billed segments", width: 94, numeric: true },
    { label: "Finishing time", width: 110 },
  ];
  return (
    <div className="p-5 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Message records</h1>
        <label className="text-xs">
          Currency{" "}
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
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {[
          ["Billed cost", s ? money(s.cost) : "—"],
          ["Billed segments", s?.billed],
          ["Live records", s?.totalSent],
          ["Confirmed delivered", s?.successful],
          ["Failed", s?.failed],
          [
            "Delivery rate",
            s?.totalSent ? `${s.successRate.toFixed(2)}%` : "—",
          ],
        ].map(([label, value]) => (
          <div
            key={label}
            className="bg-card border border-card-border rounded p-3"
          >
            <p className="text-xs text-muted-foreground">{label}</p>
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
          Date from
          <input
            className={input}
            type="date"
            value={filters.start || ""}
            onChange={(e) => set("start", e.target.value)}
          />
        </label>
        <label className="text-xs">
          Date to
          <input
            className={input}
            type="date"
            value={filters.end || ""}
            onChange={(e) => set("end", e.target.value)}
          />
        </label>
        {fields.map(([key, label, options]) => (
          <label key={key} className="text-xs">
            {label}
            <select
              className={input}
              value={filters[key] || ""}
              onChange={(e) => set(key, e.target.value)}
            >
              <option value="">All</option>
              {options.map((x) => (
                <option key={x} value={x}>
                  {key === "result" ? deliveryStates[x].label : x}
                </option>
              ))}
            </select>
          </label>
        ))}
        <label className="text-xs">
          MNC
          <input
            className={input}
            value={filters.mnc || ""}
            placeholder="MNC or unknown"
            onChange={(e) => set("mnc", e.target.value)}
          />
        </label>
        <label className="text-xs">
          App name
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
          Filter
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
          Reset
        </button>
        <button
          type="button"
          className="border border-border rounded p-2 text-xs flex justify-center gap-1 disabled:opacity-50"
          onClick={() => setRefreshIndex((index) => index + 1)}
          disabled={loading}
        >
          <RefreshCw size={14} aria-hidden="true" />
          Refresh
        </button>
        {user && can(user, "exportReports") && (
          <button
            type="button"
            className="border border-border rounded p-2 text-xs flex justify-center gap-1 disabled:opacity-50"
            onClick={() => void download()}
            disabled={loading || !data?.total}
          >
            <Download size={14} />
            Export CSV
          </button>
        )}
      </form>
      <p className="text-xs text-muted-foreground">
        Filtered totals · Philippines time · {simulated.toLocaleString()}{" "}
        simulated records. Pending messages stay charged. Failed messages
        receive an automatic refund. Operator names may be estimated from number
        prefixes.
        {data?.rate
          ? ` USD display at ₱${data.rate.toFixed(2)}/USD. The ledger uses PHP.`
          : ""}
      </p>
      {error && (
        <p role="alert" className="text-red-700 text-sm">
          {error}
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
                  Loading records…
                </td>
              </tr>
            ) : !data?.rows.length ? (
              <tr>
                <td
                  colSpan={headers.length}
                  className="p-5 text-muted-foreground"
                >
                  No records found
                </td>
              </tr>
            ) : (
              data.rows.map((r) => {
                const state =
                  deliveryStates[r.status] ?? deliveryStates[r.result];
                return (
                  <tr key={r.id} className="border-t border-border">
                    <td data-label={headers[0].label} className="p-3">
                      {r.appName}
                    </td>
                    <td data-label={headers[1].label} className="p-3">
                      {r.messageType}
                    </td>
                    <td data-label={headers[2].label} className="p-3">
                      {r.operator}
                    </td>
                    <td
                      data-label={headers[3].label}
                      className="p-3 font-mono recipient"
                    >
                      {r.recipient}
                    </td>
                    <td
                      data-label={headers[4].label}
                      className={`p-3 wide font-medium ${state?.color ?? "text-muted-foreground"}`}
                    >
                      {state?.label ?? "—"}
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
                      <ReportTime value={r.createdTime} seconds />
                    </td>
                    <td data-label={headers[8].label} className="p-3">
                      <ReportTime value={r.sendingTime} seconds />
                    </td>
                    <td
                      data-label={headers[9].label}
                      className="p-3 wide"
                      title={r.content}
                    >
                      <span className="line-clamp-3">{r.content}</span>
                    </td>
                    <td data-label={headers[10].label} className="p-3">
                      {r.senderId || "—"}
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
                      <ReportTime value={r.finishingTime} seconds />
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 text-xs">
        <span>{data?.total ?? 0} records</span>
        <button
          className="border rounded px-3 py-1"
          disabled={page === 1 || loading}
          onClick={() => setPage((p) => p - 1)}
        >
          Previous
        </button>
        <span>Page {page}</span>
        <button
          className="border rounded px-3 py-1"
          disabled={!data || page * data.pageSize >= data.total || loading}
          onClick={() => setPage((p) => p + 1)}
        >
          Next
        </button>
      </div>
    </div>
  );
}
