import { can } from "@workspace/api-zod/permissions";
import { useAuth } from "@/hooks/useAuth";
import { useEffect, useState } from "react";
import { Download, Search } from "lucide-react";
const fields = [
  ["source", "Source", ["PORTAL", "HTTP", "SMPP"]],
  ["operator", "Operator", ["Globe", "Smart", "DITO", "Unknown"]],
  [
    "result",
    "Results",
    ["submitted", "delivered", "failed", "unknown", "simulated"],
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
  createdTime: string;
  sendingTime: string | null;
  content: string;
  senderId: string;
  messageId: string;
  billedNumber: number;
  status: string;
  finishingTime: string | null;
  failReason?: string;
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
const time = (v: string | null | undefined) =>
  v ? new Date(v).toLocaleString("en-PH", { timeZone: "Asia/Manila" }) : "—";
export default function RecordsPage() {
  const { token, user } = useAuth();
  const [filters, setFilters] = useState<Record<string, string>>({
      currency: localStorage.getItem("orbit_records_currency") || "PHP",
    }),
    [applied, setApplied] = useState(filters),
    [page, setPage] = useState(1),
    [data, setData] = useState<Data>(),
    [loading, setLoading] = useState(true),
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
  }, [applied, page, token]);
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
      URL.revokeObjectURL(url);
    } catch (e) {
      setError(String(e));
    }
  }
  const money = (n: number) =>
    `${data?.currency === "USD" ? "$" : "₱"}${n.toFixed(4)}`;
  const s = data?.summary;
  const headers = [
    "App name",
    "Message type",
    "Operator",
    "Recipient",
    "Result",
    "Cost",
    "Created time",
    "Sending time",
    "SMS/MMS content",
    "Sender ID",
    "Message ID",
    "Billed number",
    "Status",
    "Finishing time",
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
          ["Amount cost", s ? money(s.cost) : "—"],
          ["Billed count", s?.billed],
          ["Total sent", s?.totalSent],
          ["Successful sends", s?.successful],
          ["Failed sends", s?.failed],
          ["Send success rate", s ? `${s.successRate.toFixed(2)}%` : "—"],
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
                <option key={x}>{x}</option>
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
        {user && can(user, "exportReports") && (
          <button
            type="button"
            className="border border-border rounded p-2 text-xs flex justify-center gap-1"
            onClick={() => void download()}
          >
            <Download size={14} />
            Export CSV
          </button>
        )}
      </form>
      <p className="text-xs text-muted-foreground">
        Filtered totals · Philippines time · Actual billed cost · Operator may
        be prefix-estimated; unknown MNC is not inferred.
        {data?.rate
          ? ` USD display at ₱${data.rate}/USD; ledger remains PHP.`
          : ""}
      </p>
      {error && (
        <p role="alert" className="text-red-400 text-sm">
          {error}
        </p>
      )}
      <div className="bg-card border border-border rounded overflow-x-auto">
        <table className="w-full text-xs whitespace-nowrap">
          <thead className="bg-muted/30">
            <tr>
              {headers.map((h) => (
                <th
                  key={h}
                  className="p-3 text-left text-muted-foreground font-medium"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={14} className="p-5">
                  Loading records…
                </td>
              </tr>
            ) : !data?.rows.length ? (
              <tr>
                <td colSpan={14} className="p-5 text-muted-foreground">
                  No records found
                </td>
              </tr>
            ) : (
              data.rows.map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="p-3">{r.appName}</td>
                  <td className="p-3">{r.messageType}</td>
                  <td className="p-3">{r.operator}</td>
                  <td className="p-3 font-mono">{r.recipient}</td>
                  <td
                    className={`p-3 ${r.result === "delivered" ? "text-green-400" : r.result === "failed" ? "text-red-400" : "text-muted-foreground"}`}
                    title={r.failReason}
                  >
                    {r.result}
                  </td>
                  <td className="p-3 font-mono">{money(r.cost)}</td>
                  <td className="p-3">{time(r.createdTime)}</td>
                  <td className="p-3">{time(r.sendingTime)}</td>
                  <td className="p-3 max-w-[280px] truncate" title={r.content}>
                    {r.content}
                  </td>
                  <td className="p-3">{r.senderId || "—"}</td>
                  <td className="p-3 font-mono">{r.messageId}</td>
                  <td className="p-3">{r.billedNumber}</td>
                  <td className="p-3">{r.status}</td>
                  <td className="p-3">{time(r.finishingTime)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <div className="flex items-center justify-end gap-3 text-xs">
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
