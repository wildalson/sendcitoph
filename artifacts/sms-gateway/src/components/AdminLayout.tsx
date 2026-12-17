import { ReactNode, useState } from "react";
import { Link, useLocation } from "wouter";
import { useAuth } from "@/hooks/useAuth";
import {
  BookOpen,
  LayoutDashboard,
  Users,
  MessageSquare,
  Settings,
  LogOut,
  Radio,
  Network,
  BadgeCheck,
  Archive,
  Wallet,
  Menu,
  X,
  ShieldCheck,
  ListChecks,
} from "lucide-react";
import { cn } from "@/lib/utils";
import ManilaClock from "./ManilaClock";
import Brand from "@/components/Brand";

const NAV_ITEMS = [
  { label: "Dashboard", href: "/admin", icon: LayoutDashboard },
  {
    label: "Client API Provisioning",
    href: "/admin/applications",
    icon: Radio,
  },
  { label: "API documentation", href: "/admin/api-docs", icon: BookOpen },
  { label: "Clients", href: "/admin/clients", icon: Users },
  { label: "SMS Logs", href: "/admin/logs", icon: MessageSquare },
  { label: "Reconciliation", href: "/admin/reconciliation", icon: ListChecks },
  { label: "Channels", href: "/admin/channels", icon: Radio },
  { label: "Provider routes", href: "/admin/studio/gateways", icon: Radio },
  { label: "Gateway IP whitelist", href: "/admin/gateway-ips", icon: Network },
  { label: "Sender reviews", href: "/admin/studio/senders", icon: BadgeCheck },
  { label: "Provider billing", href: "/admin/studio/usage", icon: Wallet },
  { label: "Backups", href: "/admin/studio/backups", icon: Archive },
  { label: "Platform settings", href: "/admin/settings", icon: Settings },
  {
    label: "Account security",
    href: "/admin/studio/settings",
    icon: ShieldCheck,
  },
];

export default function AdminLayout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth();
  const [location] = useLocation();
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="min-h-screen bg-background flex">
      {/* Sidebar */}
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-40 w-60 bg-sidebar border-r border-sidebar-border flex flex-col transition-transform",
          mobileOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0",
        )}
      >
        <Link href="/admin" className="h-14 flex items-center gap-3 px-4 border-b border-sidebar-border shrink-0">
          <Brand className="text-lg" />
          <span className="text-xs font-medium text-muted-foreground">Admin</span>
        </Link>

        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active =
              location === item.href ||
              (item.href !== "/admin" && location.startsWith(item.href));
            return (
              <Link key={item.href} href={item.href}>
                <span
                  onClick={() => setMobileOpen(false)}
                  className={cn(
                    "flex items-center gap-2.5 px-3 py-2.5 rounded-md text-sm font-medium transition-colors cursor-pointer",
                    active
                      ? "bg-primary/10 text-primary"
                      : "text-sidebar-foreground hover:text-sidebar-foreground hover:bg-sidebar-accent",
                  )}
                >
                  <Icon className="w-4 h-4" />
                  {item.label}
                </span>
              </Link>
            );
          })}
        </nav>

        <div className="p-3 border-t border-sidebar-border">
          <div className="flex items-center gap-2 px-2 py-1.5 mb-1">
            <div className="w-7 h-7 rounded-full bg-primary/10 border border-primary/20 flex items-center justify-center">
              <ShieldCheck className="w-3.5 h-3.5 text-primary" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-xs font-medium text-foreground truncate">
                {user?.username}
              </p>
              <p className="text-xs text-muted-foreground truncate">
                Super Admin
              </p>
            </div>
          </div>
          <button
            onClick={logout}
            className="w-full flex items-center gap-2 px-3 py-1.5 rounded text-xs text-destructive hover:bg-destructive/10 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign out
          </button>
        </div>
      </aside>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-30 md:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Main content */}
      <div className="flex-1 md:ml-60 min-w-0 flex flex-col">
        <header className="h-14 md:h-10 bg-sidebar border-b border-sidebar-border flex items-center px-4 gap-3 shrink-0">
          <button
            aria-label="Toggle navigation" onClick={() => setMobileOpen(!mobileOpen)}
            className="md:hidden text-foreground"
          >
            {mobileOpen ? (
              <X className="w-5 h-5" />
            ) : (
              <Menu className="w-5 h-5" />
            )}
          </button>
          <span className="md:hidden"><Brand className="text-lg" /></span>
          <ManilaClock />
        </header>
        <main className="flex-1 overflow-auto">{children}</main>
      </div>
    </div>
  );
}
