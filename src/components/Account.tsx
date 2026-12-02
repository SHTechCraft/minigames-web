import { useState } from "react";
import { api, commonError } from "../api.ts";
import { Alert, Badge, Button, Card, CardHeader, Dialog, Field, Input, buttonClasses } from "./ui/index.tsx";
import { ArrowUpRightIcon, BrandMark, ShieldIcon } from "./ui/icons.tsx";

export type AccountSession = {
  login: string | null;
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
        {status && status !== "linked" && <Alert tone="danger">授权未完成，请重试</Alert>}
        <Card className="grid gap-5 p-6">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <BrandMark className="size-5" />
            </span>
            <div>
              <h2 className="text-base font-semibold">身份认证</h2>
              <p className="text-xs text-muted-foreground">选择一种方式进入配置控制台</p>
            </div>
          </div>

          <div className="grid gap-2.5">
            {session.configured && (
              <a className={buttonClasses("solid", "md", "w-full justify-between no-underline")} href="/api/auth/login/mua">
                <span>使用 MUA 登录</span>
                <ArrowUpRightIcon className="size-4" />
              </a>
            )}
            {session.githubConfigured && (
              <a
                className={buttonClasses(session.configured ? "outline" : "solid", "md", "w-full justify-between no-underline")}
                href="/api/auth/login/github"
              >
                <span>使用 GitHub 登录</span>
                <ArrowUpRightIcon className="size-4" />
              </a>
            )}
          </div>

          {!session.configured && !session.githubConfigured && (
            <Alert tone="neutral">登录服务未配置，请联系管理员检查环境变量。</Alert>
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
        <CardHeader title="账号绑定" description="配置仓库权限与游戏身份均需完成对应授权" />
        <div className="divide-y divide-border">
          <div className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0">
            <div className="space-y-0.5">
              <div className="text-sm font-medium text-foreground">GitHub</div>
              <div className="text-xs text-muted-foreground">用于提交与审阅配置仓库 Pull Request</div>
            </div>
            <div className="flex items-center gap-2">
              {session.githubLogin ? (
                <>
                  <Badge tone="positive">
                    <code>{session.githubLogin}</code>
                  </Badge>
                  <LinkAccount provider="github" label="重新授权" />
                </>
              ) : session.githubConfigured ? (
                <LinkAccount provider="github" label="授权 GitHub" primary={!!session.player} />
              ) : (
                <Badge tone="neutral">未配置</Badge>
              )}
            </div>
          </div>

          {(session.pocketIdConfigured || session.pocketIdLinked) && (
            <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-foreground">Pocket ID</div>
                <div className="text-xs text-muted-foreground">统一身份认证</div>
              </div>
              {session.pocketIdLinked ? (
                <Badge tone="positive">已绑定</Badge>
              ) : (
                <LinkAccount provider="pocketid" label="绑定 Pocket ID" />
              )}
            </div>
          )}

          {(session.configured || session.muaLinked) && (
            <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
              <div className="space-y-0.5">
                <div className="text-sm font-medium text-foreground">MUA</div>
              </div>
              {session.muaNickname ? (
                <Badge tone="positive">{session.muaNickname}</Badge>
              ) : session.muaLinked ? (
                <LinkAccount provider="mua" label="重新授权 MUA" primary={!session.player} />
              ) : (
                <LinkAccount provider="mua" label="绑定 MUA" primary={!session.player} />
              )}
            </div>
          )}

          <div className="grid gap-3 pt-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div id="player-binding" className="text-sm font-medium text-foreground">
                  Minecraft 玩家 ID
                </div>
                <div className="text-xs text-muted-foreground">在大厅执行 <code>/secret</code> 获取绑定码</div>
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
                    取消绑定
                  </Button>
                </div>
              ) : !session.muaLinked ? (
                <Badge tone="neutral">请先绑定 MUA</Badge>
              ) : !session.playerBindConfigured ? (
                <Badge tone="neutral">未配置</Badge>
              ) : null}
            </div>

            {!session.player && session.muaLinked && session.playerBindConfigured && (
              <form aria-labelledby="player-binding" noValidate className="grid gap-3 rounded-lg border border-border bg-surface/60 p-4" onSubmit={submitPlayer}>
                <Field label="游戏内玩家名" hint="1–16 位字母、数字或下划线">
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
                    {pending ? "绑定中…" : "绑定玩家"}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      </Card>

      {session.player && session.githubLogin && (
        <Card className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex size-8 items-center justify-center rounded-lg border border-border bg-surface text-foreground">
              <ShieldIcon className="size-4" />
            </span>
            <div>
              <h3 className="text-sm font-semibold">LuckPerms 权限</h3>
              <p className="text-xs text-muted-foreground">服务端权限组同步</p>
            </div>
          </div>
          <Badge tone="neutral">未接入</Badge>
        </Card>
      )}

      {unlinking && session.player && (
        <Dialog
          title="取消玩家绑定"
          description="解除后需重新用 /secret 绑定才能恢复控制台权限。"
          size="sm"
          onClose={() => {
            if (!pending) setUnlinking(false);
          }}
        >
          <p className="text-sm text-muted-foreground">
            确认解除 <code className="rounded bg-secondary px-1.5 py-0.5 font-medium text-foreground">{session.player.name}</code> 与当前 MUA 账号的绑定吗？
          </p>
          {error && <Alert tone="danger" className="mt-3">{error}</Alert>}
          <div className="mt-6 flex justify-end gap-2">
            <Button variant="outline" disabled={pending} onClick={() => setUnlinking(false)}>
              保留绑定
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
              {pending ? "解绑中…" : "确认解绑"}
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
