import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import {
  getListProductsQueryKey,
  useListProducts,
  type BillingSummary,
} from "@workspace/api-client-react";
import { useAuth } from "@/hooks/useAuth";
import { useLang } from "@/hooks/useLang";
import { api } from "@/pages/login";

export function workspaceParam() {
  const raw = new URLSearchParams(window.location.search).get("workspace");
  return raw && /^[1-9][0-9]*$/.test(raw) && Number(raw) <= 2147483647
    ? Number(raw)
    : undefined;
}

export function useWorkspaceUsage(id?: number) {
  const { user, token } = useAuth();
  return useQuery<
    BillingSummary & { totalExpenseExact?: string; totalSimulated?: number }
  >({
    queryKey: ["/api/billing/summary", user?.id, id ?? "all"],
    queryFn: () =>
      api("billing/summary" + (id ? "?productId=" + id : ""), token),
    enabled: !!token,
    refetchInterval: 15000,
  });
}

export function WorkspaceContext({ path }: { path: string }) {
  const id = workspaceParam();
  const { data } = useListProducts({
    query: { queryKey: getListProductsQueryKey(), enabled: !!id },
  });
  const { lang } = useLang();
  if (!id) return null;
  const current = data?.find((w) => w.id === id);
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <Link
        className="text-primary font-semibold break-all"
        href={"/workspaces/" + id}
      >
        ← {current?.name ?? (lang === "zh" ? "工作区" : "Workspace")}
      </Link>
      <a className="underline text-muted-foreground" href={path}>
        {lang === "zh" ? "查看全部工作区记录" : "View all workspaces"}
      </a>
    </div>
  );
}
