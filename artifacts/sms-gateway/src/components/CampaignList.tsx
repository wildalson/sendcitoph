import { useState, type ReactNode } from "react";
import { Link } from "wouter";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleX,
  Inbox,
  Layers,
  Search,
  Wallet,
  X,
} from "lucide-react";
import { reasonText } from "@workspace/api-zod/record-text";
import { useLang } from "@/hooks/useLang";
import { formatPhp } from "@/lib/amount";
import { useText } from "@/pages/login";
import { ReportTime } from "./ReportTime";
import "./campaigns.css";

export type CampaignRow = {
  id: number | string;
  name: string;
  workspace?: string;
  href: string;
  status: string;
  time?: string;
  recipients?: number;
  success?: number;
  failed?: number;
  cost?: number;
  held?: string;
  simulated?: boolean;
  reason?: string;
  actions?: ReactNode;
};

const statuses: Record<string, string> = {
  all: "All|全部",
  draft: "Draft|草稿",
  scheduled: "Scheduled|待发送",
  paused: "Paused|已暂停",
  sending: "Sending|发送中",
  completed: "Completed|已完成",
  failed: "Failed|失败",
  cancelled: "Cancelled|已取消",
};
const size = 10;
const format = new Intl.NumberFormat("en-PH");
const count = (value?: number) => (value == null ? "—" : format.format(value));

function Summary({ rows }: { rows: CampaignRow[] }) {
  const t = useText();
  let success = 0,
    failed = 0,
    cost = 0;
  for (const row of rows) {
    success += row.success ?? 0;
    failed += row.failed ?? 0;
    cost += row.cost ?? 0;
  }
  const metrics = [
    [Layers, "Total campaigns|任务总数", count(rows.length)],
    [CircleCheck, "Successful SMS|发送成功", count(success)],
    [CircleX, "Failed SMS|发送失败", count(failed)],
    [Wallet, "Total spent|消费总额", formatPhp(cost)],
  ] as const;
  return (
    <dl className="campaignSummary">
      {metrics.map(([Icon, label, value]) => (
        <div key={label}>
          <dt>
            <Icon size={21} aria-hidden />
            {t(label)}
          </dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const figures = [
  "Recipients|接收号码数",
  "Successful|成功",
  "Failed|失败",
  "Cost|费用",
];

function Entry({ row }: { row: CampaignRow }) {
  const t = useText();
  const zh = useLang().lang === "zh";
  const [open, setOpen] = useState(false);
  const { status, name, id, workspace, actions } = row;
  const draft = status === "draft";
  const reason = reasonText(row.reason, zh);
  const expandable = !!reason || (!draft && !!actions);
  const label = statuses[status] ? t(statuses[status]) : status;
  const badge = (
    <span className="campaignPill" data-state={status}>
      {label}
      {expandable && <ChevronDown size={13} aria-hidden />}
    </span>
  );
  return (
    <tbody>
      <tr className="campaignEntry">
        <td>
          <Link href={row.href} title={name}>
            {name}
          </Link>
          <span className="campaignMeta">
            {!draft && "#" + id}
            {workspace && (draft ? workspace : " · " + workspace)}
            {row.simulated && t(" · Simulated| · 模拟发送")}
          </span>
        </td>
        <td className={draft ? "draftTime" : undefined}>
          <ReportTime value={row.time} zh={zh} />
        </td>
        <td>
          {expandable ? (
            <button
              className="campaignToggle"
              aria-expanded={open}
              aria-label={
                label +
                " · " +
                name +
                " · " +
                (reason
                  ? t("View details|查看详情")
                  : t("Manage schedule|管理定时任务"))
              }
              title={reason || t("Manage schedule|管理定时任务")}
              onClick={() => setOpen(!open)}
            >
              {badge}
            </button>
          ) : (
            badge
          )}
        </td>
        {draft ? (
          <td colSpan={4} className="campaignDraft">
            <Link href={row.href}>{t("Open draft|打开草稿")}</Link>
            {actions}
          </td>
        ) : (
          <>
            <td data-label={t(figures[0])}>{count(row.recipients)}</td>
            <td
              data-label={t(figures[1])}
              className={row.success ? "campaignGood" : "campaignMuted"}
            >
              {count(row.success)}
            </td>
            <td
              data-label={t(figures[2])}
              className={row.failed ? "campaignBad" : "campaignMuted"}
            >
              {count(row.failed)}
            </td>
            <td data-label={t(figures[3])} className="campaignCost">
              {formatPhp(row.cost)}
              {Number(row.held) > 0 && (
                <span className="campaignHeld">
                  {t("Held|冻结")} {formatPhp(row.held)}
                </span>
              )}
            </td>
          </>
        )}
      </tr>
      {expandable && open && (
        <tr className="campaignDetail">
          <td colSpan={7}>
            {reason && (
              <div>
                <CircleAlert size={16} aria-hidden />
                {reason}
              </div>
            )}
            {actions}
          </td>
        </tr>
      )}
    </tbody>
  );
}

export default function CampaignList({
  rows,
  summary,
  drafts,
}: {
  rows: CampaignRow[];
  summary: boolean;
  drafts: boolean;
}) {
  const t = useText();
  const [filter, setFilter] = useState(() =>
    new URLSearchParams(window.location.search).get("status") === "scheduled"
      ? "scheduled"
      : "all",
  );
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const query = search.trim().toLowerCase();
  const filters = Object.keys(statuses).filter(
    (status) => drafts || status !== "draft",
  );
  const matches = rows.filter(
    (row) =>
      (filter === "all" || filter === row.status) &&
      (!query ||
        [row.name, row.workspace, "#" + row.id].some((text) =>
          text?.toLowerCase().includes(query),
        )),
  );
  const last = Math.max(0, Math.ceil(matches.length / size) - 1);
  const current = Math.min(page, last);
  const start = current * size;
  const update = (status: string, term: string) => {
    setFilter(status);
    setSearch(term);
    setPage(0);
  };
  const searchLabel = t("Search campaigns|搜索群发任务");
  const statusLabel = t("Campaign status|任务状态");
  const filtered = !!query || filter !== "all";
  return (
    <section className="campaignBoard">
      {summary && <Summary rows={rows} />}
      <div className="campaignPanel">
        <div className="campaignTools">
          <div role="group" aria-label={statusLabel}>
            {filters.map((status) => (
              <button
                key={status}
                aria-pressed={filter === status}
                onClick={() => update(status, search)}
              >
                {t(statuses[status])}
              </button>
            ))}
          </div>
          <select
            aria-label={statusLabel}
            value={filter}
            onChange={(event) => update(event.target.value, search)}
          >
            {filters.map((status) => (
              <option value={status} key={status}>
                {status === "all"
                  ? t("All statuses|全部状态")
                  : t(statuses[status])}
              </option>
            ))}
          </select>
          <div className="campaignSearch">
            <Search size={16} aria-hidden />
            <input
              type="text"
              aria-label={searchLabel}
              placeholder={searchLabel}
              value={search}
              onChange={(event) => update(filter, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") update(filter, "");
              }}
            />
            {search && (
              <button
                aria-label={t("Clear search|清空搜索")}
                onClick={() => update(filter, "")}
              >
                <X size={15} />
              </button>
            )}
          </div>
        </div>
        {matches.length ? (
          <>
            <table aria-label={t("Campaigns|群发任务")}>
              <thead>
                <tr>
                  {[
                    "Campaign|群发任务",
                    "Send time (PHT)|发送时间 (PHT)",
                    "Status|状态",
                    ...figures,
                  ].map((header) => (
                    <th key={header} scope="col">
                      {t(header)}
                    </th>
                  ))}
                </tr>
              </thead>
              {matches.slice(start, start + size).map((row) => (
                <Entry row={row} key={row.id} />
              ))}
            </table>
            <div className="campaignPages">
              <span aria-live="polite">
                {count(start + 1)}–
                {count(Math.min(matches.length, start + size))} {t("of|共")}{" "}
                {count(matches.length)}
              </span>
              {last > 0 && (
                <>
                  <button
                    aria-label={t("Previous page|上一页")}
                    disabled={!current}
                    onClick={() => setPage(current - 1)}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    aria-label={t("Next page|下一页")}
                    disabled={current >= last}
                    onClick={() => setPage(current + 1)}
                  >
                    <ChevronRight size={16} />
                  </button>
                </>
              )}
            </div>
          </>
        ) : (
          <div className="campaignEmpty" aria-live="polite">
            <Inbox size={28} />
            {filtered
              ? t("No matching campaigns|没有符合条件的任务")
              : t("No campaigns yet|暂无群发任务")}
            {filtered && (
              <button onClick={() => update("all", "")}>
                {t("Clear filters|清空筛选条件")}
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
