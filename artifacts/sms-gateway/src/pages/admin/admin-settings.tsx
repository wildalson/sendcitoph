import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";

type Platform = {
  sandbox: boolean;
  http: boolean;
  smpp: boolean;
  publicRegistration: boolean;
  google: boolean;
  emailOtp: boolean;
  usdRate: number | null;
};

export default function AdminSettings() {
  const { token, user } = useAuth();
  const { data, isError, isFetching, refetch } = useQuery<Platform>({
    queryKey: ["admin", "platform-settings", user?.id],
    enabled: !!token,
    queryFn: async () => {
      const response = await fetch("/api/admin/settings", {
        headers: { Authorization: "Bearer " + token },
      });
      if (!response.ok) throw Error("Platform settings unavailable");
      return response.json();
    },
  });
  const state = (flag: boolean) => (flag ? "Enabled" : "Disabled");
  return (
    <main className="mx-auto max-w-4xl space-y-6 p-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Platform settings</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Read-only configuration from the running API. Change deployment
            settings on the server.
          </p>
        </div>
        <Button
          variant="outline"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          {isFetching ? "Checking…" : "Refresh"}
        </Button>
      </header>
      {isError && (
        <p role="alert" className="text-destructive">
          Could not verify the current settings. Refresh before sending.
        </p>
      )}
      {data && !isError && (
        <>
          <section className="rounded-lg border bg-card p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Dispatch mode
            </p>
            <h2 className="mt-2 text-lg font-semibold text-primary">
              {data.sandbox ? "Sandbox" : "Live routing enabled"}
            </h2>
            <p className="mt-1 text-sm">
              {data.sandbox
                ? "Simulated traffic has no supplier submission or client charge."
                : "Approved routes can send billable SMS. Check supplier costs and client rates before onboarding."}
            </p>
          </section>
          <div className="grid gap-4 md:grid-cols-2">
            {[
              {
                title: "Connections and access",
                rows: [
                  ["HTTP API", state(data.http)],
                  ["TLS SMPP listener", state(data.smpp)],
                  ["Public registration", state(data.publicRegistration)],
                  ["Google sign-in", state(data.google)],
                  ["Email verification", state(data.emailOtp)],
                ],
              },
              {
                title: "Prepaid billing",
                rows: [
                  ["Currency", "PHP"],
                  ["Pricing", "Per SMS segment"],
                  ["Charge funds", "On send"],
                  ["Scheduled sends", "Reserved until dispatch"],
                  ["Refunds", "Automatic on failure"],
                  [
                    "USD reporting",
                    data.usdRate ? "₱" + data.usdRate.toFixed(2) + " / USD" : "Disabled",
                  ],
                ],
              },
            ].map((group) => (
              <section
                key={group.title}
                className="rounded-lg border bg-card p-5"
              >
                <h2 className="font-semibold">{group.title}</h2>
                <dl className="mt-3 divide-y">
                  {group.rows.map(([key, value]) => (
                    <div
                      key={key}
                      className="flex flex-wrap justify-between gap-2 py-3 text-sm"
                    >
                      <dt className="text-muted-foreground">{key}</dt>
                      <dd className="font-medium">{value}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </>
      )}
      <nav className="flex flex-wrap gap-5 text-sm font-medium text-primary underline underline-offset-4">
        <Link href="/admin/clients">Client rates and balances</Link>
        <Link href="/admin/applications">API provisioning</Link>
        <Link href="/admin/gateway-ips">Gateway IP whitelist</Link>
        <Link href="/admin/studio/gateways">Provider routes</Link>
        <Link href="/admin/reconciliation">Review uncertain sends</Link>
      </nav>
    </main>
  );
}
