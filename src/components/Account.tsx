import { useState } from "react";
import { api, commonError } from "../api.ts";
import type { Permissions } from "../contracts.ts";
import { Alert, Badge, Button, Card, CardHeader, Dialog, Field, Input, buttonClasses } from "./ui/index.tsx";
import { ArrowUpRightIcon } from "./ui/icons.tsx";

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
            <img src="/server-icon.png" alt="SHTechCraft" className="size-10 rounded-lg border border-border object-cover shadow-xs" />
            <div>
              <h1 className="text-base font-semibold">登录 SHTechCraft</h1>
              <p className="text-xs text-muted-foreground">使用任意已配置的身份提供商登录</p>
            </div>
          </div>

          <div className="grid gap-2.5">
            {session.configured && (
              <a className={buttonClasses("solid", "md", "w-full justify-between no-underline")} href="/api/auth/login/mua">
                <span>MUA</span>
                <ArrowUpRightIcon className="size-4" />
              </a>
            )}
            {session.githubConfigured && (
              <a className={buttonClasses(session.configured ? "outline" : "solid", "md", "w-full justify-between no-underline")} href="/api/auth/login/github">
                <span>GitHub</span>
                <ArrowUpRightIcon className="size-4" />
              </a>
            )}
            {session.pocketIdConfigured && (
              <a className={buttonClasses("outline", "md", "w-full justify-between no-underline")} href="/api/auth/login/pocketid">
                <span>Pocket ID</span>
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
      setError("SHTechCraft ID 需为 1–16 位字母、数字或下划线");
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
        <CardHeader title="账号绑定" description="管理第三方身份与游戏内 SHTechCraft ID 绑定" />
        <div className="divide-y divide-border">
          {/* 1. MUA */}
          {(session.configured || session.muaLinked) && (
            <div className="flex flex-wrap items-center justify-between gap-3 py-3.5 first:pt-0">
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

          {/* 2. SHTechCraft ID */}
          <div className="grid gap-3 py-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div id="player-binding" className="text-sm font-medium text-foreground">
                  SHTechCraft ID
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
                <Field label="SHTechCraft ID">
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

          {/* 3. GitHub */}
          <div className="flex flex-wrap items-center justify-between gap-3 py-3.5">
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

          {/* 4. Pocket ID */}
          {(session.pocketIdConfigured || session.pocketIdLinked) && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-3.5">
              <div className="text-sm font-medium text-foreground">Pocket ID</div>
              <div className="flex items-center gap-2">
                {session.pocketIdLinked && <Badge tone="positive">已绑定</Badge>}
                {session.pocketIdConfigured && <LinkAccount provider="pocketid" label={session.pocketIdLinked ? "重新绑定" : "绑定"} />}
              </div>
            </div>
          )}
        </div>
      </Card>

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
