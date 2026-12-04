import { useEffect, useMemo, useState } from "react";
import { api, commonError } from "../api.ts";
import type { Permission } from "../components/Account.tsx";
import { Alert, Badge, Button, Card, Checkbox, EmptyState, Input, cn } from "../components/ui/index.tsx";
import { LoaderIcon, RefreshIcon, SearchIcon, UsersIcon } from "../components/ui/icons.tsx";

type PermissionUser = {
  accountId: string;
  muaSubject: string | null;
  muaNickname: string | null;
  playerName: string | null;
  githubLinked: boolean;
  pocketIdLinked: boolean;
  grants: Permission[];
};

const grantOptions: { value: Permission; label: string }[] = [
  { value: "admin.view", label: "查看" },
  { value: "admin.server", label: "编辑" },
  { value: "admin.superadmin", label: "审批" },
];

export default function UsersPage({
  currentAccountId,
  reloadSession,
}: {
  currentAccountId: string | null;
  reloadSession: () => void;
}) {
  const [users, setUsers] = useState<PermissionUser[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");

  useEffect(() => {
    void load(undefined, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function load(after?: string, replace = false) {
    const started = Date.now();
    setBusy("load");
    setError("");
    try {
      const result = await api<{ users: PermissionUser[]; next: string | null }>(
        "/api/permissions/users" + (after ? `?after=${encodeURIComponent(after)}` : ""),
      );
      setUsers((old) => (replace ? result.users : [...old, ...result.users]));
      setNext(result.next);
      setLoaded(true);
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      const remaining = 450 - (Date.now() - started);
      if (remaining > 0) await new Promise((r) => window.setTimeout(r, remaining));
      setBusy("");
    }
  }

  async function save(user: PermissionUser, grants: Permission[]) {
    setBusy(user.accountId);
    setError("");
    try {
      await api(`/api/permissions/users/${encodeURIComponent(user.accountId)}`, { grants });
      setUsers((old) => old.map((entry) => (entry.accountId === user.accountId ? { ...entry, grants } : entry)));
      if (user.accountId === currentAccountId) reloadSession();
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy("");
    }
  }

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return users;
    return users.filter((u) =>
      [u.muaNickname, u.playerName, u.muaSubject]
        .filter(Boolean)
        .some((field) => field!.toLowerCase().includes(keyword)),
    );
  }, [query, users]);

  return (
    <div className="mx-auto grid max-w-4xl gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">用户管理</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">管理已注册账号的面板查看、编辑与审批权限</p>
        </div>
        <div className="flex items-center gap-2">
          <div className="w-56">
            <Input
              aria-label="搜索用户"
              placeholder="搜索 MUA / SHTechCraft ID"
              value={query}
              icon={<SearchIcon className="size-3.5" />}
              onClear={() => setQuery("")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <Button size="icon" variant="outline" aria-label="刷新" title="刷新" disabled={Boolean(busy)} onClick={() => void load(undefined, true)}>
            <RefreshIcon className={cn("size-3.5", busy === "load" && "animate-[spin_0.8s_linear_infinite_reverse]")} />
          </Button>
        </div>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      <Card className="p-0 overflow-hidden">
        {!loaded && busy === "load" ? (
          <div className="flex items-center gap-2 px-5 py-8 text-xs text-muted-foreground">
            <LoaderIcon className="size-4" />
            <span>正在加载用户列表…</span>
          </div>
        ) : filtered.length > 0 ? (
          <div className="divide-y divide-border">
            {filtered.map((user) => (
              <div key={user.accountId} className="grid gap-3 px-5 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">
                      {user.muaNickname ?? user.playerName ?? "未命名用户"}
                    </span>
                    {user.accountId === currentAccountId && <Badge tone="neutral">当前账号</Badge>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {user.playerName && (
                      <span>
                        SHTechCraft ID: <code className="text-foreground">{user.playerName}</code>
                      </span>
                    )}
                    {user.githubLinked && <Badge tone="neutral">GitHub</Badge>}
                    {user.pocketIdLinked && <Badge tone="neutral">Pocket ID</Badge>}
                    {!user.muaSubject && <span className="text-amber-600 dark:text-amber-400">未绑定 MUA（不可授权）</span>}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  {grantOptions.map((option) => (
                    <Checkbox
                      key={option.value}
                      label={option.label}
                      checked={user.grants.includes(option.value)}
                      disabled={!user.muaSubject || Boolean(busy)}
                      onCheckedChange={(checked) =>
                        void save(
                          user,
                          checked ? [...user.grants, option.value] : user.grants.filter((grant) => grant !== option.value),
                        )
                      }
                    />
                  ))}
                </div>
              </div>
            ))}
            {next && (
              <div className="px-5 py-3">
                <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void load(next)}>
                  加载更多
                </Button>
              </div>
            )}
          </div>
        ) : (
          <div className="p-6">
            <EmptyState icon={<UsersIcon className="size-5" />} title={query ? "没有匹配的用户" : "暂无用户"} />
          </div>
        )}
      </Card>
    </div>
  );
}
