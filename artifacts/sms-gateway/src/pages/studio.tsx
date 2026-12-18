import { useState, useRef, useEffect, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Redirect, useParams, useLocation } from "wouter";
import {
  ArrowUpRight,
  Pencil,
  Trash2,
  RefreshCw,
  Plus,
  X,
  Inbox,
  SlidersHorizontal,
  Download,
  ShieldCheck,
  Upload,
  Send,
  CalendarClock,
  CheckCircle2,
  Users,
  Layers,
  Wallet,
} from "lucide-react";
import { statusText, reasonText } from "@workspace/api-zod/record-text";
import { useLang } from "@/hooks/useLang";
import { useAuth } from "@/hooks/useAuth";
import { ReportTime } from "@/components/ReportTime";
import CampaignList, { type CampaignRow } from "@/components/CampaignList";
import { DeliveryNote } from "@/components/DeliveryNote";
import { detectOperator } from "@/lib/ph-operators";
import {
  gatewayAddress,
  gatewayHostInput,
  type GatewayKind,
} from "@/lib/gateway-address";
import { can } from "@workspace/api-zod/permissions";
import { sections, path, visibleToClient } from "@/components/StudioNav";
import { api, useText } from "./login";
import PasswordForm from "@/components/PasswordForm";
import GatewayCredential from "@/components/GatewayCredential";
import {
  readComposeNumbers,
  recipientRows,
  sampleNumberCsv,
} from "@/lib/recipients";
import {
  displaySendTime,
  futureSendTime,
  manilaFields,
  type SendTime,
} from "@/lib/schedule";
import { amountText, formatPhp as money } from "@/lib/amount";
import {
  SMS_CHARACTER_LIMIT,
  approvedForGateway,
  characterCount,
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
  clientCharge?: string;
  billedSegments?: number;
  cost?: string;
  sendResult: string;
  createdAt: string;
  deliveredAt: string | null;
  messageId: string;
  failReason: string | null;
};
type History = {
  task: {
    id: number;
    productId: number;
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
    unallocated?: string;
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
  plainSmppForAll: boolean;
  smsRate: number;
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
const gatewayName = (p: Props, id: string) => {
  const g = p.gateways.find((g) => g.id === id);
  const deleted = p.state.deletedGatewayLabels?.[id];
  if (!g && deleted) return deleted + p.t(" (deleted)|（已删除）");
  if (!g || !p.admin || g.id === "test") return g?.name ?? id;
  return g.clientLabel || `Gateway ${g.priority} · ${g.name}`;
};
const liveRecord = (r: RecordRow) =>
  r.gateway !== "test" && r.sendResult !== "simulated";
const successful = (r: RecordRow) =>
  r.sendResult === "accepted" || r.sendResult === "delivered";
const charge = (r: RecordRow) =>
  Number(
    r.clientCharge ?? (r.sendResult === "failed" ? 0 : (r.cost ?? r.estimate)),
  );
const sum = (rows: RecordRow[]) => rows.reduce((a, r) => a + charge(r), 0);
const supplierEstimate = (rows: RecordRow[]) =>
  rows.reduce((a, r) => a + Number(r.estimate), 0);
const segments = (rows: RecordRow[]) =>
  rows.reduce((a, r) => a + Number(r.billedSegments ?? 0), 0);
function download(name: string, data: string) {
  const url = URL.createObjectURL(
    new Blob([data], {
      type: name.endsWith(".csv")
        ? "text/csv;charset=utf-8"
        : "application/json",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
}
function RecipientTemplate() {
  const t = useText();
  return (
    <button
      type="button"
      onClick={() => download("mobile-numbers.csv", sampleNumberCsv())}
    >
      <Download size={15} />
      {t("Download CSV template|下载 CSV 模板")}
    </button>
  );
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
const reportColumns = {
  gateways: [
    { className: "wide" },
    { width: 158 },
    { width: 180 },
    { width: 122 },
    { width: 268, className: "wide" },
  ],
  ledger: [
    { width: 116 },
    {},
    { width: 130, className: "recipient" },
    {},
    { width: "var(--outcome-width, 23%)", className: "wide" },
    { width: 174, className: "identifier wide" },
    { width: 88, className: "number" },
    { width: 90 },
  ],
};
function Table({
  headers,
  rows,
  report,
}: {
  headers: string[];
  rows: ReactNode[][];
  report?: keyof typeof reportColumns;
}) {
  const t = useText();
  const labels = headers.map((h) => t(h));
  const columns = report && reportColumns[report];
  return (
    <div className="tableWrap" data-report={report}>
      <table>
        <thead>
          <tr>
            {labels.map((label, i) => (
              <th
                key={i}
                scope="col"
                className={
                  columns?.[i].className === "number" ? "number" : undefined
                }
                style={{ width: columns?.[i].width }}
              >
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td
                  key={j}
                  data-label={report && labels[j]}
                  className={columns?.[j].className}
                >
                  {cell}
                </td>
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
  const { lang } = useLang();
  const zh: Record<string, string> = {
    Approved: "已审核",
    Rejected: "已驳回",
    Expired: "已过期",
    Pending: "待审核",
    Enabled: "已启用",
    Disabled: "已停用",
    Scheduled: "待发送",
    Paused: "已暂停",
    Sending: "发送中",
    Completed: "已完成",
    Cancelled: "已取消",
    Failed: "失败",
    Draft: "草稿",
    Active: "已启用",
    Inactive: "已停用",
  };
  return (
    <span className="status" data-status={value.toLowerCase()}>
      {(lang === "zh" ? zh[value] : undefined) ??
        statusText(value, lang === "zh")}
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
  const [limitWarning, setLimitWarning] = useState(false);
  useEffect(() => {
    ref.current?.setCustomValidity(
      characterCount(value) > SMS_CHARACTER_LIMIT
        ? t(
            "Shorten your message to 160 characters.|请将短信缩短至 160 个字符以内。",
          )
        : "",
    );
  }, [value, t]);
  const length = characterCount(value);
  const change = (next: string) => {
    const nextLength = characterCount(next);
    if (nextLength > SMS_CHARACTER_LIMIT && nextLength >= length) {
      setLimitWarning(true);
      return;
    }
    setLimitWarning(false);
    (onChange ?? setLocal)(next);
  };
  const info = measure(value);
  return (
    <div className="stack">
      <label>
        <span className="flex items-center justify-between gap-2">
          {t("SMS content|短信内容")}
          <span className="font-mono tabular-nums">
            {length} / {SMS_CHARACTER_LIMIT}
          </span>
        </span>
        <textarea
          aria-label={t("SMS content|短信内容")}
          aria-describedby="message-limit"
          name="body"
          ref={ref}
          rows={5}
          required
          value={value}
          placeholder={t("Write your message…|输入短信内容…")}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <div className="grid gap-1">
        <small id="message-limit">
          {t(
            "Maximum 160 characters, including personalized fields.|最多 160 个字符，含替换后的个性化字段。",
          )}
        </small>
        {(limitWarning || length > SMS_CHARACTER_LIMIT) && (
          <p role="alert">
            {t(
              "Text exceeds 160 characters. Shorten it before continuing.|内容超过 160 个字符，请缩短。",
            )}
          </p>
        )}
        <small>
          {info.encoding} · {info.units} {t("units|单位")} · {info.segments}{" "}
          {t(
            info.segments === 1
              ? "segment before personalization|段（替换前）"
              : "segments before personalization|段（替换前）",
          )}
        </small>
      </div>
      <div className="flex items-start gap-2 rounded-lg bg-violet-50 px-3 py-2.5 text-[13px] text-violet-950">
        <ShieldCheck size={17} className="mt-0.5 shrink-0" />
        {t(
          "Submit your SMS content for approval before sending. Unapproved messages may be blocked.|发送前请提交短信内容进行审批。未经批准的短信可能被拦截。",
        )}
      </div>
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
  if (!adminView && !section) return <Redirect to="/" />;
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
      ]
    : ["senders", "usage", "backups", "settings", "gateways"];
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
        notice(
          t(
            action === "DeleteGateway"
              ? "Gateway deleted|网关已删除"
              : "Changes saved|已保存",
          ),
        );
        await cache.invalidateQueries();
      }
      return result;
    } catch (e: any) {
      notice(
        ["Gateway", "RenameGateway", "AssignSID", "DeleteGateway"].includes(
          action,
        )
          ? t(gatewayErrors[e.message] ?? e.message)
          : e.message,
      );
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
    settings: Settings,
  }[page];
  return (
    <div className="studio">
      <div
        className={
          page === "campaigns" ? "row heading campaignHeading" : "row heading"
        }
      >
        <div>
          {(adminView || page !== "campaigns") && (
            <small>
              {data.state.organization || data.clientName} &nbsp;/&nbsp;{" "}
              {t(
                adminView
                  ? "Operator console|运营控制台"
                  : "Client portal|客户门户",
              )}
            </small>
          )}
          <h1>{section ? t(section[1]) : t("Overview|概览")}</h1>
        </div>
        <div className="row">
          <button
            title={t("Refresh|刷新")}
            aria-label={t("Refresh|刷新")}
            onClick={() => query.refetch()}
          >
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

function useSchedule(active: boolean, initial?: SendTime) {
  const [value, setValue] = useState<SendTime>(
    () =>
      initial ?? {
        date: manilaFields(new Date(Date.now() + 60000)).date,
        time: "",
      },
  );
  // Recheck the selection at the next minute boundary even in an idle tab.
  const [, setMinute] = useState(0);
  useEffect(() => {
    if (!active) return;
    let timer: number;
    function tick() {
      setMinute(Date.now());
      timer = window.setTimeout(tick, 60000 - (Date.now() % 60000));
    }
    tick();
    return () => window.clearTimeout(timer);
  }, [active]);
  const due = active ? futureSendTime(value) : null;
  return { value, setValue, due };
}

function ScheduleFields({
  value,
  setValue,
  due,
}: ReturnType<typeof useSchedule>) {
  const t = useText();
  const minimum = manilaFields(new Date(Date.now() + 60000));
  const invalid = Boolean(value.date && value.time && !due);
  return (
    <>
      <div className="pair">
        <label>
          {t("Send date|发送日期")}
          <input
            type="date"
            required
            min={minimum.date}
            max="9999-12-31"
            value={value.date}
            onChange={(e) => setValue({ ...value, date: e.target.value })}
          />
        </label>
        <label>
          {t("Send time|发送时间")}
          <input
            type="time"
            required
            min={value.date === minimum.date ? minimum.time : undefined}
            value={value.time}
            onChange={(e) => setValue({ ...value, time: e.target.value })}
          />
        </label>
      </div>
      {invalid && (
        <small role="alert" className="!mt-0">
          {t(
            "Choose a future date and time in the Philippines.|请选择未来的菲律宾日期和时间。",
          )}
        </small>
      )}
    </>
  );
}

function Reschedule({
  due,
  save,
}: {
  due: string;
  save: (due: string) => void;
}) {
  const t = useText();
  const schedule = useSchedule(true, manilaFields(new Date(due)));
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        const next = futureSendTime(schedule.value);
        if (next) save(next.toISOString());
      }}
    >
      <h2>{t("Reschedule message|更改发送时间")}</h2>
      <small>{t("Philippine time (UTC+8)|菲律宾时间 (UTC+8)")}</small>
      <ScheduleFields {...schedule} />
      <button className="solid" disabled={!schedule.due}>
        {t("Save schedule|保存计划")}
      </button>
    </form>
  );
}

function Compose(p: Props) {
  const { state, t } = p;
  const { user: account } = useAuth();
  const bulkAllowed = !!account && can(account, "sendBulkSms");
  // Reading a local file fills the same field as pasting numbers. Audience
  // imports and sending to multiple recipients have separate permissions.
  const numberFile = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [fileStatus, setFileStatus] = useState("");
  const [fileError, setFileError] = useState("");
  async function importNumbers(file: File) {
    setFileError("");
    setFileStatus("");
    setReading(true);
    try {
      const numbers = await readComposeNumbers(file);
      set((prev) => ({
        ...prev,
        numbers: [prev.numbers.trim(), numbers.join(", ")]
          .filter(Boolean)
          .join(", "),
      }));
      setFileStatus(
        file.name +
          " · " +
          t("Unique numbers in file|文件中的不重复号码") +
          " " +
          numbers.length,
      );
    } catch (error) {
      setFileError(
        error instanceof Error
          ? error.message
          : t("Could not read this file.|无法读取此文件。"),
      );
    } finally {
      setReading(false);
    }
  }
  const [, go] = useLocation();
  const params = new URLSearchParams(window.location.search);
  const draft = state.drafts.find((d) => d.id === params.get("draft"));
  const [c, set] = useState<Campaign>(
    () =>
      draft ?? {
        ...blank(
          params.has("workspace")
            ? (p.products.find((x) => x.id === Number(params.get("workspace")))
                ?.id ?? 0)
            : p.products[0]?.id,
        ),
        body:
          state.templates.find((r) => r.name === params.get("template"))
            ?.body ?? "",
      },
  );
  const update = (patch: Partial<Campaign>) =>
    set((prev) => ({ ...prev, ...patch }));
  const [bulk, setBulk] = useState(bulkAllowed && c.lists.length ? 1 : 0);
  const [later, setLater] = useState(!!draft?.schedule);
  const schedule = useSchedule(later, draft?.schedule);
  const current = managedCampaign(
    {
      ...c,
      name: c.name.trim() || t("Untitled broadcast|未命名群发任务"),
      lists: bulk && bulkAllowed ? c.lists : [],
    },
    p.gateways,
    p.sandboxOnly,
  );
  const sendAt = schedule.due ?? new Date();
  const result = plan(
    current,
    { ...state, senders: p.assignedSenders },
    p.gateways,
    sendAt,
    { directNumbers: true },
  );
  const { messages } = result;
  const first = messages[0];
  const today = sendAt.toLocaleDateString("sv-SE", {
    timeZone: state.timezone,
  });
  const approved = p.assignedSenders.filter(
    (s) => s.status === "Approved" && (!s.expiry || s.expiry >= today),
  );
  const choices = p.gateways.filter(
    (g) => g.id !== "test" && (p.sandboxOnly || g.enabled),
  );
  const choiceId =
    current.previewGateway ??
    (current.gateway === "test" ? "priority" : current.gateway);
  const chosen = choices.find((g) => g.id === choiceId);
  const unavailable = choiceId !== "priority" && !chosen;
  const sidInvalid =
    chosen?.sender &&
    !approved.some(
      (s) => s.name === chosen.sender && approvedForGateway(s, chosen, today),
    );
  const fallback = t("Generic SID|通用 SID");
  const assigned = unique(
    current.gateway === "test"
      ? approved.map((s) => s.name)
      : choices.map((g) => g.sender || fallback),
  );
  const actualSenders = unique(
    messages.flatMap((m) =>
      m.routes.length ? [m.routes[0].sender || fallback] : [],
    ),
  );
  const senderLabel = unavailable
    ? "—"
    : chosen
      ? chosen.sender || fallback
      : (actualSenders.length ? actualSenders : assigned).join(", ") ||
        fallback;
  const previewSender =
    chosen ||
    unavailable ||
    (!first && current.gateway !== "test" && assigned.length === 1)
      ? senderLabel
      : !first && current.gateway === "test" && assigned.length === 1
        ? assigned[0]
        : first?.routes[0]?.sender ||
          t(
            current.gateway === "test"
              ? "Simulation|模拟"
              : "Generic SID · Assigned by aggregator|通用 SID · 由聚合商动态分配",
          );
  const carrierCounts = new Map<string, number>();
  for (const { recipient } of messages) {
    const carrier =
      detectOperator(recipient)?.routeVia ?? t("Other or unknown|其他或未知");
    carrierCounts.set(carrier, (carrierCounts.get(carrier) ?? 0) + 1);
  }
  const cost = messages.reduce(
    (total, message) =>
      total +
      (current.gateway === "test" ? 0 : p.smsRate * message.info.segments),
    0,
  );
  async function queue() {
    const due = later ? futureSendTime(schedule.value) : null;
    if (later && !due) return;
    const question = due
      ? t(
          current.gateway === "test"
            ? "Schedule this simulation?|确认安排模拟发送？"
            : "Schedule this message?|确认定时发送此短信？",
        ) +
        "\n" +
        displaySendTime(due)
      : t(
          current.gateway === "test"
            ? "Simulate this message now?|立即模拟发送？"
            : "Send this message now?|立即发送此短信？",
        );
    if (
      !confirm(
        question +
          (chosen ? "\n" + chosen.name + " · " + senderLabel : "") +
          "\n" +
          t("Recipients|收件人数") +
          " · " +
          messages.length +
          " · " +
          money(cost),
      )
    )
      return;
    if (
      await p.act("Queue", {
        data: current,
        expectedRate: p.smsRate,
        expectedRecipients: messages.length,
        due: due?.toISOString() ?? null,
      })
    )
      go(path("campaigns") + (due ? "?status=scheduled" : ""));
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
              {t("Campaign name|任务名称")}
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
          <div className="pair items-center rounded-lg border border-violet-100 bg-violet-50/60 px-3.5 py-3">
            <label>
              {t("Gateway|网关")}
              <select
                name="gateway"
                value={choiceId}
                disabled={!choices.length && !unavailable}
                onChange={(e) =>
                  update({ gateway: e.target.value, previewGateway: undefined })
                }
              >
                <option value="priority">
                  {t(
                    choices.length
                      ? "Automatic|自动选择"
                      : p.sandboxOnly
                        ? "Simulation only|仅模拟发送"
                        : "No active gateway|暂无可用网关",
                  )}
                </option>
                {unavailable && (
                  <option value={choiceId} disabled>
                    {t("Gateway unavailable|网关不可用")}
                  </option>
                )}
                {choices.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                    {g.sender ? " · " + g.sender : ""}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <small>{t("Sender ID (SID)|发送方 ID（SID）")}</small>
              <div
                className="font-semibold break-words"
                data-testid="assigned-senders"
              >
                {senderLabel}
              </div>
              {unavailable || sidInvalid ? (
                <small role="alert">
                  {t(
                    "Choose another gateway or contact your administrator.|请选择其他网关或联系管理员。",
                  )}
                </small>
              ) : (
                <small className="flex items-center gap-1.5">
                  <ShieldCheck size={14} />
                  {t(
                    senderLabel === fallback
                      ? "Assigned by aggregator|由聚合商动态分配"
                      : "Admin approved|管理员已批准",
                  )}
                </small>
              )}
            </div>
          </div>
          <fieldset className="sendTiming">
            <div className="line">
              <strong>{t("When to send|发送安排")}</strong>
              <small>{t("Philippine time (UTC+8)|菲律宾时间 (UTC+8)")}</small>
            </div>
            <div className="sendOptions">
              <button
                type="button"
                aria-pressed={!later}
                onClick={() => setLater(false)}
              >
                <Send size={16} /> {t("Send now|立即发送")}
              </button>
              <button
                type="button"
                aria-pressed={later}
                onClick={() => setLater(true)}
              >
                <CalendarClock size={16} /> {t("Schedule message|定时发送")}
              </button>
            </div>
            {later && <ScheduleFields {...schedule} />}
          </fieldset>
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
              placeholder="+639171234567, 9281234567"
              aria-label={t("Mobile numbers|手机号")}
              aria-describedby="number-format"
              value={c.numbers}
              disabled={reading}
              onChange={(e) => {
                setFileStatus("");
                setFileError("");
                update({ numbers: e.target.value });
              }}
            />
          </label>
          <div className="grid gap-2">
            <small id="number-format">
              {t(
                "Separate numbers with commas. Use +63 followed by 10 digits or a 10-digit number starting with 9.|多个号码用逗号分隔。使用 +63 加 10 位数字，或以 9 开头的 10 位号码。",
              )}
            </small>
            <div className="row">
              <input
                ref={numberFile}
                type="file"
                style={{ display: "none" }}
                accept=".xlsx,.xls,.csv"
                aria-label={t("Recipient file|收件人文件")}
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (file) void importNumbers(file);
                }}
              />
              <button
                type="button"
                className="solid"
                disabled={reading}
                onClick={() => numberFile.current?.click()}
              >
                <Upload size={15} />
                {reading
                  ? t("Reading file…|正在读取文件…")
                  : t("Upload Excel or CSV|上传 Excel 或 CSV")}
              </button>
              <RecipientTemplate />
            </div>
            <small>
              {t(
                "Use .xlsx, .xls or .csv. Put one mobile number per row in column A of the first sheet. Imported numbers are added to this draft only.|支持 .xlsx、.xls 或 .csv。请在首个工作表的 A 列每行填写一个手机号。导入的号码仅添加到当前草稿。",
              )}
            </small>
            {fileStatus && (
              <small className="break-all" role="status">
                {fileStatus}
              </small>
            )}
            {fileError && <p role="alert">{fileError}</p>}
          </div>
          {result.excluded > 0 && (
            <small role="status">
              {t(
                "Numbers marked Pending or Blocked in Audience are excluded.|通讯录中标为待确认或已屏蔽的号码将被排除。",
              )}
            </small>
          )}
          <select
            aria-label="Template"
            value=""
            onChange={(e) => {
              if (e.target.value)
                update({ body: state.templates[Number(e.target.value)].body });
            }}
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
          <div className="line">
            <h2>{t("Message preview|短信预览")}</h2>
            {current.gateway === "test" && (
              <Badge value={t("Simulation only|仅模拟发送")} />
            )}
          </div>
          <div className="handset">
            <strong>{previewSender}</strong>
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
            {t("Estimated charge|预计费用")} · {money(p.smsRate)}{" "}
            {t("per segment|每段")}
            <b>{result.error ? "—" : money(cost)}</b>
          </div>
          {current.gateway !== "test" && (
            <small>
              {t(
                later
                  ? "Funds are reserved now and charged at dispatch. Failed messages are refunded.|现在预留费用，定时发送时扣费。发送失败自动退款。"
                  : "Your balance is charged when you send. Failed messages are refunded automatically.|发送时立即扣费，发送失败自动退款。",
              )}
            </small>
          )}
          {later && (
            <div
              className="row rounded-lg bg-violet-50 px-3 py-2.5 text-violet-800"
              aria-live="polite"
            >
              <CalendarClock size={16} />
              {schedule.due ? (
                <time dateTime={schedule.due.toISOString()}>
                  {displaySendTime(schedule.due)}
                </time>
              ) : (
                t("Choose a future date and time.|请选择未来的日期和时间。")
              )}
            </div>
          )}
          {result.error && <small>{result.error}</small>}
          {!bulkAllowed && messages.length > 1 && (
            <small role="status">
              {t(
                "This account can send to one recipient at a time. Ask your admin to enable Bulk SMS to send to the full list.|此账户一次只能向一个号码发送。请联系管理员开通群发权限。",
              )}
            </small>
          )}
          <button
            className="solid"
            disabled={
              reading ||
              !!result.error ||
              (!bulkAllowed && messages.length > 1) ||
              !c.product ||
              (later && !schedule.due)
            }
            onClick={queue}
          >
            {later ? <CalendarClock size={16} /> : <Send size={16} />}
            {t(
              later
                ? current.gateway === "test"
                  ? "Schedule simulation|定时模拟发送"
                  : "Schedule SMS|确认定时发送"
                : current.gateway === "test"
                  ? "Simulate campaign|模拟活动"
                  : "Send SMS now|立即发送短信",
            )}
          </button>
          <button
            disabled={reading || characterCount(c.body) > SMS_CHARACTER_LIMIT}
            onClick={async () => {
              if (
                await p.save({
                  drafts: [
                    {
                      ...current,
                      schedule: later ? schedule.value : undefined,
                    },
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
  const notes = new Map<number, string>();
  const totals = new Map<number, { count: number; cost: number }>();
  for (const row of p.records) {
    if (!liveRecord(row)) continue;
    const { taskId, failReason } = row;
    const total = totals.get(taskId) ?? { count: 0, cost: 0 };
    total.count += Number(successful(row));
    total.cost += charge(row);
    totals.set(taskId, total);
    if (!failReason) continue;
    const previous = notes.get(taskId);
    notes.set(
      taskId,
      previous && previous !== failReason
        ? t(
            "Multiple issues. See the report for each recipient.|有多个问题，请查看每位收件人的报告。",
          )
        : failReason,
    );
  }
  const workspaces = new Map(p.products.map(({ id, name }) => [id, name]));
  const rows: CampaignRow[] = [];
  if (!automation && !p.client) {
    for (const draft of state.drafts) {
      rows.push({
        id: draft.id,
        name: draft.name || t("Untitled draft|未命名草稿"),
        workspace: workspaces.get(draft.product),
        href: "/tasks/new?draft=" + draft.id,
        status: "draft",
        actions: (
          <Remove
            run={() =>
              p.save({ drafts: state.drafts.filter((v) => v !== draft) })
            }
          />
        ),
      });
    }
  }
  for (const { task, job } of p.history) {
    if (automation && !job?.data.flow) continue;
    const total = totals.get(task.id);
    const scheduled = job && ["Scheduled", "Paused"].includes(job.status);
    const simulated = job?.data.c.gateway === "test";
    rows.push({
      id: task.id,
      name: task.name || t("Untitled broadcast|未命名群发任务"),
      workspace: workspaces.get(task.productId),
      href: p.client ? p.to("reports") : "/tasks/" + task.id,
      status: (job?.status || task.status).toLowerCase(),
      time: job?.due ?? task.createdAt,
      recipients: task.totalRecipients,
      simulated,
      reason: job?.error || notes.get(task.id),
      ...(p.reportsAllowed &&
        !simulated && {
          success: total?.count ?? 0,
          failed: task.failedCount,
          cost: total?.cost ?? 0,
          held: scheduled ? job.unallocated : undefined,
        }),
      actions: scheduled && (
        <div className="campaignActions">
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
                <Reschedule
                  due={job.due}
                  save={(due) => p.act("Reschedule", { id: job.id, due })}
                />,
              )
            }
          >
            {t("Reschedule|修改发送时间")}
          </button>
          <button
            onClick={() => {
              if (
                confirm(
                  t(
                    "Cancel this campaign and keep it in history?|取消此群发任务并保留历史记录？",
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
    });
  }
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
      ) : null}
      <CampaignList
        rows={rows}
        summary={p.page === "campaigns" && p.reportsAllowed}
        drafts={!p.client && !automation}
      />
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
      const rows = recipientRows(await readSheet(file));
      const contacts = new Map(state.contacts.map((c) => [c.phone, c]));
      let skipped = 0;
      for (const v of rows) {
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
          <h2>{t("Import mobile numbers|导入手机号")}</h2>
          <p>
            {t(
              "Put one mobile number in column A per row, with no header. Replace the sample numbers before uploading. New contacts default to Pending.|第一列每行一个手机号码，无需表头。上传前请替换示例号码。新联系人默认为待确认。",
            )}
          </p>
          <div className="row">
            <RecipientTemplate />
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
  const rows = p.records.filter(liveRecord);
  const labels = ["accepted", "submitted", "failed", "unknown"];
  const names = [
    "Successful sends|提交成功",
    "Pending|待确认",
    "Failed|失败",
    "Unknown|未知",
  ];
  const colors = ["#15803d", "#7c3aed", "#dc2626", "#b45309"];
  const counts = labels.map(
    (s) =>
      rows.filter((r) =>
        s === "accepted" ? successful(r) : r.sendResult === s,
      ).length,
  );
  const rate = (n: number) =>
    rows.length ? ((n / rows.length) * 100).toFixed(2) + "%" : "—";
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
    "Send outcomes|发送结果",
    "Recent campaigns|最近群发任务",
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
                  "Submissions|提交结果",
                  "Campaigns|群发任务",
                ]
              : ["Operations|运营", "Campaigns|群发任务"]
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
                  [
                    t("Campaigns|群发任务"),
                    p.history.length + state.drafts.length,
                  ],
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
                  [t("Send success rate|提交成功率"), rate(counts[0])],
                  [t("Failure rate|失败率"), rate(counts[2])],
                  [t("Net charges|实扣金额"), money(sum(rows))],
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
                "Campaign|群发任务",
                "Status|状态",
                "Recipients|人数",
                "Successful sends|提交成功",
              ]}
              rows={p.history
                .slice(0, 5)
                .map(({ job, task }) => [
                  <Link href={"/tasks/" + task.id}>{task.name}</Link>,
                  <Badge value={job?.status || task.status} />,
                  task.totalRecipients,
                  p.records.filter((r) => r.taskId === task.id && successful(r))
                    .length,
                ])}
            />
          ) : (
            <article className="line">
              <div>
                <h2>{t("Create your first campaign|创建首个活动")}</h2>
                <small>
                  {t(
                    p.sandboxOnly
                      ? "Sandbox simulations use no carrier credits.|沙盒模拟不会消耗运营商额度。"
                      : "Choose an active gateway and review your estimated charge.|选择可用网关并查看预计费用。",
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
  return p.gateways
    .filter((g) => g.id !== "test")
    .map((g) => [g.id, gatewayName(p, g.id)]);
}
function GatewayNameField({ gateway }: { gateway?: Gateway }) {
  const t = useText();
  return (
    <div>
      <label>
        {t("Gateway name|网关名称")}
        <input
          name="clientLabel"
          autoComplete="off"
          maxLength={48}
          defaultValue={gateway?.clientLabel ?? ""}
          placeholder={
            gateway
              ? `Gateway ${gateway.priority}`
              : t("e.g. Smart & Globe|例如 Smart & Globe")
          }
          aria-describedby="gateway-name-hint"
        />
      </label>
      <small id="gateway-name-hint" className="block mt-1.5">
        {t(
          "Clients see this name when sending SMS. Leave it blank for the default name.|客户发送短信时会看到此名称。留空则使用默认名称。",
        )}
      </small>
    </div>
  );
}

function RenameGateway({ p, gateway }: { p: Props; gateway: Gateway }) {
  return (
    <Editor
      title="Rename gateway|重命名网关"
      submit={({ clientLabel }) =>
        p.act("RenameGateway", { id: gateway.id, name: clientLabel.trim() })
      }
    >
      <small>
        {p.clientName} · {gateway.name}
      </small>
      <GatewayNameField gateway={gateway} />
    </Editor>
  );
}

function GatewayEditor({ p, gateway }: { p: Props; gateway?: Gateway }) {
  const { t } = p;
  const initialKind = gateway?.protocol === "SMPP" ? "SMPP" : "HTTP API";
  const [kind, setKind] = useState<GatewayKind>(initialKind);
  const [addresses, setAddresses] = useState(() => gatewayHostInput(gateway));
  const smpp = kind === "SMPP";
  const existing = kind === initialKind ? gateway : undefined;
  const { protocol, host, mixed } = gatewayAddress(kind, addresses, existing);
  const [portText, setPortText] = useState(
    String(existing?.protocol === "SMPP" ? existing.port : 2775),
  );
  const plain =
    smpp &&
    (p.plainSmppForAll ||
      (existing?.smppTls === false &&
        existing.host === host &&
        existing.port === Number(portText)));
  const savedGatewayId =
    existing &&
    existing.protocol === protocol &&
    existing.host === host &&
    (!smpp ||
      (existing.port === Number(portText) && existing.smppTls === !plain))
      ? existing.id
      : undefined;
  return (
    <Editor
      title={gateway ? "Edit gateway|编辑网关" : "Add gateway|添加网关"}
      submit={(values) => {
        if (mixed) {
          p.notice(
            t(
              "Use the same URL scheme for all hosts, or enter backup hosts without a scheme.|所有网址须使用相同协议，备用主机可省略协议。",
            ),
          );
          return;
        }
        const port = smpp ? Number(values.port) : undefined;
        const clientLabel = values.clientLabel.trim();
        const key = values.key?.trim() ?? "";
        const hasCredentials = values.key || values.password || values.app;
        if (
          gateway &&
          savedGatewayId &&
          !hasCredentials &&
          clientLabel !== (gateway.clientLabel ?? "")
        ) {
          p.act("RenameGateway", { id: gateway.id, name: clientLabel });
          return;
        }
        if ((!savedGatewayId || hasCredentials) && (!key || !values.password)) {
          p.notice(
            t(
              smpp
                ? "Enter the system ID and password together.|请同时输入系统 ID 和密码。"
                : "Enter the API key and secret together.|请同时输入 API Key 和 API Secret。",
            ),
          );
          return;
        }
        p.act("Gateway", {
          data: {
            id: gateway?.id ?? crypto.randomUUID(),
            clientLabel,
            protocol,
            host,
            port,
            smppTls: smpp ? !plain : undefined,
            enabled: gateway?.enabled ?? !p.sandboxOnly,
          },
          credentials: key
            ? {
                key,
                password: values.password,
                app: values.app.trim(),
              }
            : undefined,
        });
      }}
    >
      <GatewayNameField gateway={gateway} />
      <div className="line">
        <div
          className="sendOptions"
          style={{ gridTemplateColumns: "repeat(2, minmax(0,1fr))" }}
          role="group"
          aria-label={t("Protocol|协议")}
        >
          {(["HTTP API", "SMPP"] as const).map((option) => (
            <button
              key={option}
              type="button"
              className="min-w-24"
              aria-pressed={kind === option}
              onClick={() => {
                if (kind === option) return;
                setKind(option);
                setPortText(
                  String(
                    option === initialKind && gateway ? gateway.port : 2775,
                  ),
                );
                setAddresses(
                  option === initialKind ? gatewayHostInput(gateway) : "",
                );
              }}
            >
              {option}
            </button>
          ))}
        </div>
        <small className="inline-flex items-center gap-1.5" aria-live="polite">
          {mixed ? (
            t("Mixed protocols|协议不一致")
          ) : protocol === "HTTP" ? (
            t("HTTPS required|需要 HTTPS")
          ) : plain ? (
            t("SMPP plaintext|SMPP（明文）")
          ) : (
            <>
              <ShieldCheck size={15} />
              {smpp ? "SMPP over TLS" : "HTTPS"}
            </>
          )}
        </small>
      </div>
      <div className="stack" key={kind}>
        {protocol === "HTTP" && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {t(
              "Ask the aggregator for its HTTPS URL before enabling this gateway.|启用此网关前，请向聚合商索取 HTTPS 网址。",
            )}
          </p>
        )}
        <div>
          <div
            className={
              smpp ? "grid grid-cols-[minmax(0,1fr)_5.5rem] gap-3" : ""
            }
          >
            <label>
              {t(
                smpp
                  ? "Hosts or IP addresses|主机名或 IP 地址"
                  : "API URL or host|API 网址或主机名",
              )}
              <input
                name="host"
                type="text"
                autoComplete="off"
                spellCheck={false}
                required
                maxLength={500}
                value={addresses}
                onChange={(event) => setAddresses(event.target.value)}
                placeholder={
                  smpp
                    ? "smpp.example.com, backup.example.com"
                    : "https://api.example.com/send"
                }
                aria-describedby="gateway-host-hint"
              />
            </label>
            {smpp && (
              <label>
                {t("Port|端口")}
                <input
                  name="port"
                  type="number"
                  required
                  min={1}
                  max={65535}
                  value={portText}
                  onChange={(event) => setPortText(event.target.value)}
                />
              </label>
            )}
          </div>
          <small id="gateway-host-hint" className="block mt-1.5">
            {t(
              plain && p.plainSmppForAll
                ? "Use the aggregator’s plain SMPP port. Separate backup hosts with commas. All hosts share the same port.|请输入聚合商的明文 SMPP 端口。备用主机用逗号分隔，所有主机共用同一端口。"
                : plain
                  ? "Changing the host or port requires TLS.|更改主机或端口后必须使用 TLS。"
                  : smpp
                    ? "Enter the public host and TLS port from your aggregator. Separate backup hosts with commas. All hosts share the same port.|填写聚合商提供的公网主机和 TLS 端口。多个备用主机用逗号分隔，所有主机共用同一端口。"
                    : "Enter the aggregator’s public HTTPS URL. Separate backup hosts with commas.|输入聚合商的公网 HTTPS 网址。备用主机用逗号分隔。",
            )}
          </small>
        </div>
        {plain && (
          <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {t(
              "This connection sends credentials, phone numbers and SMS text without encryption.|此连接以明文传输凭据、手机号码和短信内容。",
            )}
          </p>
        )}
        <div className="pair" key={savedGatewayId ?? "new"}>
          <GatewayCredential
            field="key"
            label={smpp ? "System ID|系统 ID" : "API key|API Key"}
            gatewayId={savedGatewayId}
            client={p.client}
            revision={p.revision}
          />
          <GatewayCredential
            field="password"
            label={smpp ? "Password|密码" : "API secret|API Secret"}
            gatewayId={savedGatewayId}
            client={p.client}
            revision={p.revision}
          />
        </div>
        <Field
          label={
            smpp
              ? "System type (optional)|系统类型（选填）"
              : "App ID (optional)|应用 ID（选填）"
          }
          id="app"
          optional
        />
        {savedGatewayId && (
          <small>
            {t(
              "Credentials are saved. Use the eye icons to view them or enter both values to replace them.|凭据已保存。点击眼睛图标可查看，如需更换请同时输入两项新凭据。",
            )}
          </small>
        )}
      </div>
      {p.sandboxOnly && (
        <small className="flex items-start gap-2 rounded-lg bg-violet-50 p-3">
          <ShieldCheck className="shrink-0 mt-0.5" size={16} />
          {t(
            "Simulation mode saves the settings without connecting to the aggregator.|模拟模式只保存设置，不会连接聚合商。",
          )}
        </small>
      )}
    </Editor>
  );
}
function GatewaySID({ p, gateway }: { p: Props; gateway: Gateway }) {
  const { t, state } = p;
  const today = new Date().toLocaleDateString("sv-SE", {
    timeZone: state.timezone,
  });
  const approved = state.senders.filter((s) =>
    approvedForGateway(s, gateway, today),
  );
  const otherSids = unique(
    state.senders
      .filter(
        (s) =>
          s.gateway &&
          s.gateway !== gateway.id &&
          s.status === "Approved" &&
          (!s.expiry || s.expiry >= today),
      )
      .map((s) => s.name),
  ).filter(
    (name) =>
      !state.senders.some(
        (s) => s.name === name && (!s.gateway || s.gateway === gateway.id),
      ),
  );
  const [choice, setChoice] = useState(gateway.sender);
  const stale =
    !!gateway.sender && !approved.some((s) => s.name === gateway.sender);
  const create = choice === "__new__";
  const reuse = choice.startsWith("__approve__");
  const needsConfirmation = create || reuse;
  return (
    <Editor
      title="Assign Sender ID (SID)|分配发送方 ID"
      submit={(values, form) => {
        p.act("AssignSID", {
          data: {
            id: gateway.id,
            clientLabel: values.clientLabel.trim(),
            sender: create
              ? values.newSender.trim()
              : reuse
                ? choice.slice("__approve__".length)
                : choice,
            confirmApproved: needsConfirmation && form.has("approved"),
          },
        });
      }}
    >
      <small>
        {p.clientName} · {gateway.name}
      </small>
      <GatewayNameField gateway={gateway} />
      <label>
        {t("Sender ID (SID)|发送方 ID（SID）")}
        <select
          name="sid"
          value={choice}
          onChange={(e) => setChoice(e.target.value)}
        >
          <option value="">
            {t(
              "Generic SID · Assigned by aggregator|通用 SID · 由聚合商动态分配",
            )}
          </option>
          {stale && (
            <option value={gateway.sender} disabled>
              {gateway.sender} · {t("Approval required|需要审批")}
            </option>
          )}
          {approved.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name}
            </option>
          ))}
          {otherSids.map((name) => (
            <option key={name} value={"__approve__" + name}>
              {name} · {t("Approve for this gateway|为此网关确认审批")}
            </option>
          ))}
          <option value="__new__">
            {t("+ Add approved SID|+ 添加已获批的发送方 ID")}
          </option>
        </select>
      </label>
      {create && (
        <label>
          {t(
            "Brand (3–11 characters) or phone number|品牌（3–11 个字符）或号码",
          )}
          <input
            name="newSender"
            required
            maxLength={16}
            pattern="(?=[a-zA-Z0-9 ]*[a-zA-Z])[a-zA-Z0-9 ]{3,11}|[+]?[0-9]{3,15}"
          />
        </label>
      )}
      {needsConfirmation && (
        <label key={choice} className="flex items-center gap-2">
          <input type="checkbox" name="approved" required />
          {t(
            "I confirm the aggregator approved this SID for this gateway.|我确认聚合商已批准此网关使用该发送方 ID。",
          )}
        </label>
      )}
      <small>
        {t(
          "Clients can choose the gateway. Only administrators can change its SID.|客户可以选择网关。只有管理员可以更改发送方 ID。",
        )}
      </small>
    </Editor>
  );
}

const gatewayErrors: Record<string, string> = {
  "Choose a different client gateway name.":
    "This client already has a gateway with that name. Choose a different name.|该客户已有同名网关，请使用其他名称。",
  "Wait for sending to finish or cancel campaigns that use this gateway, including paused campaigns.":
    "Wait for active sends to finish. Cancel scheduled or paused campaigns using this gateway before deleting it.|请等待发送中的任务完成，并取消使用此网关的定时任务或已暂停的任务后再删除。",
  "Disable or reassign automations that use this gateway first.":
    "Disable or reassign automations that use this gateway first.|请先停用使用此网关的自动化任务，或改用其他网关。",
  "Resolve outstanding sends for this gateway first.":
    "Resolve outstanding sends for this gateway first.|此网关仍有发送结果待确认的短信，请先完成对账。",
  "Workspace changed. Refresh and retry.":
    "Workspace changed. Refresh and retry.|工作区已更新，请刷新后重试。",
  "This gateway is no longer available.":
    "This gateway is no longer available.|此网关已不可用。",
};

function DeleteGateway({ p, gateway }: { p: Props; gateway: Gateway }) {
  const { t } = p;
  const label = gateway.clientLabel || `Gateway ${gateway.priority}`;
  return (
    <div className="stack">
      <h2>{t("Delete gateway?|确认删除网关？")}</h2>
      <p>
        <strong>{label}</strong> · {p.clientName}
        <small className="block">{gateway.name}</small>
      </p>
      <p>
        {t(
          "This removes the connection, its credentials, and its Sender ID and rate settings. Past messages, charges and invoices will stay in your reports.|删除后将移除此网关的连接、登录凭据、发送方 ID 及费率设置。历史短信、扣费记录和账单将保留。",
        )}
      </p>
      <div className="row justify-end">
        <button type="button" onClick={() => p.edit(null)}>
          {t("Cancel|取消")}
        </button>
        <button
          type="button"
          className="deleteGateway confirmDelete"
          onClick={() => p.act("DeleteGateway", { id: gateway.id })}
        >
          <Trash2 size={15} /> {t("Delete gateway|删除网关")}
        </button>
      </div>
    </div>
  );
}

function Connections(p: Props) {
  const { t, state } = p;
  const { user } = useAuth();
  const senderAllowed = !!user && can(user, "useSenderId");
  function gateway(g?: Gateway) {
    p.edit(<GatewayEditor p={p} gateway={g} />);
  }
  function sender(row?: State["senders"][number]) {
    p.edit(
      <Editor
        title="Sender ID|发送方"
        submit={(v) => {
          if (
            state.senders.some(
              (r) =>
                r !== row &&
                r.name === v.name.trim() &&
                (!r.gateway || !v.gateway || r.gateway === v.gateway),
            )
          )
            return p.notice(
              t(
                "This SID already has an approval record for that gateway.|此网关已有该发送方 ID 的审批记录。",
              ),
            );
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
      <h2>{t("Current gateway assignments|当前网关配置")}</h2>
      <Table
        headers={[
          "Gateway|网关",
          "Sender ID|发送方 ID",
          "Assignment|分配方式",
          "Status|网关状态",
          "",
        ]}
        rows={p.gateways
          .filter((g) => g.id !== "test")
          .map((g) => [
            gatewayName(p, g.id),
            g.sender || t("Generic SID|通用 SID"),
            g.sender
              ? t("Fixed SID|固定 SID")
              : t("Assigned by aggregator|由聚合商动态分配"),
            <Badge value={g.enabled ? "Enabled" : "Disabled"} />,
            p.admin && (
              <button onClick={() => p.edit(<GatewaySID p={p} gateway={g} />)}>
                {t("Set SID|设置 SID")}
              </button>
            ),
          ])}
      />
      <h2>{t("Sender ID approvals|发送方 ID 审核记录")}</h2>
      <div className="line">
        <small>
          {t(
            p.admin
              ? "Approval alone does not assign a sender. The aggregator may not return the final SID.|审核通过后仍需绑定网关才会使用该 SID。通用 SID 由聚合商动态分配，实际号码或名称可能不会返回。"
              : "Your administrator manages Sender IDs.|发送方由管理员管理。",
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
      <div className="line">
        <p>
          {t(
            "Click a gateway name to rename it for this client. Leave the SID blank to use the aggregator default.|点击网关名称即可重命名。发送方 ID 留空时，使用聚合商的默认发送方。",
          )}
        </p>
        {p.client && (
          <Link href={"/admin/clients/" + p.client + "?edit=rate"}>
            {t("Set client rate →|设置客户费率 →")}
          </Link>
        )}
      </div>
      <div className="line">
        <Link href={p.to("senders")}>{t("Manage Sender IDs|管理发送方")}</Link>
        <button onClick={() => gateway()}>
          + {t("Provider route|供应商路由")}
        </button>
      </div>
      <Table
        report="gateways"
        headers={[
          "Gateway|网关",
          "Protocol|协议",
          "SID|发送方 ID",
          "Status|状态",
          "Actions|操作",
        ]}
        rows={p.gateways.map((g) => [
          g.id === "test" ? (
            g.name
          ) : (
            <div>
              <button
                className="gatewayName"
                type="button"
                title={t("Rename gateway|重命名网关")}
                aria-label={
                  t("Rename gateway|重命名网关") +
                  " · " +
                  (g.clientLabel || `Gateway ${g.priority}`)
                }
                onClick={() => p.edit(<RenameGateway p={p} gateway={g} />)}
              >
                <span>{g.clientLabel || `Gateway ${g.priority}`}</span>
                <Pencil size={14} aria-hidden />
              </button>
              <small className="block">{g.name}</small>
            </div>
          ),
          g.id === "test"
            ? "Local"
            : g.protocol === "SMPP"
              ? g.smppTls
                ? t("SMPP over TLS|SMPP（TLS）")
                : t("SMPP plaintext|SMPP（明文）")
              : g.protocol === "HTTPS" || g.protocol === "HTTP"
                ? "HTTP API · " + g.protocol
                : t("Legacy|旧版"),
          g.id === "test" ? (
            "—"
          ) : (
            <button
              type="button"
              className="inline-flex items-center gap-2"
              aria-label={
                t("Set SID for |设置发送方 ID · ") +
                (g.clientLabel || `Gateway ${g.priority}`)
              }
              onClick={() => p.edit(<GatewaySID p={p} gateway={g} />)}
            >
              {g.sender || t("Generic SID|通用 SID")}
              {g.sender ? <Pencil size={14} /> : <Plus size={14} />}
            </button>
          ),
          <Badge
            value={
              g.id === "test"
                ? "Simulation"
                : p.sandboxOnly
                  ? t("Saved · Simulation only|已保存 · 仅模拟")
                  : g.enabled
                    ? "Enabled"
                    : "Paused"
            }
          />,
          ["SMPP", "HTTPS", "HTTP"].includes(g.protocol) && g.id !== "test" && (
            <div className="row gatewayActions">
              <button onClick={() => gateway(g)}>{t("Edit|编辑")}</button>
              {!p.sandboxOnly && (
                <button
                  onClick={() =>
                    p.act("Gateway", { data: { ...g, enabled: !g.enabled } })
                  }
                >
                  {t(g.enabled ? "Pause|暂停" : "Enable|启用")}
                </button>
              )}
              {p.admin && (
                <button
                  type="button"
                  className="deleteGateway"
                  aria-label={
                    t("Delete|删除") +
                    " " +
                    (g.clientLabel || `Gateway ${g.priority}`)
                  }
                  onClick={() => p.edit(<DeleteGateway p={p} gateway={g} />)}
                >
                  <Trash2 size={14} /> {t("Delete|删除")}
                </button>
              )}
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
      <ClientWorkspacePicker page="senders" />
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
        "Attempts|提交总数",
        "Successful sends|提交成功",
        "Failed|失败",
        "Billed segments|计费条数",
        "Net client charges|客户实扣金额",
      ]}
      rows={unique([
        ...p.gateways.map((g) => g.id),
        ...p.records.map((r) => r.gateway),
      ])
        .filter((id) => id !== "test")
        .map((id) => {
          const rows = p.records.filter(
            (r) => r.gateway === id && r.sendResult !== "simulated",
          );
          return [
            gatewayName(p, id) || p.t("Unassigned|未分配网关"),
            rows.length,
            rows.filter(successful).length,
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
  const rows = p.records.filter(liveRecord);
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
      <h2>{t("Client usage|客户用量与费用")}</h2>
      <Metrics
        entries={[
          [t("Live attempts|提交总数"), rows.length],
          [t("Successful sends|提交成功"), rows.filter(successful).length],
          [t("Billed segments|计费条数"), segments(rows)],
          [t("Net client charges|客户实扣金额"), money(sum(rows))],
        ]}
      />
      <small>
        {t(
          "Net charges include refunds. SMPP success means gateway acceptance. No handset receipt is requested.|实扣金额已扣除退款。SMPP 网关受理即计为提交成功，不请求终端送达回执。",
        )}
      </small>
      <GatewayTotals {...p} />
      {!options.length && (
        <Link href={path("gateways")}>
          {t("Add a gateway to configure billing →|添加网关以配置账单 →")}
        </Link>
      )}
      <div className="line">
        <h2>{t("Supplier rates|供应商结算单价")}</h2>
        <button disabled={!options.length} onClick={() => add(false)}>
          + {t("Rate|费率")}
        </button>
      </div>
      <Table
        headers={["Gateway|网关", "Country|国家", "PHP / SMS", ""]}
        rows={state.rates.map((r) => [
          gatewayName(p, r.gateway),
          r.country,
          amountText(r.rate),
          <Remove
            run={() => p.save({ rates: state.rates.filter((x) => x !== r) })}
          />,
        ])}
      />
      <div className="line">
        <h2>{t("Supplier invoices|供应商月度对账")}</h2>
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
              supplierEstimate(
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
  const zh = useLang().lang === "zh";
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
      [r.messageId, r.task, r.recipient, r.failReason]
        .join(" ")
        .toLowerCase()
        .includes(filter.query.toLowerCase())
    );
  });
  function exportRows() {
    sheet(
      rows.map((row) =>
        Object.fromEntries(
          Object.entries({
            ...row,
            segments: measure(row.content).segments,
            gatewayName: gatewayName(p, row.gateway),
          }).map(([k, v]) => [
            k,
            ["estimate", "held", "cost"].includes(k) && v != null
              ? amountText(String(v))
              : typeof v === "string" && /^\s*[=+@-]/.test(v)
                ? "'" + v
                : v,
          ]),
        ),
      ),
      "sendcitoph-report.csv",
    );
  }
  return (
    <>
      <div className="line">
        <h2>
          {snapshot?.name ?? t("Message ledger|发送明细")} · {rows.length}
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
            <button disabled={!rows.length} onClick={exportRows}>
              <Download size={15} /> {t("Export CSV|导出 CSV")}
            </button>
          )}
        </div>
      </div>
      <div className="row filters">
        <input
          placeholder={t("Phone, campaign or ID|号码、任务名称或编号")}
          value={filter.query}
          onChange={(e) => update({ query: e.target.value })}
        />
        <select
          value={filter.status}
          onChange={(e) => update({ status: e.target.value })}
        >
          <option value="">{t("All statuses|所有状态")}</option>
          {unique(source.map((r) => r.sendResult)).map((v) => (
            <option key={v} value={v}>
              {statusText(v, zh)}
            </option>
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
        report="ledger"
        headers={[
          "Time|时间",
          "Campaign|群发任务",
          "Recipient|接收号码",
          "Route|短信通道",
          "Outcome|发送状态",
          p.admin ? "Provider ID|上游消息 ID" : "Message ID|消息 ID",
          "Net charge|实扣金额",
          "",
        ]}
        rows={rows.map((r) => [
          <ReportTime zh={zh} value={r.createdAt} zone={state.timezone} />,
          r.task,
          r.recipient,
          gatewayName(p, r.gateway),
          <>
            <Badge value={r.sendResult} />
            <DeliveryNote reason={r.failReason} />
          </>,
          r.messageId,
          money(charge(r)),
          <button
            onClick={() =>
              p.edit(
                <div className="stack">
                  <h2>{r.recipient}</h2>
                  <b>{r.sender || t("Generic SID|通用 SID")}</b>
                  <p>{r.content}</p>
                  <small>
                    {measure(r.content).segments} SMS ·{" "}
                    {statusText(r.sendResult, zh)}{" "}
                    {r.deliveredAt && date(r.deliveredAt, state.timezone)}{" "}
                    {reasonText(r.failReason, zh)}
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
                    download(
                      "sendcitoph-backup-" + f.id + ".json",
                      JSON.stringify(file),
                    );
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
  const { t, state } = p;
  const { user } = useAuth();
  const [tab, set] = useState(0);
  return (
    <>
      <Tabs
        items={[
          "Account security|账户安全",
          "Workspace|工作区",
          "Login history|登录历史",
          "Activity|活动日志",
        ]}
        value={tab}
        onChange={set}
      />
      {tab === 0 && (
        <article className="compact stack">
          <h2>{t("Change password|更改密码")}</h2>
          <PasswordForm />
        </article>
      )}
      {tab === 1 && (
        <article className="compact stack">
          <Editor
            title="Preferences|偏好"
            submit={(v) => p.save({ organization: v.organization })}
          >
            <Field
              label="Organization|组织"
              id="organization"
              value={state.organization || user?.companyName || user?.username}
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
