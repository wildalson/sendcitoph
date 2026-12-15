import { useState, useRef, useEffect, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Redirect, useParams, useLocation } from "wouter";
import {
  ArrowUpRight,
  RefreshCw,
  Plus,
  X,
  Inbox,
  SlidersHorizontal,
  Send,
  CheckCircle2,
  Users,
  Layers,
  Wallet,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { detectOperator } from "@/lib/ph-operators";
import { can } from "@workspace/api-zod/permissions";
import { sections, path, visibleToClient } from "@/components/StudioNav";
import { api, Google, useText } from "./login";
import {
  fields,
  measure,
  phone,
  plan,
  managedCampaign,
  type Campaign,
  type Gateway,
  type State,
  type Contact,
} from "@workspace/api-zod/studio";

type RecordRow = {
  id: number;
  taskId: number;
  task: string;
  recipient: string;
  content: string;
  sender: string;
  gateway: string;
  estimate: string;
  sendResult: string;
  createdAt: string;
  deliveredAt: string | null;
  messageId: string;
  failReason: string | null;
};
type History = {
  task: {
    id: number;
    name: string;
    status: string;
    totalRecipients: number;
    deliveredCount: number;
    failedCount: number;
    createdAt: string;
  };
  job?: {
    id: string;
    status: string;
    due: string;
    error?: string;
    data: { flow: string; c: Campaign };
  };
};
type Data = {
  state: State;
  revision: number;
  products: { id: number; name: string }[];
  gateways: Gateway[];
  records: RecordRow[];
  history: History[];
  files: {
    id: number;
    kind: string;
    name: string;
    created: string;
    digest: string;
  }[];
  audit: { created: string; action: string }[];
  logins: { createdAt: string; ipAddress: string; success: boolean }[];
  admin: boolean;
  sandboxOnly: boolean;
  assignedSenders: State["senders"];
  clientName: string;
  reportsAllowed: boolean;
  uploadAllowed: boolean;
  exportAllowed: boolean;
};
type Props = Data & {
  page: string;
  client?: string;
  to: (id: string) => string;
  t: ReturnType<typeof useText>;
  save: (value: Partial<State>) => Promise<boolean>;
  act: (action: string, params?: object) => Promise<any>;
  notice: (s: string) => void;
  edit: (node: ReactNode) => void;
};
const money = (amount: number) =>
  amount.toLocaleString("en-PH", {
    style: "currency",
    currency: "PHP",
    maximumFractionDigits: 6,
  });
const date = (value: string, zone: string) =>
  new Date(value).toLocaleString("en-PH", {
    timeZone: zone,
    dateStyle: "medium",
    timeStyle: "short",
  });
const unique = (items: string[]) => Array.from(new Set(items));
const blank = (product = 0): Campaign => ({
  id: crypto.randomUUID(),
  product,
  name: "",
  body: "",
  gateway: "priority",
  sender: "",
  numbers: "",
  lists: [],
  consent: false,
});
const gatewayName = (p: Data, id: string) =>
  p.gateways.find((g) => g.id === id)?.name ?? id;
const sum = (rows: RecordRow[]) =>
  rows.reduce((a, r) => a + Number(r.estimate), 0);
const segments = (rows: RecordRow[]) =>
  rows.reduce((a, r) => a + measure(r.content).segments, 0);
function download(name: string, data: string) {
  const url = URL.createObjectURL(new Blob([data]));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
async function sheet(rows: object[], filename: string) {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(rows),
    "SendcitoPH",
  );
  XLSX.writeFile(wb, filename);
}
async function readSheet(file: File) {
  const XLSX = await import("xlsx");
  const wb = XLSX.read(await file.arrayBuffer(), { raw: true });
  return XLSX.utils
    .sheet_to_json<
      string[]
    >(wb.Sheets[wb.SheetNames[0]], { header: 1, blankrows: false, defval: "" })
    .map((row) => row.map(String));
}
function Table({ headers, rows }: { headers: string[]; rows: ReactNode[][] }) {
  const t = useText();
  return (
    <div className="tableWrap">
      <table>
        <thead>
          <tr>
            {headers.map((h, i) => (
              <th key={i}>{t(h)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && (
        <div className="empty">
          <Inbox />
          {t("No records to show|暂无记录")}
        </div>
      )}
    </div>
  );
}
function Badge({ value }: { value: string }) {
  return (
    <span className="status" data-status={value.toLowerCase()}>
      {value}
    </span>
  );
}
function Tabs({
  items,
  value,
  onChange,
}: {
  items: string[];
  value: number;
  onChange: (i: number) => void;
}) {
  const t = useText();
  return (
    <div className="tabs">
      {items.map((s, i) => (
        <button
          type="button"
          key={s}
          aria-pressed={i === value}
          onClick={() => onChange(i)}
        >
          {t(s)}
        </button>
      ))}
    </div>
  );
}
type Values = Record<string, string>;
function Editor({
  title,
  children,
  submit,
}: {
  title: string;
  children: ReactNode;
  submit: (data: Values, form: FormData) => void;
}) {
  const t = useText();
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        submit(Object.fromEntries(form) as Values, form);
      }}
    >
      <h2>{t(title)}</h2>
      {children}
      <button className="solid">{t("Save|保存")}</button>
    </form>
  );
}
function Field({
  label,
  id,
  value = "",
  type = "text",
  optional = false,
  options,
}: {
  label: string;
  id: string;
  value?: string | number;
  type?: string;
  optional?: boolean;
  options?: (string | [string, string])[];
}) {
  const t = useText();
  return (
    <label>
      {t(label)}
      {options ? (
        <select required={!optional} name={id} defaultValue={value}>
          {options.map((o) =>
            Array.isArray(o) ? (
              <option key={o[0]} value={o[0]}>
                {o[1]}
              </option>
            ) : (
              <option key={o}>{o}</option>
            ),
          )}
        </select>
      ) : (
        <input
          name={id}
          required={!optional}
          type={type}
          step="any"
          min={type === "number" ? 0 : undefined}
          defaultValue={value}
          autoComplete={type === "password" ? "new-password" : "off"}
        />
      )}
    </label>
  );
}
function Body({
  initial = "",
  onChange,
}: {
  initial?: string;
  onChange?: (s: string) => void;
}) {
  const t = useText(),
    ref = useRef<HTMLTextAreaElement>(null);
  const [local, setLocal] = useState(initial);
  const value = onChange ? initial : local;
  const change = onChange ?? setLocal;
  const info = measure(value);
  return (
    <div className="stack">
      <label>
        {t("Message|短信内容")}
        <textarea
          name="body"
          ref={ref}
          rows={5}
          required
          maxLength={5000}
          value={value}
          placeholder={t("Write your message…|输入短信内容…")}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <div className="row tags">
        {[...fields, "STOP"].map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => {
              const el = ref.current!;
              el.setRangeText(
                key === "STOP" ? " Reply STOP to opt out." : "{{" + key + "}}",
                el.selectionStart,
                el.selectionEnd,
                "end",
              );
              change(el.value);
              el.focus();
            }}
          >
            + {key}
          </button>
        ))}
      </div>
      <small>
        {info.encoding} · {info.units} {t("units|单位")} · {info.segments}{" "}
        {t("segments before personalization|段（替换前）")}
      </small>
    </div>
  );
}

export default function Studio() {
  const [location] = useLocation(),
    { user, token } = useAuth(),
    t = useText(),
    cache = useQueryClient();
  const params = useParams<{ client?: string; page?: string }>();
  const adminView = location.startsWith("/admin/");
  const selectedClient = params.client;
  const to = (id: string) =>
    adminView
      ? selectedClient
        ? `/admin/clients/${selectedClient}/studio/${id}`
        : `/admin/studio/${id}`
      : path(id);
  const section = sections.find(([id]) => location === to(id));
  const page = section?.[0] ?? "home";
  const [message, notice] = useState("");
  const [modal, setModal] = useState<ReactNode>();
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (modal) dialog.current?.showModal();
  }, [modal]);
  const query = useQuery<Data>({
    queryKey: ["studio", user?.id, selectedClient],
    queryFn: () =>
      api(
        selectedClient
          ? "studio?client=" + encodeURIComponent(selectedClient)
          : "studio",
        token,
      ),
    enabled:
      !!user &&
      (adminView ? user.role === "admin" : visibleToClient(page, user)),
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchInterval: page === "campaigns" ? 15000 : false,
  });
  if (!adminView && user && !visibleToClient(page, user))
    return <Redirect to={page === "usage" ? "/billing" : "/"} />;
  const adminPages = selectedClient
    ? [
        "gateways",
        "senders",
        "campaigns",
        "reports",
        "usage",
        "backups",
        "checks",
        "help",
      ]
    : ["senders", "usage", "backups", "help", "settings", "gateways"];
  if (adminView && !adminPages.includes(page)) return <Redirect to="/admin" />;
  const data = query.data;
  if (!data)
    return (
      <div className="studio">
        {query.error?.message ?? t("Loading workspace…|正在加载…")}{" "}
        <button onClick={() => query.refetch()}>
          <RefreshCw size={16} />
        </button>
      </div>
    );
  async function act(action: string, params: object = {}) {
    setBusy(true);
    notice("");
    try {
      const result = await api("studio", token, {
        action,
        client: selectedClient,
        revision: data!.revision,
        ...params,
      });
      if (!["Inspect", "Download"].includes(action)) {
        setModal(null);
        notice(t("Changes saved|已保存"));
        await cache.invalidateQueries();
      }
      return result;
    } catch (e: any) {
      notice(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const props: Props = {
    ...data,
    page,
    client: selectedClient,
    to,
    t,
    act,
    notice,
    edit: (node) => {
      notice("");
      setModal(node);
    },
    save: async (patch) =>
      !!(await act("Save", { data: { ...data.state, ...patch } })),
  };
  const Page = {
    home: Dashboard,
    compose: Compose,
    campaigns: Campaigns,
    contacts: Contacts,
    templates: Library,
    flows: Campaigns,
    gateways: Connections,
    senders: Connections,
    reports: Reports,
    usage: Usage,
    backups: Backups,
    checks: Checks,
    help: Help,
    settings: Settings,
  }[page];
  return (
    <div className="studio">
      <div className="row heading">
        <div>
          <small>
            {data.state.organization || data.clientName} &nbsp;/&nbsp;{" "}
            {t(
              adminView
                ? "Operator console|运营控制台"
                : "Client portal|客户门户",
            )}
          </small>
          <h1>{section ? t(section[1]) : t("Overview|概览")}</h1>
        </div>
        <div className="row">
          <button title={t("Refresh|刷新")} onClick={() => query.refetch()}>
            <RefreshCw
              className={query.isFetching ? "animate-spin" : ""}
              size={16}
            />
          </button>
          {!adminView && user && can(user, "sendSms") && page !== "compose" && (
            <Link className="solid btn" href={path("compose")}>
              <Plus size={16} />
              {t("New message|新建短信")}
            </Link>
          )}
        </div>
      </div>
      {selectedClient && (
        <div className="row mb-5">
          <Link href={`/admin/clients/${selectedClient}`}>
            ← {t("Client account|客户账户")}
          </Link>
          {sections
            .filter(([id]) => adminPages.includes(id))
            .map(([id, title]) => (
              <Link
                key={id}
                className={page === id ? "btn solid" : "btn"}
                href={to(id)}
              >
                {t(title)}
              </Link>
            ))}
        </div>
      )}
      {!modal && (message || query.error) && (
        <div role="status">
          {query.error?.message || message}
          <button onClick={() => notice("")}>
            <X size={14} />
          </button>
        </div>
      )}
      <fieldset disabled={busy} className="stack">
        {adminView &&
          !selectedClient &&
          ["usage", "backups", "gateways"].includes(page) && (
            <ClientWorkspacePicker page={page} />
          )}
        {(!["usage", "gateways"].includes(page) || selectedClient) && (
          <Page key={location} {...props} />
        )}
      </fieldset>
      {modal && (
        <dialog ref={dialog} onCancel={() => setModal(null)}>
          <button
            className="close"
            aria-label="Close"
            onClick={() => setModal(null)}
          >
            <X size={16} />
          </button>
          <fieldset disabled={busy}>{modal}</fieldset>
          {message && <p role="alert">{message}</p>}
        </dialog>
      )}
    </div>
  );
}

function Compose(p: Props) {
  const { state, t } = p;
  const { user: account } = useAuth();
  const bulkAllowed = !!account && can(account, "sendBulkSms");
  const [, go] = useLocation();
  const params = new URLSearchParams(window.location.search);
  const [c, set] = useState(
    () =>
      state.drafts.find((d) => d.id === params.get("draft")) ?? {
        ...blank(p.products[0]?.id),
        body:
          state.templates.find((r) => r.name === params.get("template"))
            ?.body ?? "",
      },
  );
  const update = (patch: Partial<Campaign>) =>
    set((prev) => ({ ...prev, ...patch }));
  const [bulk, setBulk] = useState(bulkAllowed && c.lists.length ? 1 : 0);
  const [timing, setTiming] = useState(0);
  const [due, setDue] = useState("");
  const current = managedCampaign(
    {
      ...c,
      name: c.name.trim() || t("Untitled broadcast|未命名活动"),
      lists: bulk && bulkAllowed ? c.lists : [],
    },
    p.gateways,
    p.sandboxOnly,
  );
  const result = plan(
    current,
    { ...state, senders: p.assignedSenders },
    p.gateways,
    timing && Number.isFinite(Date.parse(due)) ? new Date(due) : new Date(),
  );
  const { messages } = result;
  const first = messages[0];
  const carrierCounts = new Map<string, number>();
  for (const { recipient } of messages) {
    const carrier =
      detectOperator(recipient)?.routeVia ?? t("Other or unknown|其他或未知");
    carrierCounts.set(carrier, (carrierCounts.get(carrier) ?? 0) + 1);
  }
  const cost = messages.reduce(
    (total, message) =>
      total +
      (message.routes[0]?.g.id === "test"
        ? 0
        : (account?.smsRate ?? 0) * message.info.segments),
    0,
  );
  async function queue() {
    if (
      !confirm(
        t("Queue this campaign?|确认加入发送队列？") +
          " " +
          messages.length +
          " · " +
          money(cost),
      )
    )
      return;
    if (
      await p.act("Queue", {
        data: current,
        due: timing ? new Date(due).toISOString() : null,
      })
    )
      go(path("campaigns"));
  }
  return (
    <>
      <Tabs
        items={["Direct numbers|直接输入", "Contact lists|联系人列表"]}
        value={bulk}
        onChange={(i) => {
          if (!i || bulkAllowed) setBulk(i);
          else
            p.notice(
              t(
                "Bulk sending is disabled for this account.|此账户已禁用群发。",
              ),
            );
        }}
      />
      <div className="split">
        <article className="stack">
          <div className="pair">
            <label>
              {t("Campaign name|活动名称")}
              <input
                placeholder={current.name}
                value={c.name}
                onChange={(e) => update({ name: e.target.value })}
              />
            </label>
            <label>
              {t("Workspace|工作区")}
              <select
                value={c.product}
                onChange={(e) => update({ product: Number(e.target.value) })}
              >
                <option value={0}>—</option>
                {p.products.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {!p.products.length && (
            <Link href="/workspaces">
              {t("Set up a workspace →|设置工作区 →")}
            </Link>
          )}
          {current.gateway === "test" && (
            <small>
              {t("Sandbox mode · messages are simulated|沙盒模式 · 仅模拟发送")}
            </small>
          )}
          {!!bulk && (
            <div className="row">
              {state.lists.map((l) => (
                <label key={l}>
                  <input
                    type="checkbox"
                    checked={c.lists.includes(l)}
                    onChange={(e) =>
                      update({
                        lists: e.target.checked
                          ? [...c.lists, l]
                          : c.lists.filter((v) => v !== l),
                      })
                    }
                  />{" "}
                  {l}
                </label>
              ))}
              <Link href={path("contacts")}>{t("Manage lists|管理列表")}</Link>
            </div>
          )}
          <label>
            {t("Mobile numbers|手机号")}
            <textarea
              rows={2}
              placeholder="09…, +63…, +1…"
              value={c.numbers}
              onChange={(e) => update({ numbers: e.target.value })}
            />
          </label>
          {p.uploadAllowed && (
            <label className="file">
              {t("Import first column · CSV / Excel|导入首列 · CSV / Excel")}
              <input
                type="file"
                accept=".csv,.xlsx,.xls"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (file)
                    try {
                      const rows = await readSheet(file);
                      update({
                        numbers: [
                          c.numbers,
                          ...rows
                            .map((r) => r[0])
                            .filter(
                              (v) => v && !/^(phone|mobile|number)$/i.test(v),
                            ),
                        ].join("\n"),
                      });
                    } catch {
                      p.notice("Invalid spreadsheet");
                    }
                }}
              />
            </label>
          )}
          {current.gateway !== "test" && (
            <small>
              {t(
                "Live SMS is sent to subscribed contacts in your audience.|正式短信仅发送给通讯录中已订阅的联系人。",
              )}
            </small>
          )}
          <select
            aria-label="Template"
            value=""
            onChange={(e) =>
              update({ body: state.templates[Number(e.target.value)].body })
            }
          >
            <option value="">{t("Insert a template|插入模板")}</option>
            {state.templates.map((r, i) => (
              <option key={i} value={i}>
                {r.name}
              </option>
            ))}
          </select>
          <Body initial={c.body} onChange={(body) => update({ body })} />
        </article>
        <article className="stack stickyPanel">
          <h2>{t("Message preview|短信预览")}</h2>
          <div className="handset">
            <strong>
              {first?.routes[0]?.sender || t("Provider default|供应商默认")}
            </strong>
            <p>
              {first?.content ||
                c.body ||
                t("Your message will appear here.|短信将显示在这里。")}
            </p>
          </div>
          {first && (
            <small>
              {first.recipient} · {detectOperator(first.recipient)?.routeVia} ·{" "}
              {first.info.encoding} · {first.info.segments} SMS
            </small>
          )}
          {carrierCounts.size > 0 && (
            <details>
              <summary>{t("Estimated carrier mix|预计运营商分布")}</summary>
              <div className="row">
                {Array.from(carrierCounts, ([name, count]) => (
                  <Badge key={name} value={name + " · " + count} />
                ))}
              </div>
              <small>
                {t(
                  "Based on number prefixes. Ported numbers may use another network.|依据号码前缀推算。携号转网号码可能使用其他网络。",
                )}
              </small>
            </details>
          )}
          <div className="line">
            {t("Eligible recipients|符合条件")}
            <b>{messages.length}</b>
          </div>
          <div className="line">
            {t("Excluded / invalid|排除 / 无效")}
            <b>
              {result.excluded} / {result.invalid}
            </b>
          </div>
          <div className="line">
            {t("Total segments|总段数")}
            <b>{messages.reduce((a, m) => a + m.info.segments, 0)}</b>
          </div>
          <div className="line">
            {t("Estimated hold · PHP per segment|预计冻结金额 · 按短信段计费")}
            <b>{result.error ? "—" : money(cost)}</b>
          </div>
          <Tabs
            items={["Now|立即", "Schedule|定时"]}
            value={timing}
            onChange={setTiming}
          />
          {!!timing && (
            <label>
              {Intl.DateTimeFormat().resolvedOptions().timeZone}
              <input
                type="datetime-local"
                value={due}
                onChange={(e) => setDue(e.target.value)}
              />
            </label>
          )}
          {result.error && <small>{result.error}</small>}
          <button
            className="solid"
            disabled={
              !!result.error ||
              (!bulkAllowed && messages.length > 1) ||
              !c.product ||
              (!!timing && !(Date.parse(due) > Date.now()))
            }
            onClick={queue}
          >
            <Send size={16} />
            {t(
              current.gateway === "test"
                ? "Simulate campaign|模拟活动"
                : timing
                  ? "Schedule|定时发送"
                  : "Send now|立即发送",
            )}
          </button>
          <button
            onClick={async () => {
              if (
                await p.save({
                  drafts: [
                    current,
                    ...state.drafts.filter((d) => d.id !== c.id),
                  ],
                })
              )
                go(path("campaigns"));
            }}
          >
            {t("Save draft|保存草稿")}
          </button>
        </article>
      </div>
    </>
  );
}
function Lists({
  lists,
  selected = [],
}: {
  lists: string[];
  selected?: string[];
}) {
  return (
    <div className="row">
      {lists.map((l) => (
        <label key={l}>
          <input
            name="lists"
            type="checkbox"
            defaultChecked={selected.includes(l)}
            value={l}
          />{" "}
          {l}
        </label>
      ))}
    </div>
  );
}
function Campaigns(p: Props) {
  const { t, state } = p,
    automation = p.page === "flows";
  const [tab, set] = useState(0);
  const states = [
    "All|全部",
    "Draft|草稿",
    "Scheduled|定时",
    "Paused|暂停",
    "Sending|发送中",
    "Completed|完成",
    "Failed|失败",
    "Cancelled|已取消",
  ];
  function workflow() {
    p.edit(
      <Editor
        title="New workflow|新流程"
        submit={(v, form) => {
          const lists = form.getAll("lists").map(String);
          if (v.trigger === "Daily" && !lists.length) {
            p.notice(t("Select a list|选择列表"));
            return;
          }
          p.save({
            flows: [
              ...state.flows,
              {
                ...blank(),
                ...v,
                product: Number(v.product),
                trigger: v.trigger as "Daily" | "Opt-in",
                time: v.time,
                lists,
                enabled: false,
              },
            ],
          });
        }}
      >
        <Field label="Name|名称" id="name" />
        <Field
          label="Workspace|工作区"
          id="product"
          options={p.products.map((r) => [String(r.id), r.name])}
        />
        <div className="pair">
          <Field
            label="Trigger|触发条件"
            id="trigger"
            options={["Opt-in", "Daily"]}
          />
          <Field label={state.timezone} id="time" type="time" value="09:00" />
        </div>
        <small>
          {t(
            "Daily runs require a list. Opt-in runs when a contact subscribes, including imports.|每日流程需要列表。订阅流程在联系人订阅时触发，包括导入。",
          )}
        </small>
        <Lists lists={state.lists} />
        <Body />
      </Editor>,
    );
  }
  return (
    <>
      {automation ? (
        <>
          <div className="row">
            <button onClick={workflow}>
              <Plus size={16} />
              {t("Workflow|流程")}
            </button>
          </div>
          <Table
            headers={[
              "Workflow|流程",
              "Trigger|触发条件",
              "Lists|列表",
              "Message|短信",
              "Status|状态",
              "",
            ]}
            rows={state.flows.map((f) => [
              f.name,
              f.trigger === "Daily"
                ? f.time + " · " + state.timezone
                : f.trigger,
              f.lists.join(", "),
              f.body,
              <Badge value={f.enabled ? "Active" : "Paused"} />,
              <div className="row">
                <button
                  onClick={() => {
                    if (
                      f.enabled ||
                      confirm(
                        t(
                          "Enable automatic sends? Daily workflows can run immediately after their scheduled time.|启用自动发送？超过预定时间的每日流程可立即执行。",
                        ),
                      )
                    )
                      p.save({
                        flows: state.flows.map((v) =>
                          v === f ? { ...f, enabled: !f.enabled } : v,
                        ),
                      });
                  }}
                >
                  {t(f.enabled ? "Pause|暂停" : "Enable|启用")}
                </button>
                <Remove
                  run={() =>
                    p.save({ flows: state.flows.filter((v) => v !== f) })
                  }
                />
              </div>,
            ])}
          />
          <h2>{t("Execution history|执行历史")}</h2>
        </>
      ) : (
        <Tabs items={states} value={tab} onChange={set} />
      )}
      {!automation &&
        !p.client &&
        (!tab || tab === 1) &&
        state.drafts.map((d) => (
          <article className="line" key={d.id}>
            <b>{d.name}</b>
            <Badge value="Draft" />
            <Link href={"/tasks/new?draft=" + d.id}>
              {t("Open draft →|打开草稿 →")}
            </Link>
            <Remove
              run={() =>
                p.save({ drafts: state.drafts.filter((v) => v !== d) })
              }
            />
          </article>
        ))}
      {(tab !== 1 || !state.drafts.length || !!p.client) && (
        <Table
          headers={[
            "Campaign|活动",
            "Time|时间",
            "Status|状态",
            "Audience|人数",
            "Delivered / failed|送达 / 失败",
            "Estimate|预估",
            "",
          ]}
          rows={p.history
            .filter(({ task, job }) =>
              automation
                ? job?.data.flow
                : !tab ||
                  states[tab]
                    .toLowerCase()
                    .startsWith(
                      (job?.status || task.status).toLowerCase() + "|",
                    ),
            )
            .map(({ task, job }) => [
              <Link href={p.client ? p.to("reports") : "/tasks/" + task.id}>
                {task.name}
                {job?.data.c.gateway === "test" && " · Sandbox"}
              </Link>,
              date(job?.due ?? task.createdAt, state.timezone),
              <>
                <Badge value={job?.status ?? task.status} />
                {job?.error}
              </>,
              task.totalRecipients,
              task.deliveredCount + " / " + task.failedCount,
              money(sum(p.records.filter((r) => r.taskId === task.id))),
              job && ["Scheduled", "Paused"].includes(job.status) && (
                <div className="row">
                  <button
                    onClick={() =>
                      p.act(job.status === "Paused" ? "Resume" : "Pause", {
                        id: job.id,
                      })
                    }
                  >
                    {t(job.status === "Paused" ? "Resume|继续" : "Pause|暂停")}
                  </button>
                  <button
                    onClick={() =>
                      p.edit(
                        <Editor
                          title="Reschedule campaign|更改发送时间"
                          submit={(v) =>
                            p.act("Reschedule", {
                              id: job.id,
                              due: new Date(v.due).toISOString(),
                            })
                          }
                        >
                          <Field
                            label={
                              Intl.DateTimeFormat().resolvedOptions().timeZone
                            }
                            id="due"
                            type="datetime-local"
                          />
                        </Editor>,
                      )
                    }
                  >
                    {t("Reschedule|改期")}
                  </button>
                  <button
                    onClick={() => {
                      if (
                        confirm(
                          t(
                            "Cancel this campaign and keep it in history?|取消此活动并保留历史记录？",
                          ),
                        )
                      )
                        p.act("Cancel", { id: job.id });
                    }}
                  >
                    {t("Cancel|取消")}
                  </button>
                </div>
              ),
            ])}
        />
      )}
    </>
  );
}
function Remove({ run }: { run: () => void }) {
  const t = useText();
  return (
    <button
      type="button"
      title={t("Delete|删除")}
      onClick={() => {
        if (confirm(t("Remove this item?|删除此项？"))) run();
      }}
    >
      <X size={14} />
    </button>
  );
}
function Library(p: Props) {
  const { t, state } = p;
  function editor(row?: State["templates"][number]) {
    p.edit(
      <Editor
        title="Message template|短信模板"
        submit={(v) => {
          if (
            state.templates.some((r) => r !== row && r.name === v.name.trim())
          )
            return p.notice("Name already used");
          p.save({
            templates: [
              {
                name: v.name,
                category: v.category,
                language: v.language,
                body: v.body,
              },
              ...state.templates.filter((r) => r !== row),
            ],
          });
        }}
      >
        <Field label="Name|名称" id="name" value={row?.name} />
        <div className="pair">
          <Field
            label="Category|分类"
            id="category"
            options={["Transactional", "Promotional", "OTP"]}
            value={row?.category}
          />
          <Field
            label="Language|语言"
            id="language"
            options={["English", "中文", "Filipino", "Other"]}
            value={row?.language}
          />
        </div>
        <Body initial={row?.body} />
      </Editor>,
    );
  }
  return (
    <>
      <div className="row">
        <button onClick={() => editor()}>
          <Plus size={16} />
          {t("Template|模板")}
        </button>
      </div>
      <div className="cards">
        {state.templates.map((r) => (
          <article key={r.name} className="stack">
            <small>
              {r.category} · {r.language}
            </small>
            <h2>{r.name}</h2>
            <p>{r.body}</p>
            <div className="row">
              <Link
                className="btn solid"
                href={"/tasks/new?template=" + encodeURIComponent(r.name)}
              >
                {t("Use template|使用模板")}
              </Link>
              <button onClick={() => editor(r)}>{t("Edit|编辑")}</button>
              <Remove
                run={() =>
                  p.save({ templates: state.templates.filter((v) => v !== r) })
                }
              />
            </div>
          </article>
        ))}
      </div>
      {!state.templates.length && (
        <article className="empty">
          <Inbox />
          {t(
            "Save reusable messages with contact fields here.|在这里保存带有联系人字段的短信模板。",
          )}
        </article>
      )}
    </>
  );
}
function Contacts(p: Props) {
  const { state, t } = p;
  const [tab, set] = useState(0),
    [search, query] = useState(""),
    [list, filter] = useState(""),
    [status, consent] = useState("");
  const statuses = ["Pending", "Subscribed", "Blocked"];
  function parse(v: Values, lists: string[]): Contact {
    const number = phone(v.phone || "");
    if (!number)
      throw Error(t("Invalid phone number|无效手机号") + " · " + v.phone);
    return {
      phone: number.number,
      firstName: v.firstName || "",
      lastName: v.lastName || "",
      city: v.city || "",
      company: v.company || "",
      custom1: v.custom1 || "",
      tags: v.tags || "",
      lists,
      consent: (v.consent || "Pending") as Contact["consent"],
    };
  }
  function editor(row?: Contact) {
    p.edit(
      <Editor
        title="Contact|联系人"
        submit={(v, form) => {
          try {
            const c = parse(v, form.getAll("lists").map(String));
            if (state.contacts.some((r) => r !== row && r.phone === c.phone))
              throw Error("Number already exists");
            p.save({
              contacts: [c, ...state.contacts.filter((r) => r !== row)],
            });
          } catch (e: any) {
            p.notice(e.message);
          }
        }}
      >
        <label>
          {t("Mobile|手机")}
          <input
            name="phone"
            required
            readOnly={!!row}
            defaultValue={row?.phone}
          />
        </label>
        <div className="pair">
          {([...fields, "tags"] as const).map((key, i) => (
            <Field
              key={key}
              label={
                [
                  "First name|名",
                  "Last name|姓",
                  "Company|公司",
                  "City|城市",
                  "Custom field|自定义",
                  "Tags|标签",
                ][i]
              }
              optional
              id={key}
              value={row?.[key]}
            />
          ))}
        </div>
        <Lists lists={state.lists} selected={row?.lists} />
        <Field
          label="Consent|同意状态"
          id="consent"
          value={row?.consent ?? (tab === 2 ? "Blocked" : "Pending")}
          options={statuses}
        />
        <small>
          {t(
            "Subscribed confirms opt-in and may trigger active workflows.|订阅表示已同意，并可能触发流程。",
          )}
        </small>
      </Editor>,
    );
  }
  async function upload(file: File) {
    try {
      const [keys, ...rows] = await readSheet(file);
      if (!keys?.includes("phone")) throw Error("Missing phone column");
      const contacts = new Map(state.contacts.map((c) => [c.phone, c]));
      let skipped = 0;
      for (const row of rows) {
        const v = Object.fromEntries(keys.map((key, i) => [key, row[i] ?? ""]));
        const c = parse(
          v,
          unique(
            (v.lists || "")
              .split(";")
              .map((s) => s.trim())
              .filter(Boolean),
          ),
        );
        const old = contacts.get(c.phone);
        if (old) {
          skipped++;
          if (c.consent === "Blocked")
            contacts.set(c.phone, { ...old, consent: "Blocked" });
        } else contacts.set(c.phone, c);
      }
      const values = Array.from(contacts.values());
      if (
        confirm(
          t(
            "Import contacts? Block requests apply to duplicates. Subscriptions may trigger workflows.|导入联系人？重复号码仍会应用屏蔽。订阅可能触发流程。",
          ) +
            " +" +
            (rows.length - skipped) +
            " / " +
            skipped +
            " " +
            t("duplicates|重复"),
        )
      )
        await p.act("Save", {
          importContacts: true,
          data: {
            ...state,
            contacts: values,
            lists: unique([...state.lists, ...values.flatMap((r) => r.lists)]),
          },
        });
    } catch (e: any) {
      p.notice(e.message);
    }
  }
  const visible = state.contacts.filter(
    (c) =>
      (!list || c.lists.includes(list)) &&
      (!status || c.consent === status) &&
      (tab !== 2 || c.consent === "Blocked") &&
      Object.values(c).join(" ").toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <>
      <Metrics
        entries={[
          [t("Contacts|联系人"), state.contacts.length],
          ...statuses.map(
            (s) =>
              [s, state.contacts.filter((c) => c.consent === s).length] as [
                string,
                number,
              ],
          ),
        ]}
      />
      <Tabs
        items={[
          "Directory|通讯录",
          "Lists|列表",
          "Suppression|屏蔽",
          "Import|导入",
        ]}
        value={tab}
        onChange={(i) => {
          set(i);
          consent("");
          filter("");
          query("");
        }}
      />
      {tab === 1 ? (
        <>
          <div className="row">
            <button
              onClick={() =>
                p.edit(
                  <Editor
                    title="New list|新列表"
                    submit={(v) =>
                      p.save({ lists: unique([...state.lists, v.name.trim()]) })
                    }
                  >
                    <Field label="Name|名称" id="name" />
                  </Editor>,
                )
              }
            >
              + {t("List|列表")}
            </button>
          </div>
          <Table
            headers={["List|列表", "Members|人数", ""]}
            rows={state.lists.map((l) => [
              <button
                onClick={() => {
                  set(0);
                  filter(l);
                }}
              >
                {l}
              </button>,
              state.contacts.filter((c) => c.lists.includes(l)).length,
              <Remove
                run={() => {
                  if (
                    [...state.flows, ...state.drafts].some((c) =>
                      c.lists.includes(l),
                    )
                  )
                    return p.notice("List used by draft or automation");
                  p.save({
                    lists: state.lists.filter((v) => v !== l),
                    contacts: state.contacts.map((c) => ({
                      ...c,
                      lists: c.lists.filter((v) => v !== l),
                    })),
                  });
                }}
              />,
            ])}
          />
        </>
      ) : tab === 3 ? (
        <article className="stack">
          <h2>CSV / Excel</h2>
          <p>
            {t(
              "Use phone and optional profile columns. Separate lists with a semicolon. Consent defaults to Pending. Use Subscribed only for confirmed opt-ins or Blocked for opt-outs.|手机号必填。用分号分隔列表。默认 Pending，已同意填 Subscribed，退订填 Blocked。",
            )}
          </p>
          <div className="row">
            {["csv", "xlsx"].map((ext) => (
              <button
                key={ext}
                onClick={() =>
                  sheet(
                    [
                      Object.fromEntries(
                        ["phone", ...fields, "tags", "lists", "consent"].map(
                          (k) => [k, ""],
                        ),
                      ),
                    ],
                    "contacts." + ext,
                  )
                }
              >
                {t("Download template|下载模板")} · {ext}
              </button>
            ))}
          </div>
          {p.uploadAllowed ? (
            <input
              type="file"
              accept=".csv,.xls,.xlsx"
              onChange={(e) => {
                if (e.target.files?.[0]) upload(e.target.files[0]);
                e.target.value = "";
              }}
            />
          ) : (
            <small>
              {t(
                "Ask your administrator to enable contact uploads.|请管理员开启联系人上传权限。",
              )}
            </small>
          )}
        </article>
      ) : (
        <>
          <div className="row filters">
            <input
              placeholder={t("Search contacts|搜索联系人")}
              value={search}
              onChange={(e) => query(e.target.value)}
            />
            <select value={list} onChange={(e) => filter(e.target.value)}>
              <option value="">{t("All lists|所有列表")}</option>
              {state.lists.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
            {tab === 0 && (
              <select value={status} onChange={(e) => consent(e.target.value)}>
                <option value="">{t("All statuses|所有状态")}</option>
                {statuses.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            )}
            <button onClick={() => editor()}>+ {t("Contact|联系人")}</button>
          </div>
          <Table
            headers={[
              "Mobile|手机",
              "Name|姓名",
              "Company / city|公司 / 城市",
              "Lists|列表",
              "Consent|同意状态",
              "",
            ]}
            rows={visible.map((c) => [
              c.phone,
              c.firstName + " " + c.lastName,
              [c.company, c.city].filter(Boolean).join(" · "),
              c.lists.join(", "),
              <Badge value={c.consent} />,
              <div className="row">
                <button onClick={() => editor(c)}>{t("Edit|编辑")}</button>
                {c.consent === "Subscribed" && (
                  <Remove
                    run={() =>
                      p.save({
                        contacts: state.contacts.filter((v) => v !== c),
                      })
                    }
                  />
                )}
              </div>,
            ])}
          />
        </>
      )}
    </>
  );
}

function Metrics({ entries }: { entries: [string, ReactNode][] }) {
  return (
    <div className="metrics">
      {entries.map(([name, value], i) => {
        const Icon = [Send, CheckCircle2, Layers, Wallet, Users][i % 5];
        return (
          <article key={name}>
            <div className="line">
              <small>{name}</small>
              <Icon size={17} />
            </div>
            <strong>{value}</strong>
          </article>
        );
      })}
    </div>
  );
}
function Dashboard(p: Props) {
  const { state, t } = p;
  const [tab, set] = useState(p.reportsAllowed ? 0 : 1);
  const rows = p.records.filter((r) => r.gateway !== "test");
  const labels = ["delivered", "submitted", "failed", "unknown"];
  const names = [
    "Delivered|已送达",
    "Pending|待确认",
    "Failed|失败",
    "Unknown|未知",
  ];
  const colors = ["#15803d", "#7c3aed", "#dc2626", "#b45309"];
  const counts = labels.map(
    (s) => rows.filter((r) => r.sendResult === s).length,
  );
  const rate = (n: number) =>
    rows.length ? ((n / rows.length) * 100).toFixed(1) + "%" : "—";
  const today = new Date().toLocaleDateString("sv-SE", {
    timeZone: state.timezone,
  });
  const days = Array.from({ length: 14 }, (_, i) =>
    new Date(Date.parse(today) - (13 - i) * 86400000)
      .toISOString()
      .slice(0, 10),
  );
  const byDay = rows.map((r) => ({
    day: new Date(r.createdAt).toLocaleDateString("sv-SE", {
      timeZone: state.timezone,
    }),
    status: r.sendResult,
  }));
  const volumes = days.map((d) => byDay.filter((r) => r.day === d));
  const max = Math.max(1, ...volumes.map((v) => v.length));
  let cursor = 0;
  const stops = counts.map((n, i) => {
    const start = cursor;
    cursor += (100 * n) / (rows.length || 1);
    return colors[i] + " " + start + "% " + cursor + "%";
  });
  const widgets = [
    "Totals|总计",
    "Daily volume|每日发送量",
    "Delivery outcomes|送达结果",
    "Recent campaigns|最近活动",
  ];
  const visible = (i: number) =>
    tab !== 0 || !state.hidden.includes(widgets[i]);
  return (
    <>
      <div className="line">
        <Tabs
          items={
            p.reportsAllowed
              ? [
                  "Summary|摘要",
                  "Operations|运营",
                  "Delivery|送达",
                  "Campaigns|活动",
                ]
              : ["Operations|运营", "Campaigns|活动"]
          }
          value={p.reportsAllowed ? tab : tab === 1 ? 0 : 1}
          onChange={(index) =>
            set(p.reportsAllowed ? index : index === 0 ? 1 : 3)
          }
        />
        <div className="row">
          <Link href="/overview">{t("Account dashboard|账户概览")} ↗</Link>
          <Link href="/billing">
            {t("Account balance & charges|账户余额与费用")} ↗
          </Link>
          {!tab && (
            <button
              title={t("Customize|自定义")}
              onClick={() =>
                p.edit(
                  <Editor
                    title="Show on summary|摘要显示"
                    submit={(_, form) =>
                      p.save({ hidden: widgets.filter((w) => !form.has(w)) })
                    }
                  >
                    {widgets.map((w) => (
                      <label key={w}>
                        <input
                          name={w}
                          type="checkbox"
                          defaultChecked={!state.hidden.includes(w)}
                        />{" "}
                        {t(w)}
                      </label>
                    ))}
                  </Editor>,
                )
              }
            >
              <SlidersHorizontal size={16} />
            </button>
          )}
        </div>
      </div>
      {tab < 3 && visible(0) && (
        <Metrics
          entries={
            tab === 1
              ? [
                  [t("Contacts|联系人"), state.contacts.length],
                  [t("Campaigns|活动"), p.history.length + state.drafts.length],
                  [
                    t("Scheduled|已排期"),
                    p.history.filter((h) => h.job?.status === "Scheduled")
                      .length,
                  ],
                  [
                    t("Live routes|实际路由"),
                    p.gateways.filter((g) => g.enabled && g.id !== "test")
                      .length,
                  ],
                ]
              : [
                  [t("Live attempts|实际发送尝试"), rows.length],
                  [t("Delivery rate|送达率"), rate(counts[0])],
                  [t("Failure rate|失败率"), rate(counts[2])],
                  [
                    t("Estimated account charges|预计账户费用"),
                    money(sum(rows)),
                  ],
                ]
          }
        />
      )}
      {(tab === 0 || tab === 2) && (
        <div className="charts">
          {visible(1) && (
            <article>
              <div className="line">
                <h2>{t(widgets[1])}</h2>
                <small>{t("Last 14 days|最近14天")}</small>
              </div>
              <div className="chart">
                {volumes.map((items, i) => (
                  <div key={i} title={days[i] + " · " + items.length}>
                    {labels.map((s, j) => (
                      <span
                        key={s}
                        style={{
                          background: colors[j],
                          height:
                            (items.filter((r) => r.status === s).length / max) *
                              100 +
                            "%",
                        }}
                      />
                    ))}
                  </div>
                ))}
                {!volumes.some((v) => v.length) && (
                  <small>
                    {t("No live traffic in this period|期间无实际发送记录")}
                  </small>
                )}
              </div>
              <small className="line">
                <span>{days[0].slice(5)}</span>
                <span>{today.slice(5)}</span>
              </small>
            </article>
          )}
          {visible(2) && (
            <article>
              <div className="line">
                <h2>{t(widgets[2])}</h2>
                <small>{t("All time|全部时间")}</small>
              </div>
              <div className="outcomes">
                <div
                  className="donut"
                  style={{
                    background: rows.length
                      ? "conic-gradient(" + stops.join(",") + ")"
                      : undefined,
                  }}
                >
                  <b>{rows.length}</b>
                </div>
                <div className="stack grow">
                  {names.map((name, i) => (
                    <div className="line" key={name}>
                      <span>
                        <i style={{ background: colors[i] }} /> {t(name)}
                      </span>
                      <b>{counts[i]}</b>
                    </div>
                  ))}
                </div>
              </div>
            </article>
          )}
        </div>
      )}
      {!tab && visible(3) && (
        <>
          <div className="line">
            <h2>{t(widgets[3])}</h2>
            <Link href={path("campaigns")}>{t("View all|查看全部")} ↗</Link>
          </div>
          {p.history.length ? (
            <Table
              headers={[
                "Campaign|活动",
                "Status|状态",
                "Recipients|人数",
                "Delivered|送达",
              ]}
              rows={p.history
                .slice(0, 5)
                .map(({ job, task }) => [
                  <Link href={"/tasks/" + task.id}>{task.name}</Link>,
                  <Badge value={job?.status || task.status} />,
                  task.totalRecipients,
                  task.deliveredCount,
                ])}
            />
          ) : (
            <article className="line">
              <div>
                <h2>{t("Create your first campaign|创建首个活动")}</h2>
                <small>
                  {t(
                    "Sandbox simulations use no carrier credits.|沙盒模拟不会消耗运营商额度。",
                  )}
                </small>
              </div>
              <Link className="btn" href={path("compose")}>
                {t("Compose|写短信")} <ArrowUpRight size={16} />
              </Link>
            </article>
          )}
        </>
      )}

      {tab === 3 && <Campaigns {...p} />}
    </>
  );
}
function liveOptions(p: Props): [string, string][] {
  return p.gateways.filter((g) => g.id !== "test").map((g) => [g.id, g.name]);
}
function Connections(p: Props) {
  const { t, state } = p;
  const { user } = useAuth();
  const senderAllowed = !!user && can(user, "useSenderId");
  function gateway(g?: Gateway) {
    p.edit(
      <Editor
        title="Gateway|网关"
        submit={(v) =>
          p.act("Gateway", {
            data: {
              ...v,
              id: g?.id ?? crypto.randomUUID(),
              enabled: g?.enabled ?? true,
              smppTls: v.protocol === "SMPP" ? v.smppTls === "true" : undefined,
            },
            credentials:
              v.key || v.password || v.app || v.receipt
                ? {
                    key: v.key,
                    password: v.password,
                    app: v.app,
                    receipt: v.receipt,
                  }
                : undefined,
          })
        }
      >
        <div className="pair">
          <Field label="Name|名称" id="name" value={g?.name} />
          <Field
            label="Protocol|协议"
            id="protocol"
            options={["Laaffic", "SMPP", "HTTPS"]}
            value={g?.protocol}
          />
          <Field
            label="Host or HTTPS URL|主机或 HTTPS 地址"
            id="host"
            optional
            value={g?.host}
          />
          <Field
            label="SMPP port|SMPP 端口"
            id="port"
            type="number"
            value={g?.port ?? 3550}
          />
          <Field
            label="SMPP transport|SMPP 传输"
            id="smppTls"
            options={[
              ["true", t("TLS with certificate verification|TLS（验证证书）")],
              [
                "false",
                t(
                  "Plaintext (trusted private networks only)|明文（仅限可信私有网络）",
                ),
              ],
            ]}
            value={String(g?.protocol === "SMPP" ? (g.smppTls ?? false) : true)}
          />
          <Field
            label="Countries · PH,US / ALL|国家 · PH,US / ALL"
            id="countries"
            value={g?.countries ?? "PH"}
          />
          <Field
            label="Default sender|默认发送方"
            optional
            id="sender"
            value={g?.sender}
          />
          <Field
            label="Supplier cost (PHP / segment)|供应商每段成本"
            id="rate"
            type="number"
            value={g?.rate}
          />
          <Field
            label="Priority (1 first)|优先级（1 最高）"
            id="priority"
            type="number"
            value={g?.priority ?? 1}
          />
        </div>
        <small>
          {t(
            "Laaffic uses a fixed host. For other routes, allow the host on the server. For SMPP, enter the provider’s actual TLS port and use a hostname that matches its certificate. Leave all credentials blank to keep existing secrets.|Laaffic 使用固定主机。其他路由须在服务器授权主机。SMPP 使用供应商的 TLS 端口和与证书相符的主机名。凭据全部留空可保留原值。",
          )}
        </small>
        <div className="pair">
          <Field
            label="System ID / API key|系统 ID / API 密钥"
            id="key"
            type="password"
            optional={!!g}
          />
          <Field
            label="Password / secret|密码 / 密钥"
            id="password"
            type="password"
            optional={!!g}
          />
          <Field label="App ID (Laaffic)|应用 ID" id="app" optional />
          <Field
            label="Receipt token|回执令牌"
            type="password"
            id="receipt"
            optional
          />
        </div>
        {g && <small>/api/receipts/{g.id}</small>}
      </Editor>,
    );
  }
  function sender(row?: State["senders"][number]) {
    p.edit(
      <Editor
        title="Sender ID|发送方"
        submit={(v) => {
          if (state.senders.some((r) => r !== row && r.name === v.name.trim()))
            return p.notice("Sender already exists");
          p.save({
            senders: [
              ...state.senders.filter((r) => r !== row),
              {
                ...v,
                status: p.admin ? v.status : "Pending",
                gateway: p.admin ? v.gateway : "",
                expiry: p.admin ? v.expiry : "",
              } as State["senders"][number],
            ],
          });
        }}
      >
        <Field
          label="Brand (3–11) or number|品牌 (3–11) 或号码"
          id="name"
          value={row?.name}
        />
        {p.admin && (
          <>
            <Field
              label="Carrier approval|运营商审批"
              id="status"
              options={["Pending", "Approved", "Rejected"]}
              value={row?.status}
            />
            <Field
              label="Gateway|网关"
              id="gateway"
              optional
              options={[["", t("Any|任意")], ...liveOptions(p)]}
              value={row?.gateway}
            />
          </>
        )}
        <div className="pair">
          <Field
            label="Countries|国家"
            id="countries"
            value={row?.countries ?? "PH"}
          />
          {p.admin && (
            <Field
              label="Expiry|到期"
              type="date"
              optional
              id="expiry"
              value={row?.expiry}
            />
          )}
        </div>
        <Field
          label="Registration reference|登记编号"
          optional
          id="reference"
          value={row?.reference}
        />
        <Field label="Notes|备注" id="notes" optional value={row?.notes} />
      </Editor>,
    );
  }
  if (p.admin && !p.client && p.page === "senders") return <SenderReviews />;
  return p.page === "senders" ? (
    <>
      <div className="line">
        <small>
          {t(
            p.admin
              ? "Record approvals obtained from your carrier.|记录运营商已确认的审批状态。"
              : "Request a Sender ID for operator review.|申请发送方，等待管理员审核。",
          )}
        </small>
        {senderAllowed && (
          <button onClick={() => sender()}>
            + {t(p.admin ? "Sender ID|发送方" : "Request Sender ID|申请发送方")}
          </button>
        )}
      </div>
      <Table
        headers={[
          "Sender|发送方",
          "Status|状态",
          "Gateway|网关",
          "Countries|国家",
          "Expiry|到期",
          "",
        ]}
        rows={state.senders.map((s) => [
          s.name,
          <Badge
            value={
              s.expiry &&
              s.expiry <
                new Date().toLocaleDateString("sv-SE", {
                  timeZone: state.timezone,
                })
                ? "Expired"
                : s.status
            }
          />,
          gatewayName(p, s.gateway) || "All",
          s.countries,
          s.expiry || "—",
          (p.admin || (senderAllowed && s.status === "Pending")) && (
            <div className="row">
              <button onClick={() => sender(s)}>{t("Edit|编辑")}</button>
              <Remove
                run={() =>
                  p.save({ senders: state.senders.filter((v) => v !== s) })
                }
              />
            </div>
          ),
        ])}
      />
    </>
  ) : (
    <>
      <p className="text-xs text-muted-foreground">
        Provider settings are private. Adding a dedicated route replaces the
        legacy account-level Laaffic fallback for future submissions. Verify the
        route before enabling live traffic.
      </p>
      <div className="line">
        <Link href="/admin/studio/help">
          {t("Routing & receipt setup|路由与回执设置")} ↗
        </Link>
        <button onClick={() => gateway()}>
          + {t("Provider route|供应商路由")}
        </button>
      </div>
      <Table
        headers={[
          "Gateway|网关",
          "Protocol|协议",
          "Coverage|覆盖",
          "Priority|优先级",
          "PHP / SMS",
          "Status|状态",
          "",
        ]}
        rows={p.gateways.map((g) => [
          g.name,
          g.id === "test"
            ? "Local"
            : g.protocol === "SMPP"
              ? g.smppTls
                ? t("SMPP over TLS|SMPP（TLS）")
                : t("SMPP plaintext|SMPP（明文）")
              : g.protocol,
          g.countries,
          g.id === "test" ? "—" : g.priority,
          g.rate,
          <Badge
            value={
              g.id === "test" ? "Simulation" : g.enabled ? "Enabled" : "Paused"
            }
          />,
          !["account", "test"].includes(g.id) && (
            <div className="row">
              <button onClick={() => gateway(g)}>{t("Edit|编辑")}</button>
              <button
                onClick={() =>
                  p.act("Gateway", { data: { ...g, enabled: !g.enabled } })
                }
              >
                {t(g.enabled ? "Pause|暂停" : "Enable|启用")}
              </button>
            </div>
          ),
        ])}
      />
    </>
  );
}
function ClientWorkspacePicker({ page }: { page: string }) {
  const { token } = useAuth(),
    t = useText();
  const [selected, select] = useState("");
  const query = useQuery<
    { id: number; username: string; companyName?: string }[]
  >({
    queryKey: ["operator-client-picker"],
    queryFn: () => api("admin/clients", token),
  });
  return (
    <article className="stack">
      <h2>{t("Client workspace|客户工作区")}</h2>
      <label>
        {t("Select a client|选择客户")}
        <select value={selected} onChange={(e) => select(e.target.value)}>
          <option value="">{t("Choose account|选择账户")}</option>
          {(Array.isArray(query.data) ? query.data : []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.companyName ? c.companyName + " · " : ""}
              {c.username}
            </option>
          ))}
        </select>
      </label>
      {query.error && <p role="alert">{query.error.message}</p>}
      {selected && (
        <Link
          className="btn solid"
          href={`/admin/clients/${selected}/studio/${page}`}
        >
          {t("Open client workspace|打开客户工作区")}
        </Link>
      )}
    </article>
  );
}

function SenderReviews() {
  const { token } = useAuth();
  const query = useQuery<
    { id: number; username: string; name: string; countries: string }[]
  >({
    queryKey: ["sender-review"],
    queryFn: () => api("sender-review", token),
  });
  return (
    <>
      {query.error && <p role="alert">{query.error.message}</p>}
      <Table
        headers={["Client|客户", "Sender|发送方", "Countries|国家", ""]}
        rows={(query.data ?? []).map((row) => [
          row.username,
          row.name,
          row.countries,
          <Link href={`/admin/clients/${row.id}/studio/senders`}>
            Review →
          </Link>,
        ])}
      />
    </>
  );
}

function GatewayTotals(p: Props) {
  return (
    <Table
      headers={[
        "Gateway|网关",
        "Attempts|尝试",
        "Delivered|送达",
        "Failed|失败",
        "Segments|段数",
        "Estimate|预估",
      ]}
      rows={unique([
        ...p.gateways.map((g) => g.id),
        ...p.records.map((r) => r.gateway),
      ]).map((id) => {
        const rows = p.records.filter((r) => r.gateway === id);
        return [
          gatewayName(p, id) || "—",
          rows.length,
          rows.filter((r) => r.sendResult === "delivered").length,
          rows.filter((r) => r.sendResult === "failed").length,
          segments(rows),
          money(sum(rows)),
        ];
      })}
    />
  );
}
function Usage(p: Props) {
  const { t, state } = p;
  const rows = p.records.filter((r) => r.gateway !== "test");
  const options = liveOptions(p);
  function add(invoice: boolean) {
    p.edit(
      <Editor
        title={
          invoice ? "Monthly invoice|月度账单" : "Destination rate|目的地费率"
        }
        submit={(v) => {
          if (invoice)
            p.save({
              invoices: [
                ...state.invoices.filter(
                  (i) => i.gateway !== v.gateway || i.month !== v.month,
                ),
                {
                  gateway: v.gateway,
                  month: v.month,
                  reference: v.reference,
                  segments: Number(v.segments),
                  amount: Number(v.amount),
                },
              ],
            });
          else
            p.save({
              rates: [
                ...state.rates.filter(
                  (i) => i.gateway !== v.gateway || i.country !== v.country,
                ),
                {
                  gateway: v.gateway,
                  country: v.country,
                  rate: Number(v.amount),
                },
              ],
            });
        }}
      >
        <Field label="Gateway|网关" id="gateway" options={options} />
        {invoice ? (
          <>
            <Field label="Month|月份" id="month" type="month" />
            <Field label="Reference|编号" id="reference" />
            <Field label="Segments|段数" id="segments" type="number" />
          </>
        ) : (
          <Field label="Country|国家" id="country" value="PH" />
        )}
        <Field
          label={invoice ? "Total PHP|总金额" : "PHP / segment|每段价格"}
          type="number"
          id="amount"
        />
        <small>
          {t(
            "Replaces the existing entry for this gateway and month or country.|覆盖此网关对应月份或国家的记录。",
          )}
        </small>
      </Editor>,
    );
  }
  return (
    <>
      <Metrics
        entries={[
          [t("Live attempts|发送尝试"), rows.length],
          [t("Segments logged|记录段数"), segments(rows)],
          [t("Estimate|预估"), money(sum(rows))],
          [
            t("Invoiced|账单"),
            state.invoices.length
              ? money(state.invoices.reduce((a, i) => a + i.amount, 0))
              : "—",
          ],
        ]}
      />
      <GatewayTotals {...p} />
      {!options.length && (
        <Link href={path("gateways")}>
          {t("Add a gateway to configure billing →|添加网关以配置账单 →")}
        </Link>
      )}
      <div className="line">
        <h2>{t("Destination rates|目的地费率")}</h2>
        <button disabled={!options.length} onClick={() => add(false)}>
          + {t("Rate|费率")}
        </button>
      </div>
      <Table
        headers={["Gateway|网关", "Country|国家", "PHP / SMS", ""]}
        rows={state.rates.map((r) => [
          gatewayName(p, r.gateway),
          r.country,
          r.rate,
          <Remove
            run={() => p.save({ rates: state.rates.filter((x) => x !== r) })}
          />,
        ])}
      />
      <div className="line">
        <h2>{t("Monthly reconciliation|月度对账")}</h2>
        <button disabled={!options.length} onClick={() => add(true)}>
          + {t("Invoice|账单")}
        </button>
      </div>
      <Table
        headers={[
          "Gateway|网关",
          "Month|月份",
          "Reference|编号",
          "Segments|段数",
          "Actual|实际",
          "Actual − estimate|实际 − 预估",
          "",
        ]}
        rows={state.invoices.map((i) => [
          gatewayName(p, i.gateway),
          i.month,
          i.reference,
          i.segments,
          money(i.amount),
          money(
            i.amount -
              sum(
                rows.filter(
                  (r) =>
                    r.gateway === i.gateway &&
                    new Date(r.createdAt)
                      .toLocaleDateString("sv-SE", { timeZone: state.timezone })
                      .startsWith(i.month),
                ),
              ),
          ),
          <Remove
            run={() =>
              p.save({ invoices: state.invoices.filter((x) => x !== i) })
            }
          />,
        ])}
      />
    </>
  );
}

function Reports(p: Props) {
  const { t, state } = p;
  const [snapshot, setSnapshot] = useState<{
    name: string;
    rows: RecordRow[];
  }>();
  const [filter, set] = useState({
    query: "",
    status: "",
    gateway: "",
    from: "",
    to: "",
  });
  const update = (patch: Partial<typeof filter>) =>
    set({ ...filter, ...patch });
  const source = snapshot?.rows ?? p.records;
  const rows = source.filter((r) => {
    const day = new Date(r.createdAt).toLocaleDateString("sv-SE", {
      timeZone: state.timezone,
    });
    return (
      (!filter.status || r.sendResult === filter.status) &&
      (!filter.gateway || r.gateway === filter.gateway) &&
      day >= filter.from &&
      (!filter.to || day <= filter.to) &&
      [r.messageId, r.task, r.recipient]
        .join(" ")
        .toLowerCase()
        .includes(filter.query.toLowerCase())
    );
  });
  function exportRows(ext: string) {
    sheet(
      rows.map((row) =>
        Object.fromEntries(
          Object.entries({
            ...row,
            segments: measure(row.content).segments,
            gatewayName: gatewayName(p, row.gateway),
          }).map(([k, v]) => [
            k,
            ext === "csv" && typeof v === "string" && /^\s*[=+@-]/.test(v)
              ? "'" + v
              : v,
          ]),
        ),
      ),
      "sendcitoph-report." + ext,
    );
  }
  return (
    <>
      <div className="line">
        <h2>
          {snapshot?.name ?? t("Message ledger|短信记录")} · {rows.length}
        </h2>
        <div className="row">
          {snapshot ? (
            <button onClick={() => setSnapshot(undefined)}>
              {t("Live ledger|实时记录")}
            </button>
          ) : (
            <button
              onClick={() =>
                p.edit(
                  <Editor
                    title="Snapshot|快照"
                    submit={(v) =>
                      p.act("Snapshot", {
                        name: v.name,
                        ids: rows.map((r) => r.id),
                      })
                    }
                  >
                    <Field label="Name|名称" id="name" />
                  </Editor>,
                )
              }
            >
              {t("Save snapshot|保存快照")}
            </button>
          )}
          {p.exportAllowed && (
            <>
              <button disabled={!rows.length} onClick={() => exportRows("csv")}>
                CSV
              </button>
              <button
                disabled={!rows.length}
                onClick={() => exportRows("xlsx")}
              >
                Excel
              </button>
              <button onClick={() => window.print()}>PDF</button>
            </>
          )}
        </div>
      </div>
      <div className="row filters">
        <input
          placeholder={t("Phone, campaign or ID|号码、活动或编号")}
          value={filter.query}
          onChange={(e) => update({ query: e.target.value })}
        />
        <select
          value={filter.status}
          onChange={(e) => update({ status: e.target.value })}
        >
          <option value="">{t("All statuses|所有状态")}</option>
          {unique(source.map((r) => r.sendResult)).map((v) => (
            <option key={v}>{v}</option>
          ))}
        </select>
        <select
          value={filter.gateway}
          onChange={(e) => update({ gateway: e.target.value })}
        >
          <option value="">{t("All routes|全部路由")}</option>
          {unique(source.map((r) => r.gateway))
            .filter(Boolean)
            .map((v) => (
              <option key={v} value={v}>
                {gatewayName(p, v)}
              </option>
            ))}
        </select>
        <input
          aria-label="From"
          type="date"
          value={filter.from}
          onChange={(e) => update({ from: e.target.value })}
        />
        –
        <input
          aria-label="Until"
          type="date"
          value={filter.to}
          onChange={(e) => update({ to: e.target.value })}
        />
      </div>
      <Table
        headers={[
          "Time|时间",
          "Campaign|活动",
          "Recipient|联系人",
          "Route|路由",
          "Outcome|结果",
          "Provider ID|供应商编号",
          "Estimate|预估",
          "",
        ]}
        rows={rows.map((r) => [
          date(r.createdAt, state.timezone),
          r.task,
          r.recipient,
          gatewayName(p, r.gateway),
          <Badge value={r.sendResult} />,
          r.messageId,
          money(Number(r.estimate)),
          <button
            onClick={() =>
              p.edit(
                <div className="stack">
                  <h2>{r.recipient}</h2>
                  <b>{r.sender}</b>
                  <p>{r.content}</p>
                  <small>
                    {measure(r.content).segments} SMS · {r.sendResult}{" "}
                    {r.deliveredAt && date(r.deliveredAt, state.timezone)}{" "}
                    {r.failReason}
                  </small>
                </div>,
              )
            }
          >
            {t("Details|详情")}
          </button>,
        ])}
      />
      <div className="stack noPrint">
        <h2>{t("Snapshots|快照")}</h2>
        {p.files
          .filter((f) => f.kind === "Snapshot")
          .map((f) => (
            <button
              key={f.id}
              onClick={async () => {
                const rows = await p.act("Download", { id: f.id });
                if (rows) {
                  setSnapshot({ name: f.name, rows });
                  set({ query: "", gateway: "", status: "", from: "", to: "" });
                  window.scrollTo(0, 0);
                }
              }}
            >
              {f.name} · {date(f.created, state.timezone)}
            </button>
          ))}
      </div>
    </>
  );
}
function Backups(p: Props) {
  const { state, t } = p;
  const [time, setTime] = useState(state.backupTime),
    [name, setName] = useState("");
  async function inspect(params: object) {
    const copy = await p.act("Inspect", params);
    if (!copy) return;
    p.edit(
      <div className="stack">
        <h2>{t("Compare & restore|比较与恢复")}</h2>
        <Table
          headers={["Collection|集合", "Current|当前", "Backup|备份"]}
          rows={Object.entries(state).map(([k, v]) => [
            k,
            Array.isArray(v) ? v.length : v,
            Array.isArray(copy[k]) ? copy[k].length : copy[k],
          ])}
        />
        <small>
          {t(
            "Restoring replaces studio settings and gateways, pauses workflows and preserves current opt-outs. A safety copy is created first.|恢复将替换工作台设置与网关，暂停流程并保留退订状态。恢复前自动备份。",
          )}
        </small>
        <button
          onClick={() => {
            if (confirm(t("Replace studio data?|替换工作台数据？")))
              p.act("Restore", params);
          }}
        >
          {t("Restore this copy|恢复此备份")}
        </button>
      </div>,
    );
  }
  return (
    <>
      <article className="stack">
        <h2>{t("Encrypted studio backups|加密工作台备份")}</h2>
        <p>
          {t(
            "Stored in PostgreSQL with SHA-256 verification. Includes contacts, templates, drafts, workflows, studio settings, invoices and custom gateways. Accounts, tasks, message history and balances stay in the live database. Recovery requires the same account and server key.|存于 PostgreSQL 并校验 SHA-256。包含联系人、模板、草稿、流程、工作台设置、账单和自定义网关。账户、任务、短信记录和余额保留在原数据库。恢复需要相同账户和服务器密钥。",
          )}
        </p>
        <div className="row filters">
          <input
            placeholder={t("Backup name|备份名称")}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="solid" onClick={() => p.act("Backup", { name })}>
            {t("Back up now|立即备份")}
          </button>
        </div>
        <div className="row">
          <b>
            {t("Daily|每日")} · {state.timezone}
          </b>
          <input
            style={{ width: 155 }}
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
          <button onClick={() => p.save({ backupTime: time })}>
            {t("Save schedule|保存计划")}
          </button>
          <button
            onClick={async () => {
              if (await p.save({ backupTime: "" })) setTime("");
            }}
          >
            {t("Disable|关闭")}
          </button>
        </div>
        <label>
          {t("Verify a downloaded copy|校验下载文件")}
          <input
            type="file"
            accept=".json"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file)
                try {
                  await inspect({ file: JSON.parse(await file.text()) });
                } catch {
                  p.notice("Invalid backup");
                }
            }}
          />
        </label>
      </article>
      <Table
        headers={["Name|名称", "Created|创建", "SHA-256", ""]}
        rows={p.files
          .filter((f) => f.kind === "Backup")
          .map((f) => [
            f.name,
            date(f.created, state.timezone),
            <code title={f.digest}>{f.digest.slice(0, 16)}…</code>,
            <div className="row">
              <button
                onClick={async () => {
                  const file = await p.act("Download", { id: f.id });
                  if (file)
                    download("sendcitoph-backup-" + f.id + ".json", JSON.stringify(file));
                }}
              >
                {t("Download|下载")}
              </button>
              <button onClick={() => inspect({ id: f.id })}>
                {t("Verify & compare|校验并比较")}
              </button>
            </div>,
          ])}
      />
    </>
  );
}
function Checks(p: Props) {
  const { state, t } = p;
  const checks: [string, boolean, string][] = [
    ["Account & database|账户和数据库", true, "/admin/studio/settings"],
    ["Workspace|工作区", !!p.products.length, `/admin/clients/${p.client}`],
    [
      "Live route configured|已配置实际路由",
      p.gateways.some((g) => g.enabled && g.id !== "test"),
      p.to("gateways"),
    ],
    [
      "Approved sender|已审批发送方",
      state.senders.some(
        (s) =>
          s.status === "Approved" &&
          (!s.expiry ||
            s.expiry >=
              new Date().toLocaleDateString("sv-SE", {
                timeZone: state.timezone,
              })),
      ),
      p.to("senders"),
    ],
    [
      "Queue on time|队列按时运行",
      !p.history.some(
        (h) =>
          h.job &&
          ["Scheduled", "Sending"].includes(h.job.status) &&
          Date.now() - Date.parse(h.job.due) > 300000,
      ),
      p.to("campaigns"),
    ],
    [
      "Studio backup|工作台备份",
      p.files.some((f) => f.kind === "Backup"),
      p.to("backups"),
    ],
  ];
  return (
    <article className="stack">
      <div className="line">
        <h2>{t("Workspace readiness|工作区就绪状态")}</h2>
        <b>
          {checks.filter((c) => c[1]).length} / {checks.length}
        </b>
      </div>
      <div className="cards">
        {checks.map(([name, ok, url]) => (
          <Link key={url} href={url} className="check">
            <i style={{ background: ok ? "#15803d" : "#b45309" }} />
            {t(name)}
            <small>{t(ok ? "Ready|就绪" : "Review|检查")} ↗</small>
          </Link>
        ))}
      </div>
    </article>
  );
}
function Settings(p: Props) {
  const { t, state } = p,
    { user, token, login } = useAuth();
  const [tab, set] = useState(0),
    [recovery, show] = useState("");
  const [securityBusy, setSecurityBusy] = useState(false);
  const security = useQuery({
    queryKey: ["security", user?.id],
    queryFn: () => api("security", token),
    refetchOnWindowFocus: false,
  });
  const settings = security.data;
  const form = useRef<HTMLFormElement>(null);
  async function secure(action: string, credential?: string) {
    if (securityBusy || !form.current?.reportValidity()) return;
    setSecurityBusy(true);
    const values = Object.fromEntries(new FormData(form.current));
    try {
      const data = await api("security", token, {
        ...values,
        minutes: Number(values.minutes),
        action,
        credential,
        secret: settings.secret,
      });
      login(data.token, user!);
      form.current.reset();
      show(data.recovery || "");
      p.notice(
        t(
          "Security updated. Other sessions revoked.|安全设置已更新，其他会话已撤销。",
        ),
      );
      security.refetch();
    } catch (e: any) {
      p.notice(e.message);
    } finally {
      setSecurityBusy(false);
    }
  }
  return (
    <>
      <Tabs
        items={[
          "Workspace|工作区",
          "Account security|账户安全",
          "Login history|登录历史",
          "Activity|活动日志",
        ]}
        value={tab}
        onChange={set}
      />
      {tab === 0 && (
        <article className="compact stack">
          <Editor
            title="Preferences|偏好"
            submit={(v) =>
              p.save({ organization: v.organization, timezone: v.timezone })
            }
          >
            <Field
              label="Organization|组织"
              id="organization"
              value={state.organization || user?.companyName || user?.username}
            />
            <Field
              label="Reporting & workflow timezone|报表及流程时区"
              id="timezone"
              value={state.timezone}
            />
            <small>PH · PHP · {user?.role}</small>
          </Editor>
          {user?.role === "admin" && (
            <Link href="/admin/clients">
              {t("Manage client permissions →|管理客户权限 →")}
            </Link>
          )}
        </article>
      )}
      {tab === 1 &&
        (settings ? (
          <article className="compact stack">
            <form
              ref={form}
              className="stack"
              onSubmit={(e) => e.preventDefault()}
            >
              <h2>{t("Confirm your identity|确认身份")}</h2>
              <Field
                label="Current password|当前密码"
                type="password"
                id="password"
              />
              <Field
                label="Authenticator code|验证器代码"
                id="code"
                optional={!settings.mfa}
              />
              <small>
                {t("Changes sign out other sessions.|更改后其他会话将退出。")}
              </small>
              {!settings.mfa && (
                <details>
                  <summary>
                    {t("Authenticator setup key|验证器设置密钥")}
                  </summary>
                  <code>{settings.secret}</code>
                </details>
              )}
              <button onClick={() => secure("mfa")}>
                {t(
                  settings.mfa
                    ? "Disable MFA|关闭双重验证"
                    : "Verify & enable MFA|验证并开启双重验证",
                )}
              </button>
              <button onClick={() => secure("recovery")}>
                {t(
                  settings.recovery
                    ? "Replace recovery key|替换恢复密钥"
                    : "Generate recovery key|生成恢复密钥",
                )}
              </button>
              {recovery && (
                <div>
                  {t("Save this key now|请立即保存此密钥")}
                  <code className="block">{recovery}</code>
                </div>
              )}
              <Field
                label="Session duration in minutes (5–1440)|会话时长（5–1440 分钟）"
                type="number"
                id="minutes"
                value={settings.minutes}
              />
              <button onClick={() => secure("sessions")}>
                {t("Save & revoke other sessions|保存并撤销其他会话")}
              </button>
              {settings.linked ? (
                <button onClick={() => secure("google")}>
                  {t("Unlink Google|解除绑定 Google")}
                </button>
              ) : settings.google ? (
                <Google
                  client={settings.google}
                  nonce={settings.googleLinkNonce}
                  onToken={(credential) => secure("google", credential)}
                />
              ) : (
                <small>
                  {t(
                    "To enable Google linking, configure GOOGLE_CLIENT_ID on the server.|在服务器配置 GOOGLE_CLIENT_ID 后可绑定 Google。",
                  )}
                </small>
              )}
            </form>
          </article>
        ) : (
          (security.error?.message ?? "…")
        ))}
      {tab === 2 && (
        <Table
          headers={["Time|时间", "IP", "Outcome|结果"]}
          rows={p.logins.map((r) => [
            date(r.createdAt, state.timezone),
            r.ipAddress,
            <Badge value={r.success ? "Success" : "Failed"} />,
          ])}
        />
      )}
      {tab === 3 && (
        <Table
          headers={["Time|时间", "Action|操作"]}
          rows={p.audit.map((r) => [date(r.created, state.timezone), r.action])}
        />
      )}
    </>
  );
}
const guides = [
  [
    "contacts",
    "Numbers and consent|号码与同意",
    "Use 09, +63 or an international number with country code. Pending and blocked contacts are excluded even when typed directly. Custom gateway callbacks can automatically block STOP replies. You can also block a number here. Use reply instructions only on two-way routes.|支持 09、+63 及国际号码。待确认和屏蔽号码不可发送。收到 STOP 请标记为 Blocked。仅双向路由可提示回复。",
  ],
  [
    "compose",
    "Encoding and estimates|编码与费用",
    "GSM-7 uses 160 units, or 153 per multipart segment. Unicode uses 70 or 67. Estimates use personalized text and the first eligible route. Live sends reserve the price of every segment. Confirmed delivery posts the charge.|GSM-7 单段160单位，多段每段153。Unicode 为70或67。按替换后的内容和首选路由预估。实时发送按段冻结金额，确认送达后扣费。",
  ],
  [
    "gateways",
    "Provider setup|供应商设置",
    "Laaffic requires App ID, key and secret. Add trusted SMPP host:port or HTTPS hostname to ORBIT_GATEWAY_HOSTS. HTTPS POST sends recipient, content, senderId and appId with X-API-Key and Bearer secret. Return JSON with messageId. To forward opt-outs to the receipt URL, post recipient and body with the receipt token. SMPP uses a transceiver bind and supports single-segment messages. Use certificate-validated TLS for public provider endpoints.|Laaffic 需要应用 ID、密钥和密码。将 SMPP 主机:端口或 HTTPS 域名加入 ORBIT_GATEWAY_HOSTS。HTTPS POST 发送 recipient、content、senderId、appId，使用 X-API-Key 和 Bearer 密钥。返回 messageId。SMPP 使用收发绑定，仅支持单段短信。公开端点使用验证证书的 TLS。",
  ],
  [
    "reports",
    "Receipts and failover|回执与故障转移",
    "Custom routes accept POST /api/receipts/{gateway ID} with Bearer receipt token and JSON messageId and status (delivered or failed). Account Laaffic polls reports. Automatic routing tries alternatives on explicit SMPP rejection or HTTPS 401, 403 or 429. Verify unknown outcomes before retrying.|自定义网关支持 POST /api/receipts/{网关 ID}，使用 Bearer 回执令牌和 JSON messageId、status（delivered 或 failed）。账户 Laaffic 自动查询。SMPP 明确拒绝或 HTTPS 401、403、429 时尝试备用路由。重试前核对未知结果。",
  ],
  [
    "campaigns",
    "Scheduled sends|定时发送",
    "Keep the API running. Recipients are fixed when queued. Consent, profile fields and routes are checked again at dispatch. Resuming an overdue campaign makes it eligible immediately.|请保持 API 运行。排队时确定收件人，发送前再核对同意状态、资料与路由。恢复逾期活动后可立即发送。",
  ],
  [
    "backups",
    "Recover studio data|恢复工作台数据",
    "Keep the server vault key and an encrypted download separately. Verify and compare before restoring. Use a database backup for full account and transaction recovery.|分别保存服务器密钥和加密备份。恢复前先校验比较。完整账户和交易恢复需数据库备份。",
  ],
];
function Help(p: Props) {
  const { state, t } = p;
  const [search, set] = useState("");
  return (
    <>
      <input
        placeholder={t("Search guides|搜索指南")}
        onChange={(e) => set(e.target.value)}
      />
      <div className="pair">
        {guides
          .filter((g) =>
            g.join(" ").toLowerCase().includes(search.toLowerCase()),
          )
          .map(([id, title, body]) => (
            <article className="stack" key={id}>
              <h2>
                <Link href={path(id)}>{t(title)} ↗</Link>
              </h2>
              <p>{t(body)}</p>
            </article>
          ))}
      </div>
      <div className="line">
        <h2>{t("Support tickets|支持工单")}</h2>
        <button
          onClick={() =>
            p.edit(
              <Editor
                title="New ticket|新工单"
                submit={(v) =>
                  p.save({
                    tickets: [
                      {
                        name: v.name,
                        body: v.body,
                        date: new Date().toISOString(),
                        closed: false,
                      },
                      ...state.tickets,
                    ],
                  })
                }
              >
                <Field label="Subject|主题" id="name" />
                <label>
                  {t("Details|详情")}
                  <textarea name="body" required />
                </label>
              </Editor>,
            )
          }
        >
          + {t("Ticket|工单")}
        </button>
      </div>
      <Table
        headers={["Subject|主题", "Details|详情", "Status|状态", ""]}
        rows={state.tickets.map((r) => [
          r.name,
          r.body,
          r.closed ? "Closed" : "Open",
          <button
            onClick={() =>
              p.save({
                tickets: state.tickets.map((x) =>
                  x === r ? { ...x, closed: !x.closed } : x,
                ),
              })
            }
          >
            {t(r.closed ? "Reopen|重开" : "Close|关闭")}
          </button>,
        ])}
      />
      {!p.client && <TeamTickets />}
    </>
  );
}
function TeamTickets() {
  const { user, token } = useAuth();
  const query = useQuery<
    { id: number; username: string; tickets: State["tickets"] }[]
  >({
    queryKey: ["teamTickets"],
    enabled: user?.role === "admin",
    queryFn: () => api("team-tickets", token),
  });
  if (user?.role !== "admin") return null;
  return (
    <>
      <h2>Open client tickets</h2>
      <Table
        headers={["Client", "Subject", "Details", ""]}
        rows={(query.data ?? []).flatMap((r) =>
          r.tickets
            .filter((x) => !x.closed)
            .map((x) => [
              r.username,
              x.name,
              x.body,
              <Link href={`/admin/clients/${r.id}/studio/help`}>Open →</Link>,
            ]),
        )}
      />
    </>
  );
}
