import { lazy, Suspense, Component, type ReactNode } from "react";
import { can, type Permission } from "@workspace/api-zod/permissions";
import { Switch, Route, Router as WouterRouter, Redirect } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
import { LanguageProvider } from "@/hooks/useLang";
import Layout from "@/components/Layout";
import AdminLayout from "@/components/AdminLayout";

import "./studio.css";

const LoginPage = lazy(() => import("@/pages/login"));
const DashboardPage = lazy(() => import("@/pages/dashboard"));
const TasksPage = lazy(() => import("@/pages/tasks"));
const Studio = lazy(() => import("@/pages/studio"));
const TaskDetailPage = lazy(() => import("@/pages/task-detail"));
const RecordsPage = lazy(() => import("@/pages/records"));
const BillingPage = lazy(() => import("@/pages/billing"));
const StatsPage = lazy(() => import("@/pages/stats"));
const WorkspacesPage = lazy(() => import("@/pages/workspaces"));
const NotFound = lazy(() => import("@/pages/not-found"));
const AdminDashboard = lazy(() => import("@/pages/admin/admin-dashboard"));
const AdminClients = lazy(() => import("@/pages/admin/admin-clients"));
const AdminClientDetail = lazy(
  () => import("@/pages/admin/admin-client-detail"),
);
const AdminChannels = lazy(() => import("@/pages/admin/admin-channels"));
const AdminLogs = lazy(() => import("@/pages/admin/admin-logs"));
const AdminReconciliation = lazy(() => import("@/pages/admin/reconciliation"));
const GatewayIps = lazy(() => import("@/pages/admin/gateway-ips"));
const AdminSettings = lazy(() => import("@/pages/admin/admin-settings"));
const ApiDocs = lazy(() => import("@/pages/api-docs"));
const AdminApiDocs = lazy(() => import("@/pages/admin/api-docs"));
const IntegrationPage = lazy(() => import("@/pages/integration"));
const AdminApplications = lazy(() =>
  import("@/pages/integration").then((m) => ({ default: m.AdminApplications })),
);

class PageBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="min-h-screen flex flex-col items-center justify-center gap-3 p-6 text-center">
        <h1 className="font-semibold">This page could not load</h1>
        <p className="text-sm text-muted-foreground">
          Reload to get the latest version. Check message records before
          resubmitting a send.
        </p>
        <button
          className="rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground"
          onClick={() => window.location.reload()}
        >
          Reload portal
        </button>
      </main>
    );
  }
}
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
    },
  },
});

function Spinner() {
  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <div className="w-6 h-6 border-2 border-primary border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

function ProtectedRoute({
  component: Component,
  permission,
}: {
  component: React.ComponentType;
  permission?: Permission;
}) {
  const { user, isLoading } = useAuth();
  if (isLoading) return <Spinner />;
  if (!user) return <Redirect to="/login" />;
  if (user.role === "admin") return <Redirect to="/admin" />;
  if (permission && !can(user, permission)) return <Redirect to="/" />;
  return (
    <Layout>
      <Component />
    </Layout>
  );
}

function AdminRoute({
  component: Component,
}: {
  component: React.ComponentType;
}) {
  const { user, isLoading } = useAuth();
  if (isLoading) return <Spinner />;
  if (!user) return <Redirect to="/login" />;
  if (user.role !== "admin") return <Redirect to="/" />;
  return (
    <AdminLayout>
      <Component />
    </AdminLayout>
  );
}

function AuthRoute({
  component: Component,
}: {
  component: React.ComponentType;
}) {
  const { user, isLoading } = useAuth();
  if (isLoading) return <Spinner />;
  if (user) return <Redirect to={user.role === "admin" ? "/admin" : "/"} />;
  return <Component />;
}

function Router() {
  return (
    <Switch>
      <Route
        path="/login"
        component={() => <AuthRoute component={LoginPage} />}
      />
      {/* Admin routes */}
      <Route
        path="/admin/api-docs"
        component={() => <AdminRoute component={AdminApiDocs} />}
      />
      <Route
        path="/admin/applications"
        component={() => <AdminRoute component={AdminApplications} />}
      />
      <Route
        path="/admin"
        component={() => <AdminRoute component={AdminDashboard} />}
      />
      <Route
        path="/admin/clients"
        component={() => <AdminRoute component={AdminClients} />}
      />
      <Route
        path="/admin/clients/:id"
        component={() => <AdminRoute component={AdminClientDetail} />}
      />
      <Route
        path="/admin/channels"
        component={() => <AdminRoute component={AdminChannels} />}
      />
      <Route
        path="/admin/reconciliation"
        component={() => <AdminRoute component={AdminReconciliation} />}
      />
      <Route
        path="/admin/logs"
        component={() => <AdminRoute component={AdminLogs} />}
      />
      <Route
        path="/admin/gateway-ips"
        component={() => <AdminRoute component={GatewayIps} />}
      />
      <Route
        path="/admin/settings"
        component={() => <AdminRoute component={AdminSettings} />}
      />
      <Route
        path="/admin/studio/:page"
        component={() => <AdminRoute component={Studio} />}
      />
      <Route
        path="/admin/clients/:client/studio/:page"
        component={() => <AdminRoute component={Studio} />}
      />
      {/* Client routes */}
      <Route
        path="/api-docs"
        component={() => <ProtectedRoute component={ApiDocs} />}
      />
      <Route
        path="/studio/:page"
        component={() => <ProtectedRoute component={Studio} />}
      />
      <Route
        path="/"
        component={() => <ProtectedRoute component={DashboardPage} />}
      />
      <Route
        path="/integration"
        component={() => (
          <ProtectedRoute
            permission="accessApiCredentials"
            component={IntegrationPage}
          />
        )}
      />
      <Route
        path="/overview"
        component={() => <ProtectedRoute component={DashboardPage} />}
      />
      <Route
        path="/workspaces"
        component={() => <ProtectedRoute component={WorkspacesPage} />}
      />
      <Route
        path="/tasks/new"
        component={() => (
          <ProtectedRoute permission="sendSms" component={Studio} />
        )}
      />
      <Route
        path="/tasks/:id"
        component={() => <ProtectedRoute component={TaskDetailPage} />}
      />
      <Route
        path="/tasks"
        component={() => <ProtectedRoute component={TasksPage} />}
      />
      <Route
        path="/records"
        component={() => (
          <ProtectedRoute
            component={RecordsPage}
            permission="viewDeliveryReports"
          />
        )}
      />
      <Route
        path="/billing"
        component={() => <ProtectedRoute component={BillingPage} />}
      />
      <Route
        path="/stats"
        component={() => (
          <ProtectedRoute
            component={StatsPage}
            permission="viewDeliveryReports"
          />
        )}
      />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <LanguageProvider>
          <TooltipProvider>
            <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
              <PageBoundary>
                <Suspense fallback={<Spinner />}>
                  <Router />
                </Suspense>
              </PageBoundary>
            </WouterRouter>
            <Toaster />
          </TooltipProvider>
        </LanguageProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;
