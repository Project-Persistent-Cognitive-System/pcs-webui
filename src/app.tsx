import { Breadcrumbs, Button, Drawer, Modal, Tabs, Toast, toast } from "@heroui/react";
import { Activity, lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Menu, Moon, Sun } from "lucide-react";
import { ApiError, api, authStatusSchema, healthSchema, isPrincipal, runtimeSchema, stateSchema } from "./contracts";
import { useTelemetry } from "./telemetry";
import { Overview } from "./observations";
import { AuthPanel, Settings } from "./settings";
import { StreamBadge } from "./presentation";
import { DesktopDock, WorkspaceNav, routes } from "./workspace-navigation";
import { navigate, paths, useWorkspacePath, useWorkspaceSearch } from "./routing";

const Usage = lazy(() => import("./usage").then((module) => ({ default: module.Usage })));
const AgencyReview = lazy(() => import("./agency-review").then(module => ({ default: module.AgencyReview })));
const Telemetry = lazy(() => import("./trace-workbench").then((module) => ({ default: module.Telemetry })));
const Plugins = lazy(() => import("./plugins").then((module) => ({ default: module.Plugins })));
const Configuration = lazy(() => import("./configuration").then((module) => ({ default: module.Configuration })));
const Memory = lazy(() => import("./memory").then((module) => ({ default: module.Memory })));
const Arenas = lazy(() => import("./controls").then((module) => ({ default: module.Arenas })));

type Theme = "light" | "dark";

function storedTheme(): Theme {
  const current = history.state?.pcsTheme;
  if (current === "dark" || current === "light") return current;
  try { return localStorage.getItem("pcs-theme") === "dark" ? "dark" : "light"; }
  catch { return "light"; }
}

export default function App() {
  const path = useWorkspacePath();
  const search = useWorkspaceSearch();
  const settings = path === paths.settings;
  const page = settings ? "telemetry" : routes.find(route => paths[route.id] === path)?.id ?? "overview";
  const [theme, setTheme] = useState(storedTheme);
  const [session, setSession] = useState({ token: "", epoch: 0, expires: 0 });
  const { token, epoch, expires } = session;
  const client = useQueryClient();

  useEffect(() => {
    // Retire the previous theme-only key when an existing installation is opened.
    try { localStorage.removeItem("pcs-theme"); } catch { /* Browser storage can be disabled. */ }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.classList.toggle("dark", theme === "dark");
    history.replaceState({ ...history.state, pcsTheme: theme }, "");
  }, [theme, path]);

  function toggleTheme() { setTheme((previous) => previous === "light" ? "dark" : "light"); }

  const changeToken = useCallback((next: string, lifetimeSeconds?: number) => {
    if (next === token) return;
    for (const domain of ["state", "config-bundle", "memory", "plugins", "billing", "telemetry", "traces"]) client.removeQueries({ queryKey: ["pcs", domain] });
    setSession((previous) => ({ token: next, epoch: previous.epoch + 1,
      expires: lifetimeSeconds === undefined ? 0 : Date.now() + lifetimeSeconds * 1000 }));
  }, [client, token]);

  const info = useQuery({
    queryKey: ["webui", "runtime"],
    queryFn: ({ signal }) => api("/_webui/runtime", { schema: runtimeSchema, signal }),
  });
  const health = useQuery({
    queryKey: ["pcs", "health"],
    queryFn: ({ signal }) => api("/health", { schema: healthSchema, signal }),
    refetchInterval: 4500,
  });
  const snapshot = useQuery({
    queryKey: ["pcs", "state", epoch],
    queryFn: ({ signal }) => api("/state", { schema: stateSchema, token, signal }),
    refetchInterval: 3500,
  });
  const authQuery = useQuery({
    queryKey: ["pcs", "auth-status", epoch],
    queryFn: async ({ signal }) => {
      try { return await api("/auth/status", { schema: authStatusSchema, token, signal }); }
      catch (error) {
        if (error instanceof ApiError && error.status === 404) return { mode: "legacy" as const, bound: false, authenticated: false };
        throw error;
      }
    },
    retry: false,
    refetchInterval: 3500,
  });
  const authStatus = authQuery.data;
  const refresh = useCallback(() => {
    void client.invalidateQueries({ queryKey: ["pcs", "state"] });
    void client.invalidateQueries({ queryKey: ["pcs", "health"] });
    void client.invalidateQueries({ queryKey: ["pcs", "auth-status"] });
  }, [client]);
  const online = health.isSuccess;
  const expired = Boolean(token && authStatus?.mode === "totp" && !authStatus.authenticated);
  const currentState = snapshot.isSuccess && online && !expired ? snapshot.data : undefined;
  const principal = isPrincipal(currentState) ? currentState : undefined;
  const reviewing = Boolean(principal) && search.get("view") === "agency";
  const telemetry = useTelemetry(principal ? token : "", Boolean(principal), epoch, refresh);
  const mock = info.data?.mode === "mock";
  const [draftScope, setDraftScope] = useState("");
  const [pluginDraftScope, setPluginDraftScope] = useState("");
  const pluginDirty = Boolean(principal) && pluginDraftScope === telemetry.scope;
  const trackPluginDraft = useCallback((dirty: boolean) => {
    setPluginDraftScope(dirty ? telemetry.scope : "");
  }, [telemetry.scope]);
  const hasDraft = Boolean(principal) && draftScope === telemetry.scope;
  const trackDraft = useCallback((dirty: boolean) => {
    setDraftScope(dirty ? telemetry.scope : "");
  }, [telemetry.scope]);
  useEffect(() => {
    if (!hasDraft && !pluginDirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDraft, pluginDirty]);
  const title = settings ? "系统设置" : routes.find((item) => item.id === page)?.name ?? "运行概览";

  useEffect(() => { document.title = title + " · PCS"; }, [title]);

  const [drawer, setDrawer] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const prompted = useRef(false);
  useEffect(() => {
    if (!prompted.current && authStatus?.mode === "totp" && !authStatus.bound && !authStatus.authenticated) {
      prompted.current = true;
      setAuthOpen(true);
    }
  }, [authStatus]);
  useEffect(() => {
    if (expired) changeToken("");
    else if (expires) {
      const deadline = setTimeout(() => changeToken(""), Math.max(0, expires - Date.now()));
      return () => clearTimeout(deadline);
    }
  }, [expires, expired, changeToken]);
  const authorization = { status: authStatus, sessionToken: token, authorized: Boolean(principal),
    online, validated: snapshot.isSuccess, runtime: info.data, onSession: changeToken };
  const instance = principal?.runtime.display_name?.trim() || principal?.runtime.persona || "PCS 实例";
  const themeLabel = theme === "light" ? "切换夜间模式" : "切换浅色模式";
  return <div className="flex min-h-dvh bg-background text-foreground">
    <Toast.Provider placement="bottom end" />
    <DesktopDock page={page} instance={instance} online={online} />
    <Drawer.Backdrop isOpen={drawer} onOpenChange={setDrawer}><Drawer.Content placement="left"><Drawer.Dialog className="max-w-72">
      <Drawer.CloseTrigger /><Drawer.Header><Drawer.Heading>PCS 工作区</Drawer.Heading></Drawer.Header><Drawer.Body><WorkspaceNav page={page} onChoose={() => setDrawer(false)} /></Drawer.Body>
    </Drawer.Dialog></Drawer.Content></Drawer.Backdrop>
    <div className="min-w-0 flex-1">
      <header className="workspace-header sticky top-0 z-20 flex min-h-16 items-center justify-between gap-2 mx-auto w-full max-w-[1540px] bg-background/90 px-4 backdrop-blur-md sm:px-7 lg:px-8 xl:px-10">
        <div className="flex min-w-0 items-center gap-2"><Button className="lg:hidden" isIconOnly variant="ghost" aria-label="打开工作区导航" onPress={() => setDrawer(true)}><Menu /></Button>
          <span aria-hidden="true" className="toolbar-wordmark">PCS</span><Breadcrumbs><Breadcrumbs.Item href={paths.overview}>工作区</Breadcrumbs.Item><Breadcrumbs.Item>{title}</Breadcrumbs.Item></Breadcrumbs></div>
        <div className="flex items-center gap-2"><div className="connection-summary" aria-label="运行环境与连接">
          <span className="environment">{mock ? "Mock" : "PCS"}</span>
          <StreamBadge status={telemetry.status} /><span className="skip-count">跳帧 {telemetry.skipped}</span></div>
          <Button isIconOnly size="sm" variant="ghost" aria-label={themeLabel} onPress={toggleTheme}>{theme === "light" ? <Moon /> : <Sun />}</Button>
          <Button size="sm" variant={principal ? "secondary" : "primary"} onPress={() => setAuthOpen(true)}><KeyRound />{principal ? "已授权" : authStatus?.mode === "totp" ? (authStatus.bound ? "动态码登录" : "绑定验证器") : "令牌设置"}</Button></div>
      </header>
      <Modal.Backdrop isOpen={authOpen} onOpenChange={setAuthOpen}><Modal.Container><Modal.Dialog><Modal.CloseTrigger /><Modal.Header><Modal.Heading>
        {authStatus?.mode === "totp" && !authStatus.bound ? "访问授权 · 绑定验证器" : "访问授权"}
      </Modal.Heading></Modal.Header><Modal.Body>
        {authOpen && <AuthPanel {...authorization} onSession={(value, lifetime) => {
          changeToken(value, lifetime);
          setAuthOpen(false);
          const login = authStatus?.bound ? "已登录" : "验证器已绑定，已登录";
          toast.info(value ? (lifetime ? login : "已提交令牌") : "已退出授权");
        }} />}</Modal.Body></Modal.Dialog></Modal.Container></Modal.Backdrop>
      <main className="mx-auto flex w-full max-w-[1540px] min-w-0 flex-col gap-6 px-4 pt-3 pb-9 sm:px-7 lg:px-8 xl:px-10">
        {page === "telemetry" && <Tabs className="self-start" selectedKey={settings ? "settings" : reviewing ? "agency" : "events"}
          onSelectionChange={key => navigate(key === "settings" ? paths.settings : key === "agency" ? paths.telemetry + "?view=agency" : paths.telemetry)}>
          <Tabs.ListContainer><Tabs.List aria-label="遥测与设置分区">
            <Tabs.Tab id="events">实时遥测<Tabs.Indicator /></Tabs.Tab>
            {principal && <Tabs.Tab id="agency">行为回看<Tabs.Indicator /></Tabs.Tab>}
            <Tabs.Tab id="settings">系统设置<Tabs.Indicator /></Tabs.Tab>
          </Tabs.List></Tabs.ListContainer></Tabs>}
        {page === "overview" && <Overview token={token} mock={mock} key={telemetry.scope} snapshot={currentState} principal={principal} events={telemetry}
          online={online} onRefresh={refresh} updatedAt={snapshot.dataUpdatedAt} />}
        {page === "arenas" && <Suspense fallback={<p role="status">正在加载场域工作区…</p>}><Arenas onAuthorize={() => setAuthOpen(true)} key={telemetry.scope} principal={principal} token={token} events={telemetry} onRefresh={refresh} /></Suspense>}
        {(page === "configuration" || hasDraft) && <Activity mode={page === "configuration" ? "visible" : "hidden"}>
          <Suspense fallback={<p role="status">正在加载配置工作区…</p>}>
            <Configuration key={telemetry.scope} principal={principal} token={token} onRefresh={refresh} onDraftChange={trackDraft} />
          </Suspense>
        </Activity>}
        {page === "memory" && <Suspense fallback={<p role="status">正在加载记忆工作区…</p>}><Memory mock={mock} key={telemetry.scope} principal={principal} token={token} /></Suspense>}
        {(page === "plugins" || pluginDirty) && <Activity mode={page === "plugins" ? "visible" : "hidden"}><Suspense fallback={<p role="status">正在加载插件与动作…</p>}>
          <Plugins onDraftChange={trackPluginDraft} token={token} key={telemetry.scope} principal={principal} unavailable={!currentState} onRefresh={refresh} onAuthorize={() => setAuthOpen(true)} />
        </Suspense></Activity>}
        {page === "usage" && <Suspense fallback={<p role="status">正在加载用量管理…</p>}><Usage key={telemetry.scope} token={token} principal={principal} events={telemetry} /></Suspense>}
        {page === "telemetry" && !settings && <Suspense fallback={<p role="status">正在加载遥测工作台…</p>}>
          {reviewing && principal ? <AgencyReview key={telemetry.scope + search.toString()} token={token} principal={principal} telemetry={telemetry} params={search} /> :
            <Telemetry key={telemetry.scope} token={token} authorized={Boolean(principal)} telemetry={telemetry} />}
        </Suspense>}
        {page === "telemetry" && settings && <Settings auth={authorization} stream={telemetry} theme={theme} onTheme={toggleTheme} onAuthorize={() => setAuthOpen(true)} />}
      </main>
    </div>
  </div>;
}
