import { Link, useLocation } from "wouter";
import {
  BookOpen,
  PenLine,
  Radio,
  Users,
  Files,
  Workflow,
  ChartNoAxesCombined,
  ShieldCheck,
  Settings,
  Archive,
  Wallet,
  ListChecks,
  BadgeCheck,
} from "lucide-react";
import { can } from "@workspace/api-zod/permissions";
import { useAuth } from "@/hooks/useAuth";
import { useText } from "@/pages/login";
export const sections = [
  ["compose", "Compose|写短信", PenLine],
  ["campaigns", "Campaigns|活动", ListChecks],
  ["contacts", "Audience|联系人", Users],
  ["templates", "Templates|模板", Files],
  ["flows", "Automation|自动化", Workflow],
  ["gateways", "Gateways|网关", Radio],
  ["senders", "Sender IDs|发送方", BadgeCheck],
  ["reports", "Reports|报告", ChartNoAxesCombined],
  ["usage", "Usage|用量", Wallet],
  ["backups", "Backups|备份", Archive],
  ["checks", "Readiness|就绪检查", ShieldCheck],
  ["settings", "Settings|设置", Settings],
] as const;
export const path = (id: string) =>
  id === "compose" ? "/tasks/new" : "/studio/" + id;
export const operatorPages = [
  "gateways",
  "senders",
  "usage",
  "backups",
  "checks",
] as const;
export function visibleToClient(
  page: string,
  user: NonNullable<ReturnType<typeof useAuth>["user"]>,
) {
  if ((operatorPages as readonly string[]).includes(page)) return false;
  if (page === "compose") return can(user, "sendSms");
  if (page === "reports") return can(user, "viewDeliveryReports");
  if (page === "flows") return can(user, "manageAutomation");
  return true;
}
export default function StudioNav() {
  const { user } = useAuth();
  const [location] = useLocation(),
    t = useText();
  return (
    <nav className="studioNav">
      {sections
        .filter(([id]) => ["compose", "campaigns", "contacts", "reports", "settings"].includes(id) && user && visibleToClient(id, user))
        .map(([id, title, Icon]) => (
          <Link
            key={id}
            href={path(id)}
            aria-current={location === path(id) ? "page" : undefined}
            ref={(el) => {
              if (location === path(id))
                el?.scrollIntoView({ block: "nearest", inline: "center" });
            }}
          >
            <Icon size={15} />
            {t(title)}
          </Link>
        ))}
      <Link
        href="/api-docs"
        aria-current={location === "/api-docs" ? "page" : undefined}
        ref={(el) => {
          if (location === "/api-docs")
            el?.scrollIntoView({ block: "nearest", inline: "center" });
        }}
      >
        <BookOpen size={15} />
        {t("API docs|API 文档")}
      </Link>
    </nav>
  );
}
