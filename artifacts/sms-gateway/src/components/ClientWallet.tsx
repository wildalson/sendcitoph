import {
  getGetDashboardSummaryQueryKey,
  useGetDashboardSummary,
  type DashboardSummary,
} from "@workspace/api-client-react";
import { Wallet } from "lucide-react";
import { useLang } from "@/hooks/useLang";

interface WalletBalances {
  balance: string;
  reservedBalance: string;
  availableBalance: string;
}

interface ClientSummary extends DashboardSummary {
  wallet?: WalletBalances;
  todaySimulated?: number;
}

export function useClientSummary(enabled = true) {
  return useGetDashboardSummary<ClientSummary>({
    query: {
      queryKey: getGetDashboardSummaryQueryKey(),
      enabled,
      refetchInterval: 30_000,
    },
  });
}

export function formatPhp(value?: string | null) {
  if (value == null) return "—";
  const [whole, fraction = ""] = value.split(".");
  const grouped = whole.replace(/^-/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${whole.startsWith("-") ? "-" : ""}₱${grouped}.${fraction.padEnd(6, "0")}`;
}

export function ClientWallet({
  wallet,
  loading,
}: {
  wallet?: WalletBalances;
  loading?: boolean;
}) {
  const { lang } = useLang();
  const zh = lang === "zh";
  const title = zh ? "账户钱包（PHP）" : "Account wallet (PHP)";
  const items = [
    {
      label: zh ? "可用余额" : "Available to send",
      amount: wallet?.availableBalance,
    },
    {
      label: zh ? "待结算冻结资金" : "Held for pending activity",
      amount: wallet?.reservedBalance,
    },
    { label: zh ? "账面余额" : "Ledger balance", amount: wallet?.balance },
  ];
  return (
    <section
      aria-label={title}
      className="bg-card border border-card-border rounded-lg p-4 space-y-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <Wallet className="size-4 text-primary" aria-hidden="true" />
          {title}
        </h2>
        <p className="text-xs text-muted-foreground">
          {zh ? "所有工作区共用此余额。" : "Shared across all workspaces."}
        </p>
      </div>
      <dl className="grid gap-3 sm:grid-cols-3">
        {items.map(({ label, amount }, index) => (
          <div
            key={label}
            className={`rounded-md min-w-0 px-3 py-2 ${index === 0 ? "bg-primary/10" : "bg-muted/40"}`}
          >
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd
              className={`mt-1 text-base font-semibold font-mono tabular-nums break-all ${index === 0 ? "text-primary" : "text-foreground"}`}
            >
              {formatPhp(amount)}
            </dd>
          </div>
        ))}
      </dl>
      {!wallet && (
        <p role="status" className="text-xs text-muted-foreground">
          {loading
            ? zh
              ? "正在加载余额…"
              : "Loading balances…"
            : zh
              ? "无法获取余额。"
              : "Wallet balances are unavailable."}
        </p>
      )}
    </section>
  );
}
