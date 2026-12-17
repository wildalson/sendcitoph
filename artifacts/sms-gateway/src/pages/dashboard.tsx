import { Link } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { useLang } from "@/hooks/useLang";
import {
  useGetDashboardTraffic,
  useListProducts,
} from "@workspace/api-client-react";
import { ClientWallet, useClientSummary } from "@/components/ClientWallet";
import {
  TrendingUp,
  Send,
  CheckCircle,
  XCircle,
  Activity,
  FlaskConical,
  Package,
} from "lucide-react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from "recharts";

const PRODUCT_COLORS = ["#6d28d9", "#a855f7", "#2563eb", "#b45309", "#0f766e"];

export default function DashboardPage() {
  const { user } = useAuth();
  const { t, lang } = useLang();
  const zh = lang === "zh";
  const { data: summary, isLoading } = useClientSummary();
  const { data: traffic } = useGetDashboardTraffic();
  const { data: products } = useListProducts();
  const workspaces =
    products?.filter((p) => p.name.trim().toLowerCase() !== "account wallet") ??
    [];

  const chartData = (() => {
    if (!traffic || !products) return [];
    const days = Array.from(new Set(traffic.map((t) => t.day))).sort(
      (a, b) => a - b,
    );
    return days.map((day) => {
      const row: Record<string, number | string> = { day: `${day}` };
      for (const p of products) {
        const found = traffic.find(
          (t) => t.day === day && t.productId === p.id,
        );
        row[`workspace-${p.id}`] = found?.count ?? 0;
      }
      return row;
    });
  })();

  const stats = [
    {
      label: zh ? "今日正式记录" : "Live records today",
      value: summary?.todaySent,
      icon: Send,
      color: "text-blue-700",
      bg: "bg-blue-400/10",
    },
    {
      label: zh ? "本月正式记录" : "Live records this month",
      value: summary?.monthSent,
      icon: TrendingUp,
      color: "text-purple-700",
      bg: "bg-purple-400/10",
    },
    {
      label: t("todaySuccessful"),
      value: summary?.todaySuccessful,
      icon: CheckCircle,
      color: "text-green-700",
      bg: "bg-green-400/10",
    },
    {
      label: t("todayFailed"),
      value: summary?.todayFailed,
      icon: XCircle,
      color: "text-destructive",
      bg: "bg-destructive/10",
    },
    {
      label: zh ? "今日投递率" : "Delivery rate today",
      value: summary?.todaySent
        ? `${summary.successRate.toFixed(2)}%`
        : undefined,
      icon: Activity,
      color: "text-amber-700",
      bg: "bg-amber-400/10",
    },
    {
      label: zh ? "今日模拟记录" : "Simulated today",
      value: summary?.todaySimulated,
      icon: FlaskConical,
      color: "text-muted-foreground",
      bg: "bg-muted",
    },
  ];

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      {/* Welcome banner */}
      <div className="bg-card border border-card-border rounded-lg p-5">
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-full bg-primary/20 border border-primary/30 flex items-center justify-center shrink-0">
            <span className="text-primary font-bold text-lg">
              {user?.username?.[0]?.toUpperCase()}
            </span>
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-base font-semibold text-foreground">
              {t("welcomeBack")}, {user?.companyName || user?.username}
            </h1>
            <div className="flex flex-wrap gap-4 mt-1 text-xs text-muted-foreground">
              {user?.phone && <span className="font-mono">{user.phone}</span>}
              {user?.email && <span>{user.email}</span>}
            </div>
          </div>
        </div>
      </div>

      <ClientWallet wallet={summary?.wallet} loading={isLoading} />

      {/* Stats grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {stats.map((s) => {
          const Icon = s.icon;
          return (
            <div
              key={s.label}
              className="bg-card border border-card-border rounded-lg p-3"
            >
              <div
                className={`w-7 h-7 rounded ${s.bg} flex items-center justify-center mb-2`}
              >
                <Icon className={`w-3.5 h-3.5 ${s.color}`} />
              </div>
              <p className="text-xs text-muted-foreground leading-none mb-1">
                {s.label}
              </p>
              <p className={`text-lg font-bold font-mono ${s.color}`}>
                {s.value?.toLocaleString() ?? "—"}
              </p>
            </div>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Traffic chart */}
        <div className="lg:col-span-2 bg-card border border-card-border rounded-lg p-5">
          <h3 className="text-sm font-semibold text-foreground mb-4">
            {zh
              ? "本月正式短信流量（马尼拉时间）"
              : "Live SMS traffic this month (Manila time)"}
          </h3>
          {chartData.length > 0 ? (
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={chartData}>
                <CartesianGrid
                  strokeDasharray="3 3"
                  stroke="hsl(var(--border))"
                />
                <XAxis
                  dataKey="day"
                  tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                />
                <Tooltip
                  contentStyle={{
                    background: "hsl(var(--card))",
                    border: "1px solid hsl(var(--border))",
                    borderRadius: "4px",
                    fontSize: "11px",
                    color: "hsl(var(--foreground))",
                  }}
                />
                <Legend wrapperStyle={{ fontSize: "11px" }} />
                {products?.map((p, i) => (
                  <Line
                    key={p.id}
                    type="monotone"
                    dataKey={`workspace-${p.id}`}
                    name={p.name}
                    stroke={PRODUCT_COLORS[i % PRODUCT_COLORS.length]}
                    strokeWidth={2}
                    dot={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          ) : (
            <div className="h-[220px] flex items-center justify-center text-muted-foreground text-sm">
              {t("noTrafficData")}
            </div>
          )}
        </div>

        {/* Workspaces */}
        <div className="bg-card border border-card-border rounded-lg p-5">
          <div className="flex items-center gap-2 mb-4">
            <Package className="w-4 h-4 text-muted-foreground" />
            <h3 className="text-sm font-semibold text-foreground">
              {t("workspaceList")}
            </h3>
          </div>
          {workspaces.length > 0 ? (
            <div className="space-y-3">
              {workspaces.map((p, i) => (
                <Link
                  key={p.id}
                  href={"/workspaces/" + p.id}
                  className="flex items-center gap-3 rounded p-1 hover:bg-primary/5 hover:text-primary"
                >
                  <div
                    className="w-8 h-8 rounded flex items-center justify-center text-xs font-bold"
                    style={{
                      background: `${PRODUCT_COLORS[i % PRODUCT_COLORS.length]}20`,
                      color: PRODUCT_COLORS[i % PRODUCT_COLORS.length],
                    }}
                  >
                    {p.name[0]}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-medium text-foreground">
                      {p.name}
                    </p>
                    <p className="text-xs text-muted-foreground font-mono">
                      ID · {p.id}
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t("noWorkspace")}</p>
          )}
        </div>
      </div>
    </div>
  );
}
