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
  { path: "/", label: "子服", icon: ServerIcon },
  { path: "/catalog", label: "资源库", icon: PackageIcon },
  { path: "/changes", label: "变更", icon: FileCodeIcon },
] as const;

function useLocation() {
  const [path, setPath] = useState(() => location.pathname + location.search);
  useEffect(() => {
    const update = () => setPath(location.pathname + location.search);
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);
  return {
    url: new URL(path, location.origin),
    navigate(next: string, options?: { replace?: boolean }) {
      if (next === location.pathname + location.search) return;
      if (options?.replace) history.replaceState(null, "", next);
      else history.pushState(null, "", next);
      const samePage = new URL(next, location.origin).pathname === new URL(path, location.origin).pathname;
      setPath(next);
      if (!samePage) window.scrollTo(0, 0);
    },
  };
}

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={dark ? "切换到浅色" : "切换到深色"}
      title={dark ? "切换到浅色" : "切换到深色"}
      onClick={() => {
        const next = !dark;
        setDark(next);
        document.documentElement.classList.toggle("dark", next);
        try {
          localStorage.setItem("shtc:theme", next ? "dark" : "light");
        } catch {
          /* 主题偏好仅为便利 */
        }
      }}
    >
      {dark ? <SunIcon className="size-3.5" /> : <MoonIcon className="size-3.5" />}
    </Button>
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
  navigate: (path: string, options?: { replace?: boolean }) => void;
  refresh: () => void;
}) {
  const draft = useDraft(snapshot, accountId);
  const size = Object.keys(draft.changes).length;
  const [modal, setModal] = useState<"review" | "discard">();
  const props = { draft, canEdit: permissions.canEdit, canApprove: permissions.canApprove, navigate, search: url.searchParams };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-border bg-background/85 px-5 py-2.5 backdrop-blur-md lg:px-8">
        <div className="flex items-center gap-1.5">
          <span className="rounded-md border border-border bg-surface px-2.5 py-1 font-mono text-xs text-muted-foreground" title={snapshot.revision}>
            {snapshot.version ? `v${snapshot.version}` : "未发布"}
          </span>
          <Button variant="ghost" size="icon" aria-label="刷新配置" title="刷新配置（保留草稿）" onClick={refresh}>
            <RefreshIcon className="size-3.5" />
          </Button>
        </div>

        {permissions.canEdit && size > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
              <span className="size-1.5 rounded-full bg-foreground" />
              {size} 处改动
              {draft.errors.length > 0 && (
                <span className="text-muted-foreground" title={draft.errors.join("\n")}>
                  · {draft.errors.length} 个问题
                </span>
              )}
            </span>
            <Button variant="ghost" size="xs" onClick={() => setModal("discard")}>
              放弃
            </Button>
            <Button variant="solid" size="xs" onClick={() => setModal("review")}>
              审阅提交
            </Button>
          </div>
        )}
      </header>

      {(draft.storageError || draft.conflicts.length > 0) && (
        <div className="grid gap-2 px-5 pt-4 lg:px-8">
          {draft.storageError && <Alert tone="danger">{draft.storageError}</Alert>}
          {draft.conflicts.length > 0 && (
            <Alert tone="danger">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <span>
                  配置已被更新，以下文件的草稿改动已丢弃：
                  <span className="font-mono">{draft.conflicts.join("、")}</span>
                </span>
                <button type="button" className="underline" onClick={draft.dismissConflicts}>
                  知道了
                </button>
              </div>
            </Alert>
          )}
        </div>
      )}

      <div className="flex-1 p-5 lg:p-8">
        {url.pathname === "/catalog" ? (
          <CatalogPage {...props} />
        ) : url.pathname === "/changes" ? (
          <ChangesPage
            revision={snapshot.revision}
            canEdit={permissions.canEdit}
            canApprove={permissions.canApprove}
            navigate={navigate}
            search={url.searchParams}
            refresh={refresh}
          />
        ) : (
          <ServersPage {...props} />
        )}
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
        <Dialog title={`放弃 ${size} 处改动？`} size="sm" onClose={() => setModal(undefined)}>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setModal(undefined)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                draft.discard();
                setModal(undefined);
              }}
            >
              放弃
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
  const displayName = account?.muaNickname ?? account?.githubLogin ?? account?.login ?? "";

  const go = (path: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      navigate(path);
    }
  };

  const busy = session.loading || snapshot.loading;
  const failure = session.error ?? snapshot.error;

  return (
    <div className="grid min-h-dvh min-w-0 bg-background lg:grid-cols-[208px_minmax(0,1fr)]">
      <aside className="flex flex-col gap-4 border-b border-sidebar-border bg-sidebar px-3 py-3 lg:sticky lg:top-0 lg:h-dvh lg:gap-5 lg:border-r lg:border-b-0 lg:py-4">
        <div className="flex items-center justify-between gap-2 px-1">
          <a href="/" onClick={go("/")} className="flex items-center gap-2.5 no-underline">
            <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground shadow-xs">
              <BrandMark className="size-4" />
            </span>
            <span className="text-sm font-semibold tracking-tight text-foreground">SHTechCraft</span>
          </a>
          <div className="lg:hidden">
            <ThemeToggle />
          </div>
        </div>

        {canView && (
          <nav aria-label="主导航" className="flex flex-wrap gap-1 lg:grid">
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
                    "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium no-underline transition-colors",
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

        <div className="mt-auto hidden items-center gap-1 border-t border-sidebar-border pt-3 lg:flex">
          {account?.login ? (
            <a
              href="/account"
              onClick={go("/account")}
              title="账号与权限"
              aria-current={accountPage ? "page" : undefined}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 no-underline transition-colors hover:bg-sidebar-accent",
                accountPage ? "bg-sidebar-accent text-foreground" : "text-muted-foreground",
              )}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground">
                <UserIcon className="size-3.5" />
              </span>
              <span className="truncate text-xs font-medium text-foreground">{displayName}</span>
            </a>
          ) : (
            <span className="flex-1" />
          )}
          <ThemeToggle />
          {account?.login && <LogoutButton onError={setLogoutError} />}
        </div>
        {account?.login && (
          <div className="flex items-center gap-1 lg:hidden">
            <a href="/account" onClick={go("/account")} className="truncate px-1 text-xs text-muted-foreground no-underline">
              {displayName}
            </a>
            <LogoutButton onError={setLogoutError} />
          </div>
        )}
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
        ) : canView && url.pathname === "/changes" && account && snapshot.error ? (
          <div className="p-5 lg:p-8">
            <ChangesPage
              canEdit={account.permissions.canEdit}
              canApprove={account.permissions.canApprove}
              navigate={navigate}
              search={url.searchParams}
              refresh={snapshot.reload}
            />
          </div>
        ) : (
          <div className="mx-auto grid max-w-xl content-start gap-5 px-5 py-12 lg:py-20">
            {account?.login && (accountPage || !canView) && <h1>账号</h1>}

            {busy && (
              <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                <LoaderIcon className="size-4" />
              </div>
            )}

            {failure && !busy && (
              <div className="grid gap-3">
                <Alert tone="danger">{failure}</Alert>
                <div className="flex flex-wrap gap-2">
                  <Button variant="solid" size="sm" onClick={session.error ? session.reload : snapshot.reload}>
                    <RefreshIcon className="size-3.5" />
                    <span>重试</span>
                  </Button>
                  {snapshot.error && (
                    <Button variant="outline" size="sm" onClick={() => navigate("/changes")}>
                      查看变更
                    </Button>
                  )}
                </div>
              </div>
            )}

            {(!canView || accountPage) && !session.loading && (
              <>
                {account?.login && !canView && (
                  <Alert tone="neutral">{account.muaLinked ? "尚未获得控制台权限，请联系管理员" : "绑定 MUA 后由管理员授权"}</Alert>
                )}
                <Account session={account} status={url.searchParams.get("auth")} reload={session.reload} />
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}

function LogoutButton({ onError }: { onError: (message: string) => void }) {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="退出登录"
      title="退出登录"
      onClick={async () => {
        try {
          await api("/api/auth/logout", {});
          try {
            sessionStorage.removeItem("shtc:draft");
          } catch {
            /* 无需处理 */
          }
          location.assign("/");
        } catch (cause) {
          onError(commonError(cause));
        }
      }}
    >
      <LogOutIcon className="size-3.5" />
    </Button>
  );
}
