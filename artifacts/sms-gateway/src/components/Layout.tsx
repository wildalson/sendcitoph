import { can } from "@workspace/api-zod/permissions";
import { ReactNode, useState } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import { useLang } from "@/hooks/useLang";
import {
  LayoutDashboard,
  Send,
  MessageSquare,
  BarChart3,
  DollarSign,
  ChevronDown,
  LogOut,
  User,
  Menu,
  X,
  ShieldCheck,
  Layers,
  Settings,
  CheckCircle,
  AlertCircle,
  Languages,
  Server,
} from "lucide-react";
import { cn } from "@/lib/utils";
import StudioNav from "./StudioNav";
import ProfileModal from "@/components/ProfileModal";
import ManilaClock from "./ManilaClock";
import Brand from "@/components/Brand";
import { formatPhp, useClientSummary } from "@/components/ClientWallet";

export default function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const { lang, setLang, t } = useLang();
  const [location] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const { data: account } = useClientSummary(Boolean(user && userMenuOpen));

  const NAV_ITEMS = [
    { key: "dashboard", href: "/", icon: LayoutDashboard },
    { key: "integration", href: "/integration", icon: Server },
    { key: "workspace", href: "/workspaces", icon: Layers },
    { key: "smsSend", href: "/tasks", icon: Send },
    { key: "smsRecords", href: "/records", icon: MessageSquare },
    { key: "statistics", href: "/stats", icon: BarChart3 },
    { key: "finance", href: "/billing", icon: DollarSign },
  ].filter((item) =>
    item.key === "integration"
      ? !!user && can(user, "accessApiCredentials")
      : !["smsRecords", "statistics"].includes(item.key) ||
        (!!user && can(user, "viewDeliveryReports")),
  );

  function toggleLang() {
    setLang(lang === "en" ? "zh" : "en");
  }

  return (
    <div className="min-h-screen bg-background flex flex-col">
      {/* Top Nav */}
      <header className="h-14 bg-sidebar border-b border-sidebar-border flex items-center px-2 sm:px-4 gap-1.5 sm:gap-4 shrink-0 z-50">
        <Link
          href="/"
          aria-label="SendcitoPH home"
          className="flex items-center"
        >
          <Brand className="text-lg" />
        </Link>

        {/* Desktop nav */}
        <nav className="hidden xl:flex items-center gap-1 flex-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              location === item.href ||
              (item.href !== "/" &&
                location !== "/tasks/new" &&
                location.startsWith(item.href));
            return (
              <Link key={item.href} href={item.href}>
                <span
                  className={cn(
                    "flex items-center gap-1.5 px-2.5 py-2 rounded-md text-xs font-medium transition-colors cursor-pointer",
                    active
                      ? "bg-primary/10 text-primary"
                      : "text-sidebar-foreground hover:text-sidebar-foreground hover:bg-sidebar-accent",
                  )}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.href === "/tasks"
                    ? lang === "en"
                      ? "Task history"
                      : "任务历史"
                    : t(item.key)}
                </span>
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center gap-1.5 sm:gap-3 ml-auto">
          <ManilaClock />
          {/* Language toggle */}
          <button
            onClick={toggleLang}
            className="hidden xl:flex items-center gap-1 px-2 py-1 rounded border border-border/50 text-xs text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors"
            title="Switch language"
          >
            <Languages className="w-3.5 h-3.5" />
            <span>{lang === "en" ? "EN" : "中文"}</span>
          </button>

          {/* Verification badges */}
          <div className="hidden xl:flex items-center gap-1.5">
            {!user?.email ? null : user.emailVerified ? (
              <span
                className="flex items-center gap-1 text-xs text-green-700"
                title="Email verified"
              >
                <CheckCircle className="w-3 h-3" />
              </span>
            ) : (
              <span
                className="flex items-center gap-1 text-xs text-amber-700"
                title="Email not verified"
              >
                <AlertCircle className="w-3 h-3" />
              </span>
            )}
            {user?.phone &&
              (user?.phoneVerified ? (
                <span
                  className="flex items-center gap-1 text-xs text-green-700"
                  title="Phone verified"
                >
                  <CheckCircle className="w-3 h-3" />
                </span>
              ) : (
                <span
                  className="flex items-center gap-1 text-xs text-amber-700"
                  title="Phone not verified"
                >
                  <AlertCircle className="w-3 h-3" />
                </span>
              ))}
          </div>

          {/* User menu */}
          <div className="relative">
            <button
              className="flex items-center gap-2 text-xs text-sidebar-foreground/80 hover:text-sidebar-foreground transition-colors"
              onClick={() => setUserMenuOpen(!userMenuOpen)}
              aria-label={t("accountSettings")}
              aria-expanded={userMenuOpen}
            >
              <div className="w-7 h-7 rounded-full bg-primary/20 border border-primary/30 flex items-center justify-center">
                <User className="w-3.5 h-3.5 text-primary" />
              </div>
              <span className="hidden 2xl:block max-w-28 truncate">
                {user?.username}
              </span>
              <ChevronDown className="hidden sm:block w-3 h-3" />
            </button>
            {userMenuOpen && (
              <div className="absolute right-0 top-full mt-1 w-56 bg-popover border border-popover-border rounded shadow-lg z-50">
                <div className="px-3 py-2 border-b border-border">
                  <p className="text-xs font-medium text-foreground">
                    {user?.username}
                  </p>
                  <p className="text-xs text-muted-foreground truncate">
                    {user?.email}
                  </p>
                  <div className="flex gap-2 mt-1">
                    {!user?.email ? null : user.emailVerified ? (
                      <span className="text-xs text-green-700 flex items-center gap-0.5">
                        <CheckCircle className="w-2.5 h-2.5" /> Email
                      </span>
                    ) : (
                      <span className="text-xs text-amber-700 flex items-center gap-0.5">
                        <AlertCircle className="w-2.5 h-2.5" /> Email
                      </span>
                    )}
                    {user?.phone &&
                      (user?.phoneVerified ? (
                        <span className="text-xs text-green-700 flex items-center gap-0.5">
                          <CheckCircle className="w-2.5 h-2.5" /> Mobile
                        </span>
                      ) : (
                        <span className="text-xs text-amber-700 flex items-center gap-0.5">
                          <AlertCircle className="w-2.5 h-2.5" /> Mobile
                        </span>
                      ))}
                  </div>
                </div>
                <Link
                  href="/billing"
                  onClick={() => setUserMenuOpen(false)}
                  className="block px-3 py-2 border-b border-border hover:bg-muted/40"
                >
                  <p className="text-xs text-muted-foreground">
                    {lang === "zh"
                      ? "可用余额（PHP）"
                      : "Available to send (PHP)"}
                  </p>
                  <p className="text-sm font-mono font-semibold text-primary break-all">
                    {formatPhp(account?.wallet?.availableBalance)}
                  </p>
                </Link>
                <button
                  onClick={() => {
                    setUserMenuOpen(false);
                    setProfileOpen(true);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs text-foreground hover:bg-muted/40 transition-colors border-b border-border"
                >
                  <Settings className="w-3.5 h-3.5 text-muted-foreground" />
                  {t("accountSettings")}
                </button>
                {user?.role === "admin" && (
                  <Link href="/admin">
                    <span className="w-full flex items-center gap-2 px-3 py-2 text-xs text-red-700 hover:bg-red-500/10 transition-colors cursor-pointer border-b border-border">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      {t("adminPanel")}
                    </span>
                  </Link>
                )}
                <button
                  onClick={() => {
                    setUserMenuOpen(false);
                    logout();
                  }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-xs text-destructive hover:bg-destructive/10 transition-colors"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  {t("signOut")}
                </button>
              </div>
            )}
          </div>

          {/* Mobile menu toggle */}
          <button
            className="xl:hidden text-foreground"
            onClick={() => setMobileOpen(!mobileOpen)}
          >
            {mobileOpen ? (
              <X className="w-5 h-5" />
            ) : (
              <Menu className="w-5 h-5" />
            )}
          </button>
        </div>
      </header>

      {/* Mobile nav */}
      {mobileOpen && (
        <div className="xl:hidden fixed inset-0 top-14 bg-sidebar z-40 p-4">
          <div className="flex justify-end mb-3">
            <button
              onClick={toggleLang}
              className="flex items-center gap-1 px-2 py-1 rounded border border-border/50 text-xs text-muted-foreground"
            >
              <Languages className="w-3.5 h-3.5" />
              <span>{lang === "en" ? "EN" : "中文"}</span>
            </button>
          </div>
          <nav className="flex flex-col gap-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active =
                location === item.href ||
                (item.href !== "/" &&
                  location !== "/tasks/new" &&
                  location.startsWith(item.href));
              return (
                <Link key={item.href} href={item.href}>
                  <span
                    className={cn(
                      "flex items-center gap-2 px-3 py-2.5 rounded text-sm font-medium cursor-pointer transition-colors",
                      active
                        ? "bg-primary/10 text-primary"
                        : "text-sidebar-foreground hover:text-sidebar-foreground",
                    )}
                    onClick={() => setMobileOpen(false)}
                  >
                    <Icon className="w-4 h-4" />
                    {item.href === "/tasks"
                      ? lang === "en"
                        ? "Task history"
                        : "任务历史"
                      : t(item.key)}
                  </span>
                </Link>
              );
            })}
            {user?.role === "admin" && (
              <Link href="/admin">
                <span
                  onClick={() => setMobileOpen(false)}
                  className="flex items-center gap-2 px-3 py-2.5 rounded text-sm font-medium cursor-pointer transition-colors text-red-700 hover:bg-red-500/10"
                >
                  <ShieldCheck className="w-4 h-4" />
                  {t("adminPanel")}
                </span>
              </Link>
            )}
          </nav>
        </div>
      )}

      <StudioNav />
      <main className="flex-1 overflow-auto">{children}</main>

      {/* Profile modal */}
      {profileOpen && <ProfileModal onClose={() => setProfileOpen(false)} />}
    </div>
  );
}
