import { Switch, Route, Redirect, useLocation } from "wouter";
import { useEffect, useRef, lazy, Suspense } from "react";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { MotionProvider } from "@/contexts/MotionContext";
import { PageSkeleton } from "@/components/PageSkeleton";
import { QueryError } from "@/components/QueryError";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { CabinetFrame } from "@/components/CabinetFrame";
import { usePermissions } from "@/hooks/use-permissions";
import { useLiveUpdates } from "@/hooks/use-live-updates";
import { isDemo } from "@/demo/demo-mode";
import { HumanCheck } from "@/components/HumanCheck";
import { useToast } from "@/hooks/use-toast";
import { flushUploads, useQueuedUploads } from "@/lib/upload-queue";
import { sendQueued } from "@/lib/photo-upload";
import { api } from "@shared/routes";

// Eager-loaded: Login + Dashboard + 404 — самые частые точки входа.
// 90% сессий — это воркер открыл /dashboard и работает там.
import Dashboard from "@/pages/Dashboard";
import Login from "@/pages/Login";
import NotFound from "@/pages/not-found";

// Lazy: всё остальное. Admin-страницы (AdminUsers, ApiKeys, Integrations,
// Verification, Invitations, CompanySettings) воркер никогда не
// открывает; Create/Edit формы тоже только админ/руководитель.
// Help/Instructions — open редко. Register* — раз за всю карьеру.
// Сокращает main-bundle для воркеров на ~30-40% (см. dist size после
// build'а). Сетевая задержка при первом открытии <100ms на 4G —
// покрыта общим PageSkeleton до загрузки страницы.
const Register = lazy(() => import("@/pages/Register"));
const RegisterCompany = lazy(() => import("@/pages/RegisterCompany"));
const RegisterUser = lazy(() => import("@/pages/RegisterUser"));
const Instructions = lazy(() => import("@/pages/Instructions"));
const Help = lazy(() => import("@/pages/Help"));
const CreateTask = lazy(() => import("@/pages/CreateTask"));
const EditTask = lazy(() => import("@/pages/EditTask"));
const AdminUsers = lazy(() => import("@/pages/AdminUsers"));
const CompanySettings = lazy(() => import("@/pages/CompanySettings"));
const ApiKeysPage = lazy(() => import("@/pages/ApiKeys"));
const IntegrationsPage = lazy(() => import("@/pages/Integrations"));
const VerificationPage = lazy(() => import("@/pages/Verification"));
const Invitations = lazy(() => import("@/pages/Invitations"));
const AdminBanners = lazy(() => import("@/pages/AdminBanners"));
const JoinByInvite = lazy(() => import("@/pages/JoinByInvite"));
const QuickLogin = lazy(() => import("@/pages/QuickLogin"));
const LoginByQr = lazy(() => import("@/pages/LoginByQr"));
const QuickLoginPrint = lazy(() => import("@/pages/QuickLoginPrint"));
const Account = lazy(() => import("@/pages/Account"));
const Reports = lazy(() => import("@/pages/Reports"));
const RootCompanies = lazy(() => import("@/pages/RootCompanies"));
const Billing = lazy(() => import("@/pages/Billing"));
const DemoBar = lazy(() => import("@/demo/DemoBar").then((m) => ({ default: m.DemoBar })));

/** Пока человек в кабинете — живые обновления задач (SSE). В демо сервера нет. */
function LiveUpdates() {
  const { user } = useAuth();
  useLiveUpdates(!!user && !isDemo());
  return null;
}

/** Фото, отложенные без сети, уходят сами: сеть появилась, вход, раз в 30 с. */
function UploadQueueRunner() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const { toast } = useToast();
  const waiting = useQueuedUploads().length > 0;
  useEffect(() => {
    if (!user) return;
    let alive = true;
    const run = async () => {
      const r = await flushUploads(sendQueued);
      if (!alive || (r.sent === 0 && r.dropped === 0)) return;
      void qc.invalidateQueries({ queryKey: [api.tasks.list.path] });
      if (r.sent > 0) toast({ title: r.sent === 1 ? "Фото отправлено" : `Отправлено фото: ${r.sent}` });
      if (r.dropped > 0) {
        toast({ title: "Часть фото не принята", description: "Задачу изменили или удалили, пока не было сети", variant: "destructive" });
      }
    };
    void run();
    window.addEventListener("online", run);
    const timer = waiting ? window.setInterval(run, 30_000) : undefined;
    return () => {
      alive = false;
      window.removeEventListener("online", run);
      window.clearInterval(timer);
    };
  }, [user, waiting, qc, toast]);
  return null;
}

/** Текст ошибки сессии по коду: по нему видно, сеть это, лимит или сервер. */
function sessionErrorText(status: number | null): string {
  if (status === 429) return "Слишком много запросов с вашего адреса. Подождите несколько минут и повторите.";
  if (status && status >= 500) return `Сервер ответил ошибкой (код ${status}). Повторите загрузку через минуту.`;
  if (status && status >= 400) return `Не удалось проверить вход (код ${status}). Повторите загрузку.`;
  return "Не удалось связаться с сервером. Проверьте интернет и повторите загрузку.";
}

function SessionReady({ children }: { children: React.ReactNode }) {
  const { user, isLoading, isError, errorStatus, retry } = useAuth();
  // Ошибка на весь экран — только если сессию ещё ни разу не получили.
  // Сбой фонового перезапроса (возврат во вкладку, деплой с 502) не
  // должен размонтировать открытую форму вместе с введённым телефоном.
  const sessionLoadedOnce = (useQueryClient().getQueryState(["auth", "me"])?.dataUpdatedAt ?? 0) > 0;
  if (isError && !user && !sessionLoadedOnce) return <div className="page-container py-12"><QueryError onRetry={retry} message={sessionErrorText(errorStatus)} /></div>;
  return isLoading ? <PageSkeleton /> : children;
}

// Disable browser's automatic scroll restoration
if ('scrollRestoration' in history) {
  history.scrollRestoration = 'manual';
}

// Component to reset scroll on route change
function ScrollToTop() {
  const [location] = useLocation();
  const prevLocation = useRef(location);

  useEffect(() => {
    // Skip if location hasn't changed
    if (prevLocation.current === location) return;
    prevLocation.current = location;

    // Scroll the #root container (our main scroll container)
    const root = document.getElementById('root');
    if (root) {
      root.scrollTop = 0;
    }
  }, [location]);

  return null;
}

/** Старые /workers/*: кто добавляет сотрудников — в «Сотрудники», остальным — к задачам. */
function LegacyWorkersRedirect({ add = false }: { add?: boolean }) {
  const { isAdmin, canManageUsers } = usePermissions();
  return <Redirect to={isAdmin || canManageUsers ? (add ? "/admin/users?add=1" : "/admin/users") : "/dashboard"} replace />;
}

function Router() {
  const [location] = useLocation();

  return (
    <>
      <ScrollToTop />
      <CabinetFrame>
      <div key={location} className="route-shell">
        <Suspense fallback={<PageSkeleton />}>
          <SessionReady>
          <Switch>
            <Route path="/" component={Login} />
            <Route path="/login" component={Login} />
            {/* Личный QR входа сотрудника (shared/user-login-link.ts) */}
            <Route path="/login/qr/:token" component={LoginByQr} />
            <Route path="/account" component={Account} />
            <Route path="/reports" component={Reports} />
            <Route path="/register" component={Register} />
            <Route path="/register/company" component={RegisterCompany} />
            <Route path="/register/user" component={RegisterUser} />
            <Route path="/instructions" component={Instructions} />
            <Route path="/help" component={Help} />
            <Route path="/dashboard" component={Dashboard} />
            <Route path="/admin/users" component={AdminUsers} />
            <Route path="/admin/settings" component={CompanySettings} />
            <Route path="/admin/api-keys" component={ApiKeysPage} />
            <Route path="/admin/integrations" component={IntegrationsPage} />
            <Route path="/admin/verification" component={VerificationPage} />
            <Route path="/admin/invitations" component={Invitations} />
            <Route path="/admin/quick-login" component={QuickLoginPrint} />
            <Route path="/admin/banners" component={AdminBanners} />
            <Route path="/admin/companies" component={RootCompanies} />
            <Route path="/admin/billing" component={Billing} />
            {/* SuccessURL и FailURL магазина в Робокассе */}
            <Route path="/billing/success" component={Billing} />
            <Route path="/billing/fail" component={Billing} />
            <Route path="/join/:token" component={JoinByInvite} />
            <Route path="/quick-login/:token" component={QuickLogin} />
            <Route path="/tasks/new" component={CreateTask} />
            <Route path="/tasks/:id/edit" component={EditTask} />
            {/* Старые адреса: сотрудники живут в «Сотрудниках» (вход по телефону и
                PIN). Адреса остаются — на них ведут ссылки приложений. */}
            <Route path="/workers/new">{() => <LegacyWorkersRedirect add />}</Route>
            <Route path="/workers/:id/edit">{() => <LegacyWorkersRedirect />}</Route>
            <Route component={NotFound} />
          </Switch>
          </SessionReady>
        </Suspense>
      </div>
      </CabinetFrame>
    </>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <MotionProvider>
          <QueryClientProvider client={queryClient}>
            <AuthProvider>
              <TooltipProvider>
                <Toaster />
                {isDemo() && (
                  <Suspense fallback={null}>
                    <DemoBar />
                  </Suspense>
                )}
                <LiveUpdates />
                <UploadQueueRunner />
                {!isDemo() && <HumanCheck />}
                <Router />
              </TooltipProvider>
            </AuthProvider>
          </QueryClientProvider>
        </MotionProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
