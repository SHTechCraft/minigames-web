import { useEffect, useState } from "react";
import { api, commonError } from "../api.ts";
import type { Permissions } from "../contracts.ts";
import { Alert, Badge, Button, Card, CardHeader, Checkbox, Dialog, Field, Input, buttonClasses } from "./ui/index.tsx";
import { ArrowUpRightIcon, BrandMark, LoaderIcon, RefreshIcon } from "./ui/icons.tsx";

export type Permission = "admin.view" | "admin.server" | "admin.superadmin";
export type AccountSession = {
  login: string | null;
  accountId: string | null;
  permissions: Permissions;
  configured: boolean;
  githubLogin: string | null;
  pocketIdLinked: boolean;
  muaLinked: boolean;
  muaNickname: string | null;
  githubConfigured: boolean;
  pocketIdConfigured: boolean;
  player: { name: string } | null;
  playerBindConfigured: boolean;
};

function LinkAccount({
  provider,
  label,
  primary = false,
}: {
  provider: "github" | "pocketid" | "mua";
  label: string;
  primary?: boolean;
}) {
  return (
    <form action={`/api/auth/link/${provider}`} method="post">
      <Button type="submit" size="sm" variant={primary ? "solid" : "outline"}>
        {label}
      </Button>
    </form>
  );
}

export default function Account({
  session,
  status,
  reload,
}: {
  session?: AccountSession;
  status: string | null;
  reload: () => void;
}) {
  const [error, setError] = useState("");
  const [playerName, setPlayerName] = useState("");
  const [playerSecret, setPlayerSecret] = useState("");
  const [pending, setPending] = useState(false);
  const [unlinking, setUnlinking] = useState(false);
  if (!session) return null;

  if (!session.login) {
    return (
      <div className="grid gap-4">
        {status === "linked" && <Alert tone="positive">绑定成功</Alert>}
        {status && status !== "linked" && <Alert tone="danger">{status === "expired" ? "登录已过期，请重试" : "授权未完成，请重试"}</Alert>}
        <Card className="grid gap-5 p-6">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <BrandMark className="size-5" />
            </span>
            <h1 className="text-base font-semibold">登录 SHTechCraft</h1>
          </div>

          <div className="grid gap-2.5">
            {session.configured && (
              <a className={buttonClasses("solid", "md", "w-full justify-between no-underline")} href="/api/auth/login/mua">
                <span>MUA</span>
                <ArrowUpRightIcon className="size-4" />
              </a>
            )}
            {session.pocketIdConfigured && (
              <a className={buttonClasses(session.configured ? "outline" : "solid", "md", "w-full justify-between no-underline")} href="/api/auth/login/pocketid">
                <span>Pocket ID</span>
                <ArrowUpRightIcon className="size-4" />
              </a>
            )}
            {session.githubConfigured && (
              <a className={buttonClasses("outline", "md", "w-full justify-between no-underline")} href="/api/auth/login/github">
                <span>GitHub</span>
                <ArrowUpRightIcon className="size-4" />
              </a>
            )}
          </div>

          {!session.configured && !session.githubConfigured && !session.pocketIdConfigured && (
            <Alert tone="neutral">登录服务未配置</Alert>
          )}
        </Card>
      </div>
    );
  }

  const submitPlayer = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = playerName.trim();
    if (!/^[A-Za-z0-9_]{1,16}$/.test(trimmed)) {
      setError("玩家名需为 1–16 位字母、数字或下划线");
      return;
    }
    setError("");
    setPending(true);
    try {
      await api("/api/auth/link/player", { player: trimmed, secret: playerSecret.trim() });
      setPlayerName("");
      setPlayerSecret("");
      reload();
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="grid gap-5">
      {status === "linked" && <Alert tone="positive">绑定成功</Alert>}
      {status && status !== "linked" && <Alert tone="danger">授权未完成，请重试</Alert>}

      <Card>
        <CardHeader title="绑定" />
        <div className="divide-y divide-border">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0">
            <div className="text-sm font-medium text-foreground">GitHub</div>
            <div className="flex items-center gap-2">
              {session.githubLogin ? (
                <>
                  <Badge tone="positive">
                    <code>{session.githubLogin}</code>
                  </Badge>
                  <LinkAccount provider="github" label="重新绑定" />
                </>
              ) : session.githubConfigured ? (
                <LinkAccount provider="github" label="绑定" />
              ) : (
                <Badge tone="neutral">未配置</Badge>
              )}
            </div>
          </div>

          {(session.pocketIdConfigured || session.pocketIdLinked) && (
            <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
              <div className="text-sm font-medium text-foreground">Pocket ID</div>
              <div className="flex items-center gap-2">
                {session.pocketIdLinked && <Badge tone="positive">已绑定</Badge>}
                {session.pocketIdConfigured && <LinkAccount provider="pocketid" label={session.pocketIdLinked ? "重新绑定" : "绑定"} />}
              </div>
            </div>
          )}

          {(session.configured || session.muaLinked) && (
            <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
              <div className="text-sm font-medium text-foreground">MUA</div>
              {session.muaNickname ? (
                <Badge tone="positive">{session.muaNickname}</Badge>
              ) : session.muaLinked ? (
                <div className="flex items-center gap-2">
                  <Badge tone="positive">已绑定</Badge>
                  <LinkAccount provider="mua" label="重新绑定" />
                </div>
              ) : (
                <LinkAccount provider="mua" label="绑定" primary />
              )}
            </div>
          )}

          <div className="grid gap-3 pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div id="player-binding" className="text-sm font-medium text-foreground">
                  Minecraft 玩家
                </div>
                {!session.player && session.muaLinked && session.playerBindConfigured && (
                  <div className="text-xs text-muted-foreground">在大厅执行 <code>/secret</code> 获取 Secret</div>
                )}
              </div>
              {session.player ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="positive">
                    <code>{session.player.name}</code>
                  </Badge>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => {
                      setError("");
                      setUnlinking(true);
                    }}
                  >
                    解绑
                  </Button>
                </div>
              ) : !session.muaLinked ? (
                <span className="text-xs text-muted-foreground">需先绑定 MUA</span>
              ) : !session.playerBindConfigured ? (
                <span className="text-xs text-muted-foreground">未开放</span>
              ) : null}
            </div>

            {!session.player && session.muaLinked && session.playerBindConfigured && (
              <form aria-labelledby="player-binding" noValidate className="grid gap-3 rounded-lg border border-border bg-surface/60 p-4" onSubmit={submitPlayer}>
                <Field label="玩家名">
                  <Input
                    name="player"
                    placeholder="Steve"
                    value={playerName}
                    onChange={(event) => setPlayerName(event.target.value)}
                    autoCapitalize="none"
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                <Field label="Secret">
                  <Input
                    type="password"
                    name="secret"
                    value={playerSecret}
                    onChange={(event) => setPlayerSecret(event.target.value)}
                    autoComplete="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    className="font-mono"
                  />
                </Field>
                {error && <Alert tone="danger">{error}</Alert>}
                <div>
                  <Button type="submit" variant="solid" size="sm" disabled={pending || !playerName.trim() || !playerSecret.trim()}>
                    {pending ? "绑定中…" : "绑定"}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      </Card>

      {session.permissions.canManagePermissions && <PermissionManager currentAccountId={session.accountId} reloadSession={reload} />}

      {unlinking && session.player && (
        <Dialog
          title={`解绑 ${session.player.name}？`}
          size="sm"
          onClose={() => {
            if (!pending) setUnlinking(false);
          }}
        >
          {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={pending} onClick={() => setUnlinking(false)}>
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={async () => {
                setError("");
                setPending(true);
                try {
                  await api("/api/auth/unlink/player", { player: session.player?.name });
                  setUnlinking(false);
                  reload();
                } catch (cause) {
                  setError(commonError(cause));
                } finally {
                  setPending(false);
                }
              }}
            >
              {pending ? "解绑中…" : "解绑"}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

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

function PermissionManager({ currentAccountId, reloadSession }: { currentAccountId: string | null; reloadSession: () => void }) {
  const [users, setUsers] = useState<PermissionUser[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    void load(undefined, true);
    // 仅首次进入时加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function load(after?: string, replace = false) {
    setBusy("load");
    setError("");
    try {
      const result = await api<{ users: PermissionUser[]; next: string | null }>(
        "/api/permissions/users" + (after ? `?after=${encodeURIComponent(after)}` : ""),
      );
      setUsers((old) => replace ? result.users : [...old, ...result.users]);
      setNext(result.next);
      setLoaded(true);
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy("");
    }
  }

  async function save(user: PermissionUser, grants: Permission[]) {
    setBusy(user.accountId);
    setError("");
    try {
      await api(`/api/permissions/users/${encodeURIComponent(user.accountId)}`, { grants });
      setUsers((old) => old.map((entry) => entry.accountId === user.accountId ? { ...entry, grants } : entry));
      if (user.accountId === currentAccountId) reloadSession();
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy("");
    }
  }

  return (
    <Card>
      <CardHeader
        title="权限"
        action={
          <Button size="icon" variant="ghost" aria-label="刷新" title="刷新" disabled={Boolean(busy)} onClick={() => void load(undefined, true)}>
            {busy === "load" ? <LoaderIcon className="size-3.5" /> : <RefreshIcon className="size-3.5" />}
          </Button>
        }
      />
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
      {loaded && (
        <div className="divide-y divide-border">
          {users.map((user) => (
            <div key={user.accountId} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
              <div className="min-w-0">
                <div className="truncate text-sm font-medium">{user.muaNickname ?? user.playerName ?? user.accountId}</div>
                <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                  {user.playerName && user.muaNickname && <code>{user.playerName}</code>}
                  {user.githubLinked && <span>GitHub</span>}
                  {user.pocketIdLinked && <span>Pocket ID</span>}
                  {!user.muaSubject && <span>未绑定 MUA</span>}
                </div>
              </div>
              <div className="flex flex-wrap gap-3">
                {grantOptions.map((option) => (
                  <Checkbox
                    key={option.value}
                    label={option.label}
                    checked={user.grants.includes(option.value)}
                    disabled={!user.muaSubject || Boolean(busy)}
                    onCheckedChange={(checked) => void save(
                      user,
                      checked ? [...user.grants, option.value] : user.grants.filter((grant) => grant !== option.value),
                    )}
                  />
                ))}
              </div>
            </div>
          ))}
          {users.length === 0 && <p className="py-4 text-sm text-muted-foreground">暂无用户</p>}
          {next && (
            <div className="pt-3">
              <Button size="sm" variant="outline" disabled={Boolean(busy)} onClick={() => void load(next)}>加载更多</Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
