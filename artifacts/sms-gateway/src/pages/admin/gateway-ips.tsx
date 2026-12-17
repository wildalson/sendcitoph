import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  CircleCheck,
  LockKeyhole,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/useAuth";
import { api, useText } from "@/pages/login";

type Entry = {
  id: number;
  destination: string;
  addedBy: string | null;
  createdAt: string;
};
type List = { entries: Entry[]; server: string[] };
type Change = { remove: Entry } | { address: string; port: number };
const path = "admin/gateway-ips";

export default function GatewayIps() {
  const { user, token } = useAuth();
  const t = useText();
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("");
  const [confirm, setConfirm] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const list = useQuery<List>({
    queryKey: ["admin", "gateway-ips", user?.id],
    enabled: !!token && user?.role === "admin",
    queryFn: () => api(path, token),
  });
  const change = useMutation({
    mutationFn: (action: Change) =>
      "remove" in action
        ? api(path + "/" + action.remove.id + "/remove", token, {})
        : api(path, token, action),
    onMutate: () => setNotice(""),
    onSuccess: async (result: Entry | { ok: boolean }, action) => {
      if ("destination" in result) {
        setAddress("");
        setPort("");
        setNotice(t("Approved|已允许") + " " + result.destination);
      } else if ("remove" in action) {
        setNotice(t("Removed|已移除") + " " + action.remove.destination);
      }
      setConfirm(null);
      await list.refetch();
    },
    onError: () => {
      void list.refetch();
    },
  });
  const rows = list.data?.entries ?? [];
  const fixed = list.data?.server ?? [];
  const busy = change.isPending;
  const disabled = busy || list.isError || !list.data;
  function edit(value: string) {
    setNotice("");
    change.reset();
    const pair = /^(\d{1,3}(?:\.\d{1,3}){3}|\[[a-f0-9:]+\]):(\d{1,5})$/i.exec(
      value.trim(),
    );
    if (pair) {
      setAddress(pair[1]);
      setPort(pair[2]);
    } else {
      setAddress(value);
    }
  }
  return (
    <main className="mx-auto w-full max-w-4xl space-y-6 px-4 py-6 sm:px-6">
      <header className="space-y-2">
        <Link
          href="/admin/studio/gateways"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-primary"
        >
          <ArrowLeft size={15} />
          {t("Provider routes|供应商路由")}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("Gateway IP whitelist|网关 IP 白名单")}
        </h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t(
            "Choose which provider addresses SendcitoPH can connect to. These approvals apply to all clients. Your aggregator manages access from your server separately.|设置 SendcitoPH 可以连接的供应商地址。审批对所有客户生效。聚合商需单独允许您的服务器 IP。",
          )}
        </p>
      </header>
      <section className="rounded-xl border bg-card p-5">
        <h2 className="font-semibold">
          {t("Allow a destination|添加目标地址")}
        </h2>
        <form
          className="mt-4 grid gap-3 sm:grid-cols-[minmax(0,1fr)_7rem_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (!disabled)
              change.mutate({ address: address.trim(), port: Number(port) });
          }}
        >
          <label className="grid min-w-0 gap-1.5 text-sm font-medium">
            {t("Public IP address|公网 IP 地址")}
            <Input
              value={address}
              onChange={(e) => edit(e.target.value)}
              maxLength={64}
              required
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              placeholder={t("IPv4, IPv6 or IP:port|IPv4、IPv6 或 IP:端口")}
            />
          </label>
          <label className="grid gap-1.5 text-sm font-medium">
            {t("Port|端口")}
            <Input
              value={port}
              inputMode="numeric"
              type="text"
              pattern="[0-9]{1,5}"
              maxLength={5}
              placeholder="8001"
              required
              disabled={busy}
              onChange={(e) => {
                setPort(e.target.value);
                setNotice("");
                change.reset();
              }}
            />
          </label>
          <Button type="submit" disabled={disabled || !address.trim() || !port}>
            <Plus />
            {t("Allow IP|允许 IP")}
          </Button>
        </form>
        <p className="mt-3 text-sm text-muted-foreground">
          {t(
            "Add each primary and backup IP with its exact port. Adding an IP does not enable a route or send a test message.|请分别添加主备 IP 及其准确端口。添加 IP 不会启用路由或发送测试短信。",
          )}
        </p>
        {notice && (
          <p
            role="status"
            className="mt-3 flex items-center gap-2 break-all text-sm font-medium text-primary"
          >
            <CircleCheck size={16} />
            {notice}
          </p>
        )}
        {change.error && (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {change.error.message}
          </p>
        )}
      </section>
      <section className="rounded-xl border bg-card">
        <header className="flex items-center justify-between gap-2 px-5 py-4">
          <h2 className="font-semibold">
            {t("Approved by admins|管理员已允许")}{" "}
            {list.data && (
              <span className="ml-1 text-muted-foreground">{rows.length}</span>
            )}
          </h2>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || list.isFetching}
            onClick={() => void list.refetch()}
          >
            <RefreshCw className={list.isFetching ? "animate-spin" : ""} />
            {t("Refresh|刷新")}
          </Button>
        </header>
        {list.isError ? (
          <p role="alert" className="px-5 pb-4 text-sm text-destructive">
            {t(
              "Could not load the whitelist. Refresh to try again.|未能加载白名单，请刷新重试。",
            )}
          </p>
        ) : list.isPending ? (
          <p role="status" className="px-5 pb-4 text-sm">
            {t("Loading…|正在加载…")}
          </p>
        ) : rows.length === 0 ? (
          <p className="border-t p-5 text-sm text-muted-foreground">
            {t("No admin approvals yet.|暂无管理员添加的地址。")}
          </p>
        ) : (
          <ul>
            {rows.map((row) => (
              <li key={row.id} className="space-y-3 border-t px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <code className="break-all text-sm font-medium">
                      {row.destination}
                    </code>
                    <p className="mt-1 break-words text-xs text-muted-foreground">
                      {row.addedBy ?? t("Former admin|原管理员")} ·{" "}
                      {new Date(row.createdAt).toLocaleString(
                        t("en-PH|zh-CN"),
                        {
                          dateStyle: "medium",
                          timeStyle: "short",
                          timeZone: "Asia/Manila",
                        },
                      )}{" "}
                      PHT
                    </p>
                  </div>
                  {confirm !== row.id && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      onClick={() => {
                        setConfirm(row.id);
                        setNotice("");
                        change.reset();
                      }}
                    >
                      <Trash2 />
                      {t("Remove|移除")}
                    </Button>
                  )}
                </div>
                {confirm === row.id && (
                  <div className="space-y-3 rounded-lg bg-muted p-3 text-sm">
                    <p>
                      {t(
                        "Remove this approval for all clients? Routes that rely on it may stop sending or checking delivery reports. Server approvals remain in effect.|要为所有客户移除此审批吗？依赖它的路由可能无法发送短信或查询回执。服务器配置的审批仍然有效。",
                      )}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={disabled}
                        onClick={() => change.mutate({ remove: row })}
                      >
                        {t("Confirm removal|确认移除")}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => setConfirm(null)}
                      >
                        {t("Cancel|取消")}
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      {!!fixed.length && !list.isError && (
        <section className="rounded-xl border p-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <LockKeyhole size={16} />
            {t("Managed on the server|由服务器管理")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {t(
              "These entries come from ORBIT_GATEWAY_HOSTS. A host without a port permits HTTPS on 443.|这些地址来自 ORBIT_GATEWAY_HOSTS。未指定端口的主机允许通过 443 端口连接 HTTPS。",
            )}
          </p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {fixed.map((host) => (
              <li
                className="max-w-full break-all rounded bg-muted px-2 py-1 font-mono text-sm"
                key={host}
              >
                {host}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
