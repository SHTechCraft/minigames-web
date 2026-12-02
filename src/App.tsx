import { useEffect, useState } from "react";
import { api, commonError, useApi } from "./api.ts";
import Account, { type AccountSession } from "./components/Account.tsx";
import DraftReviewSheet from "./components/DraftReviewSheet.tsx";
import { Alert, Button, Dialog, cn } from "./components/ui/index.tsx";
import {
  BrandMark,
  FileCodeIcon,
  LoaderIcon,
  LogOutIcon,
  MoonIcon,
  PackageIcon,
  RefreshIcon,
  ServerIcon,
  SunIcon,
  UserIcon,
} from "./components/ui/icons.tsx";
import ServersPage from "./pages/ServersPage.tsx";
import CatalogPage from "./pages/CatalogPage.tsx";
import ChangesPage from "./pages/ChangesPage.tsx";
import { useDraft } from "./store/draft.ts";
import type { Snapshot } from "./contracts.ts";

const pages = [
  { path: "/", label: "子服", icon: ServerIcon, component: ServersPage },
  { path: "/catalog", label: "资源库", icon: PackageIcon, component: CatalogPage },
  { path: "/changes", label: "变更", icon: FileCodeIcon, component: undefined },
];

function useLocation() {
  const [path, setPath] = useState(() => location.pathname + location.search);
  useEffect(() => {
    const update = () => setPath(location.pathname + location.search);
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);
  return {
    url: new URL(path, location.origin),
    navigate(next: string) {
      history.pushState(null, "", next);
      setPath(next);
      window.scrollTo(0, 0);
    },
  };
}

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const apply = (next: boolean) => {
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("shtc:theme", next ? "dark" : "light");
  };
  return (
    <div role="group" aria-label="主题切换" className="grid grid-cols-2 rounded-lg border border-border bg-muted/70 p-0.5">
      <button
        type="button"
        aria-pressed={!dark}
        onClick={() => apply(false)}
        className={cn(
          "inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-all",
          !dark ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <SunIcon className="size-3.5" />
        <span>浅色</span>
      </button>
      <button
        type="button"
        aria-pressed={dark}
        onClick={() => apply(true)}
        className={cn(
          "inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-medium transition-all",
          dark ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
        )}
      >
        <MoonIcon className="size-3.5" />
        <span>深色</span>
      </button>
    </div>
  );
}

function Workspace({
  snapshot,
  accountId,
  permissions,
  url,
  navigate,
  refresh,
}: {
  snapshot: Snapshot;
  accountId: string;
  permissions: AccountSession["permissions"];
  url: URL;
  navigate: (path: string) => void;
  refresh: () => void;
}) {
  const draft = useDraft(snapshot, accountId);
  const size = Object.keys(draft.changes).length;
  const [modal, setModal] = useState<"review" | "discard">();
  const current = pages.find((page) => page.path === url.pathname) ?? pages[0];
  const View = current.component;

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-border bg-background/85 px-5 py-2.5 backdrop-blur-md lg:px-8">
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 py-1 font-mono text-xs text-muted-foreground"
            title={snapshot.revision}
          >
            <FileCodeIcon className="size-3.5 text-foreground" />
            <span>版本 {snapshot.revision.slice(0, 8)}</span>
          </div>
          <Button variant="ghost" size="sm" disabled={size > 0} onClick={refresh}>
            <RefreshIcon className="size-3.5" />
            <span>刷新基准</span>
          </Button>
        </div>

        {permissions.canEdit && size > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-foreground/20 bg-surface px-2.5 py-1">
            <span className="inline-flex items-center gap-1.5 px-1 text-xs font-medium text-foreground">
              <span className="size-1.5 rounded-full bg-foreground animate-pulse" />
              <span>{size} 处未提交改动</span>
            </span>
            <Button variant="ghost" size="xs" onClick={() => setModal("discard")}>放弃</Button>
            <Button variant="solid" size="xs" onClick={() => setModal("review")}>审阅并提交</Button>
          </div>
        )}
      </header>

      {draft.storageError && (
        <div className="px-5 pt-4 lg:px-8">
          <Alert tone="danger">{draft.storageError}</Alert>
        </div>
      )}

      <div className="flex-1 p-5 lg:p-8">
        {View ? <View draft={draft} canEdit={permissions.canEdit} canApprove={permissions.canApprove} navigate={navigate} search={url.searchParams} />
          : <ChangesPage revision={snapshot.revision} canEdit={permissions.canEdit} canApprove={permissions.canApprove} navigate={navigate} search={url.searchParams} refresh={size === 0 ? refresh : undefined} />}
      </div>

      {modal === "review" && (
        <DraftReviewSheet
          draft={draft}
          close={() => setModal(undefined)}
          submitted={(id) => {
            draft.discard();
            setModal(undefined);
            navigate("/changes?change=" + id);
          }}
        />
      )}
      {modal === "discard" && (
        <Dialog
          title="放弃草稿改动"
          description="放弃后所有未提交的本地修改将被清空，恢复到当前配置版本。"
          size="sm"
          onClose={() => setModal(undefined)}
        >
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={() => setModal(undefined)}>
              继续编辑
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                draft.discard();
                setModal(undefined);
              }}
            >
              放弃 {size} 处改动
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

export default function App() {
  const { url, navigate } = useLocation();
  const session = useApi<AccountSession>("/api/session");
  const account = session.data;
  const canView = Boolean(account?.login && account.permissions.canView);
  const accountPage = url.pathname === "/account";
  const snapshot = useApi<Snapshot>(canView && !accountPage ? "/api/snapshot" : undefined);
  const [logoutError, setLogoutError] = useState("");
  const currentPage = pages.find((page) => page.path === url.pathname) ?? pages[0];
  const displayName = account?.githubLogin ?? account?.login ?? "";

  const go = (path: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      navigate(path);
    }
  };

  return (
    <div className="grid min-h-dvh min-w-0 bg-background lg:grid-cols-[228px_minmax(0,1fr)]">
      <aside className="flex flex-col gap-5 border-b border-sidebar-border bg-sidebar px-4 py-4 lg:sticky lg:top-0 lg:h-dvh lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between gap-2 px-1">
          <a href="/" onClick={go("/")} className="flex items-center gap-2.5 no-underline">
            <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-xs">
              <BrandMark className="size-4" />
            </span>
            <span className="grid leading-tight">
              <span className="text-sm font-semibold tracking-tight text-foreground">SHTechCraft</span>
              <span className="font-mono text-[10px] tracking-wider text-muted-foreground uppercase">Console</span>
            </span>
          </a>
        </div>

        {canView && (
          <nav aria-label="主导航" className="flex flex-wrap gap-1 lg:grid lg:gap-1">
            {pages.map((page) => {
              const active = !accountPage && page.path === currentPage.path;
              const Icon = page.icon;
              return (
                <a
                  key={page.path}
                  href={page.path}
                  aria-current={active ? "page" : undefined}
                  onClick={go(page.path)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium no-underline transition-all",
                    active
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                  )}
                >
                  <Icon className="size-4" />
                  <span>{page.label}</span>
                </a>
              );
            })}
          </nav>
        )}

        <div className="mt-auto grid gap-3 pt-4 lg:border-t lg:border-sidebar-border">
          <ThemeToggle />
          {account?.login && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-background p-2">
              <a
                href="/account"
                onClick={go("/account")}
                title="账号与权限"
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 no-underline transition-colors hover:text-foreground",
                  accountPage ? "text-foreground" : "text-muted-foreground",
                )}
              >
                <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground">
                  <UserIcon className="size-3.5" />
                </span>
                <code className="truncate text-xs font-medium text-foreground">{displayName}</code>
              </a>
              <Button
                variant="ghost"
                size="icon"
                aria-label="退出登录"
                title="退出登录"
                onClick={async () => {
                  try {
                    await api("/api/auth/logout", {});
                    sessionStorage.removeItem("shtc:draft");
                    location.assign("/");
                  } catch (cause) {
                    setLogoutError(commonError(cause));
                  }
                }}
              >
                <LogOutIcon className="size-3.5" />
              </Button>
            </div>
          )}
        </div>
      </aside>

      <main id="console-main" className="min-w-0">
        {logoutError && (
          <div className="p-4 lg:px-8">
            <Alert tone="danger">{logoutError}</Alert>
          </div>
        )}
        {canView && snapshot.data && !accountPage && account?.accountId ? (
          <Workspace
            key={account.accountId + ":" + snapshot.data.revision}
            accountId={account.accountId}
            permissions={account.permissions}
            snapshot={snapshot.data}
            url={url}
            navigate={navigate}
            refresh={snapshot.reload}
          />
        ) : canView && url.pathname === "/changes" && account ? (
          <div className="p-5 lg:p-8">
            <ChangesPage canEdit={account.permissions.canEdit} canApprove={account.permissions.canApprove} navigate={navigate} search={url.searchParams} refresh={snapshot.reload} />
          </div>
        ) : (
          <div className="mx-auto grid max-w-xl content-start gap-6 px-5 py-12 lg:py-20">
            <header className="space-y-1">
              <h1>{!account?.login ? "登录控制台" : accountPage || !canView ? "账号与权限" : currentPage.label}</h1>
              <p className="text-sm text-muted-foreground">
                {!account?.login
                  ? "使用已授权的账号登录以查看小游戏配置。"
                  : accountPage || !canView
                    ? "管理账号身份、游戏角色与控制台权限。"
                    : "正在读取最新配置版本。"}
              </p>
            </header>

            {(session.loading || snapshot.loading) && (
              <div role="status" className="flex items-center gap-2.5 rounded-xl border border-border bg-surface px-4 py-3 text-sm text-muted-foreground">
                <LoaderIcon className="size-4 text-foreground" />
                <span>{snapshot.loading ? "正在读取配置快照…" : "正在读取登录状态…"}</span>
              </div>
            )}

            {(session.error || snapshot.error) && (
              <div className="grid gap-3">
                <Alert tone="danger">{session.error ?? snapshot.error}</Alert>
                <div className="flex flex-wrap gap-2">
                  <Button variant="solid" onClick={canView ? snapshot.reload : session.reload}>
                    <RefreshIcon className="size-3.5" />
                    <span>重试</span>
                  </Button>
                  {snapshot.error && (
                    <Button variant="outline" onClick={() => navigate("/account")}>
                      账号与权限
                    </Button>
                  )}
                </div>
              </div>
            )}

            {(!canView || accountPage) && (
              <Account session={account} status={url.searchParams.get("auth")} reload={session.reload} />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
