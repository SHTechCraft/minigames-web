import { useEffect, useState } from "react";
import { api, commonError, useApi } from "./api.ts";
import Account, { type AccountSession } from "./components/Account.tsx";
import ConflictResolverDialog from "./components/ConflictResolverDialog.tsx";
import DraftReviewSheet from "./components/DraftReviewSheet.tsx";
import { Alert, Button, Dialog, cn } from "./components/ui/index.tsx";
import {
  ActivityIcon,
  ChevronRightIcon,
  FileCodeIcon,
  GitPullRequestIcon,
  LoaderIcon,
  LogOutIcon,
  MoonIcon,
  PackageIcon,
  RefreshIcon,
  ServerIcon,
  SunIcon,
  TrophyIcon,
  UserIcon,
  UsersIcon,
} from "./components/ui/icons.tsx";
import CatalogPage from "./pages/CatalogPage.tsx";
import ChangesPage from "./pages/ChangesPage.tsx";
import RankingsPage, { rankingGames } from "./pages/RankingsPage.tsx";
import ServersPage from "./pages/ServersPage.tsx";
import StatusPage from "./pages/StatusPage.tsx";
import UsersPage from "./pages/UsersPage.tsx";
import { useDraft } from "./store/draft.ts";
import type { Snapshot } from "./contracts.ts";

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
  refreshing,
}: {
  snapshot: Snapshot;
  accountId: string;
  permissions: AccountSession["permissions"];
  url: URL;
  navigate: (path: string, options?: { replace?: boolean }) => void;
  refresh: () => void;
  refreshing: boolean;
}) {
  const draft = useDraft(snapshot, accountId);
  const size = Object.keys(draft.changes).length;
  const [modal, setModal] = useState<"review" | "discard" | "conflicts">();
  const props = { draft, canEdit: permissions.canEdit, canApprove: permissions.canApprove, navigate, search: url.searchParams };

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center justify-between gap-3 border-b border-border bg-background/85 px-5 py-2.5 backdrop-blur-md lg:px-8">
        <div className="flex items-center gap-1.5">
          <span className="rounded-md border border-border bg-surface px-2.5 py-1 font-mono text-xs text-muted-foreground">
            {snapshot.version ? `v${snapshot.version}` : "未发布"}
          </span>
          <Button variant="ghost" size="icon" aria-label="刷新配置" title="刷新配置（自动三方合并草稿）" onClick={refresh} disabled={refreshing}>
            <RefreshIcon className={cn("size-3.5", refreshing && "animate-[spin_0.8s_linear_infinite_reverse]")} />
          </Button>
        </div>

        {permissions.canEdit && size > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setModal("review")}
              title="点击查看所有已修改内容"
              className="inline-flex items-center gap-1.5 rounded-md border border-selected-border bg-selected px-2.5 py-1 text-xs font-medium text-selected-foreground transition-colors hover:opacity-90"
            >
              <FileCodeIcon className="size-3.5" />
              <span>{size} 处改动</span>
              {draft.errors.length > 0 && (
                <span className="text-red-600 dark:text-red-400" title={draft.errors.join("\n")}>
                  · {draft.errors.length} 个问题
                </span>
              )}
            </button>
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
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  线上配置已更新，以下 {draft.conflicts.length} 个文件存在合并冲突：
                  <span className="font-mono">{draft.conflicts.map((c) => c.path).join("、")}</span>
                </span>
                <div className="flex items-center gap-2">
                  <Button size="xs" variant="solid" onClick={() => setModal("conflicts")}>
                    解决冲突
                  </Button>
                  <Button size="xs" variant="ghost" onClick={draft.dismissConflicts}>
                    稍后处理
                  </Button>
                </div>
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
      {modal === "conflicts" && draft.conflicts.length > 0 && (
        <ConflictResolverDialog
          title="解决本地草稿合并冲突"
          conflicts={draft.conflicts}
          confirmLabel="应用解决方案"
          onCancel={() => setModal(undefined)}
          onConfirm={(resolutions) => {
            for (const [path, content] of Object.entries(resolutions)) {
              draft.resolveConflict(path, content);
            }
            setModal(undefined);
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
  const canManagePermissions = Boolean(account?.login && account.permissions.canManagePermissions);

  const isStatusPage = url.pathname === "/" || url.pathname === "/status";
  const isRankingsPage = url.pathname === "/rankings" || url.pathname.startsWith("/rankings/");
  const isAccountPage = url.pathname === "/account";
  const isUsersPage = url.pathname === "/users";
  const isWorkspacePage = url.pathname === "/servers" || url.pathname === "/catalog" || url.pathname === "/changes";

  const [rankingsOpen, setRankingsOpen] = useState(() => isRankingsPage);
  useEffect(() => {
    if (isRankingsPage) setRankingsOpen(true);
  }, [isRankingsPage]);

  const snapshot = useApi<Snapshot>(canView && isWorkspacePage ? "/api/snapshot" : undefined);
  const [logoutError, setLogoutError] = useState("");
  const displayName = account?.muaNickname ?? account?.githubLogin ?? account?.login ?? "";

  const go = (path: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      navigate(path);
    }
  };

  const adminPages = [
    ...(canView
      ? [
          { path: "/servers", label: "子服", icon: ServerIcon },
          { path: "/catalog", label: "资源库", icon: PackageIcon },
          { path: "/changes", label: "变更", icon: GitPullRequestIcon },
        ]
      : []),
    ...(canManagePermissions ? [{ path: "/users", label: "用户", icon: UsersIcon }] : []),
  ];

  const navItemClass = (active: boolean) =>
    cn(
      "flex items-center gap-2.5 rounded-lg border px-3 py-2 text-sm no-underline transition-colors",
      active
        ? "border-selected-border bg-selected font-medium text-selected-foreground"
        : "border-transparent font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
    );

  const rankingGameId = url.pathname.startsWith("/rankings/") ? url.pathname.slice("/rankings/".length) : "bingo";

  return (
    <div className="grid min-h-dvh min-w-0 bg-background lg:grid-cols-[216px_minmax(0,1fr)]">
      <aside className="flex flex-col gap-3 border-b border-sidebar-border bg-sidebar px-3 py-3 lg:sticky lg:top-0 lg:h-dvh lg:gap-4 lg:border-r lg:border-b-0 lg:py-4">
        <div className="flex items-center justify-between gap-2 px-1">
          <a href="/" onClick={go("/")} className="flex items-center gap-2.5 no-underline">
            <img src="/server-icon.png" alt="SHTechCraft" className="size-7 rounded-md border border-border object-cover shadow-xs" />
            <span className="text-sm font-semibold tracking-tight text-foreground">SHTechCraft</span>
          </a>
          <div className="lg:hidden">
            <ThemeToggle />
          </div>
        </div>

        <nav aria-label="主导航" className="flex flex-col gap-1">
          {/* 正常（公开）页面 */}
          <a href="/" aria-current={isStatusPage ? "page" : undefined} onClick={go("/")} className={navItemClass(isStatusPage)}>
            <ActivityIcon className="size-4" />
            <span>状态</span>
          </a>

          <div className="grid gap-0.5">
            <button
              type="button"
              aria-expanded={rankingsOpen}
              onClick={() => setRankingsOpen((prev) => !prev)}
              className={cn(
                "flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition-colors",
                isRankingsPage && !rankingsOpen
                  ? "border-selected-border bg-selected text-selected-foreground"
                  : "border-transparent text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
              )}
            >
              <span className="flex items-center gap-2.5">
                <TrophyIcon className="size-4" />
                <span>排行榜</span>
              </span>
              <ChevronRightIcon className={cn("size-3.5 transition-transform", rankingsOpen && "rotate-90")} />
            </button>

            {rankingsOpen && (
              <div className="grid gap-0.5 pl-6">
                {rankingGames.map((game) => {
                  const active = isRankingsPage && rankingGameId === game.id;
                  return (
                    <a
                      key={game.id}
                      href={game.path}
                      aria-current={active ? "page" : undefined}
                      onClick={go(game.path)}
                      className={cn(
                        "flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs no-underline transition-colors",
                        active
                          ? "border-selected-border bg-selected font-medium text-selected-foreground"
                          : "border-transparent text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                      )}
                    >
                      <span className={cn("size-1.5 rounded-full", active ? "bg-selected-foreground" : "bg-muted-foreground/50")} />
                      <span>{game.label}</span>
                    </a>
                  );
                })}
              </div>
            )}
          </div>

          {/* 正常页面与管理页面分隔线 */}
          {adminPages.length > 0 && <hr className="my-2 border-sidebar-border" />}

          {/* 管理页面（仅对应权限可见） */}
          {adminPages.map((page) => {
            const active = url.pathname === page.path;
            const Icon = page.icon;
            return (
              <a key={page.path} href={page.path} aria-current={active ? "page" : undefined} onClick={go(page.path)} className={navItemClass(active)}>
                <Icon className="size-4" />
                <span>{page.label}</span>
              </a>
            );
          })}
        </nav>

        <div className="mt-auto hidden items-center gap-1 border-t border-sidebar-border pt-3 lg:flex">
          {account?.login ? (
            <a
              href="/account"
              onClick={go("/account")}
              title="账号绑定"
              aria-current={isAccountPage ? "page" : undefined}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2 rounded-lg border px-2 py-1.5 no-underline transition-colors",
                isAccountPage
                  ? "border-selected-border bg-selected text-selected-foreground"
                  : "border-transparent text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
              )}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-secondary text-foreground">
                <UserIcon className="size-3.5" />
              </span>
              <span className="truncate text-xs font-medium">{displayName}</span>
            </a>
          ) : (
            <a
              href="/account"
              onClick={go("/account")}
              className={cn(
                "flex flex-1 items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs font-medium no-underline transition-colors",
                isAccountPage
                  ? "border-selected-border bg-selected text-selected-foreground"
                  : "border-border bg-background text-foreground hover:bg-sidebar-accent",
              )}
            >
              <UserIcon className="size-3.5" />
              <span>登录</span>
            </a>
          )}
          <ThemeToggle />
          {account?.login && <LogoutButton onError={setLogoutError} />}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-sidebar-border pt-2 lg:hidden">
          <a href="/account" onClick={go("/account")} className="truncate px-1 text-xs font-medium text-muted-foreground no-underline">
            {account?.login ? displayName : "登录账号"}
          </a>
          {account?.login && <LogoutButton onError={setLogoutError} />}
        </div>
      </aside>

      <main id="console-main" className="min-w-0">
        {logoutError && (
          <div className="p-4 lg:px-8">
            <Alert tone="danger">{logoutError}</Alert>
          </div>
        )}

        {isStatusPage ? (
          <div className="p-5 lg:p-8">
            <StatusPage />
          </div>
        ) : isRankingsPage ? (
          <div className="p-5 lg:p-8">
            <RankingsPage game={rankingGameId} />
          </div>
        ) : isUsersPage ? (
          <div className="p-5 lg:p-8">
            {session.loading ? (
              <div role="status" className="flex items-center justify-center py-12 text-muted-foreground">
                <LoaderIcon className="size-4" />
              </div>
            ) : canManagePermissions && account ? (
              <UsersPage currentAccountId={account.accountId} reloadSession={session.reload} />
            ) : (
              <div className="mx-auto max-w-xl py-8">
                <Alert tone="danger">没有用户权限管理权限</Alert>
              </div>
            )}
          </div>
        ) : isWorkspacePage && canView && snapshot.data && account?.accountId ? (
          <Workspace
            key={account.accountId + ":" + snapshot.data.revision}
            accountId={account.accountId}
            permissions={account.permissions}
            snapshot={snapshot.data}
            url={url}
            navigate={navigate}
            refresh={snapshot.reload}
            refreshing={snapshot.refreshing}
          />
        ) : isWorkspacePage && canView && url.pathname === "/changes" && account && snapshot.error ? (
          <div className="p-5 lg:p-8">
            <ChangesPage
              canEdit={account.permissions.canEdit}
              canApprove={account.permissions.canApprove}
              navigate={navigate}
              search={url.searchParams}
              refresh={snapshot.reload}
            />
          </div>
        ) : isWorkspacePage && canView && (snapshot.loading || snapshot.error) ? (
          <div className="mx-auto grid max-w-xl content-start gap-5 px-5 py-12 lg:py-20">
            {snapshot.loading ? (
              <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                <LoaderIcon className="size-4" />
              </div>
            ) : (
              <div className="grid gap-3">
                <Alert tone="danger">{snapshot.error}</Alert>
                <div className="flex flex-wrap gap-2">
                  <Button variant="solid" size="sm" onClick={snapshot.reload}>
                    <RefreshIcon className="size-3.5" />
                    <span>重试</span>
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => navigate("/changes")}>
                    查看变更
                  </Button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="mx-auto grid max-w-xl content-start gap-5 px-5 py-12 lg:py-20">
            {account?.login && <h1>账号</h1>}

            {session.loading && (
              <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
                <LoaderIcon className="size-4" />
              </div>
            )}

            {session.error && !session.loading && (
              <div className="grid gap-3">
                <Alert tone="danger">{session.error}</Alert>
                <div>
                  <Button variant="solid" size="sm" onClick={session.reload}>
                    <RefreshIcon className="size-3.5" />
                    <span>重试</span>
                  </Button>
                </div>
              </div>
            )}

            {!session.loading && (
              <>
                {account?.login && !canView && isWorkspacePage && (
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
