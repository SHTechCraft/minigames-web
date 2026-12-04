import { useApi } from "../api.ts";
import { Alert, Badge, Button, Card, EmptyState, cn, formatTime } from "../components/ui/index.tsx";
import { ActivityIcon, LoaderIcon, RefreshIcon, ServerIcon, UsersIcon } from "../components/ui/icons.tsx";

type PublicStatus = {
  online: boolean;
  stale: boolean;
  captured_at: string | null;
  applied_version: string | null;
  target_version: string | null;
  player_count: number;
  servers: { server_id: string; state: string }[];
  players: string[];
};

const stateLabels: Record<string, string> = {
  Ready: "运行中",
  ready: "运行中",
  Starting: "启动中",
  starting: "启动中",
  Stopping: "停止中",
  stopping: "停止中",
  Failed: "异常",
  failed: "异常",
  Exited: "已退出",
  exited: "已退出",
};

function isReadyState(state: string): boolean {
  return state.toLowerCase() === "ready";
}

export default function StatusPage() {
  const { data, loading, refreshing, error, reload } = useApi<PublicStatus>("/api/public/status", 10_000);
  const online = Boolean(data?.online);
  const activeServers = (data?.servers ?? []).filter((s) => ["ready", "starting"].includes(s.state.toLowerCase()));
  const players = data?.players ?? [];

  return (
    <div className="mx-auto grid max-w-4xl gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">服务器状态</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {data?.captured_at ? `最近上报：${formatTime(data.captured_at)}` : "等待服务器状态上报"}
          </p>
        </div>
        <Button variant="outline" size="icon" aria-label="刷新" title="刷新" onClick={reload} disabled={refreshing}>
          <RefreshIcon className={cn("size-3.5", refreshing && "animate-[spin_0.8s_linear_infinite_reverse]")} />
        </Button>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="grid gap-4 sm:grid-cols-3">
        <Card className="flex items-center gap-3.5 p-4">
          <div className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-xl border",
            online
              ? "border-emerald-200 bg-emerald-50 text-emerald-600 dark:border-emerald-900/60 dark:bg-emerald-950/50 dark:text-emerald-400"
              : "border-border bg-muted text-muted-foreground",
          )}>
            <ActivityIcon className="size-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">运行状态</div>
            <div className="mt-0.5 flex items-center gap-2 text-base font-semibold">
              <span className={cn("size-2 rounded-full", online ? "bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.2)]" : "bg-muted-foreground/50")} />
              <span>{loading && !data ? "加载中…" : online ? "在线" : "离线"}</span>
            </div>
          </div>
        </Card>

        <Card className="flex items-center gap-3.5 p-4">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-selected-border bg-selected text-selected-foreground">
            <UsersIcon className="size-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">在线人数</div>
            <div className="mt-0.5 font-mono text-base font-semibold">
              {online ? data?.player_count ?? 0 : 0}
              <span className="ml-1 font-sans text-xs font-normal text-muted-foreground">人</span>
            </div>
          </div>
        </Card>

        <Card className="flex items-center gap-3.5 p-4">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-surface text-foreground">
            <ServerIcon className="size-5" />
          </div>
          <div className="min-w-0">
            <div className="text-xs text-muted-foreground">当前版本</div>
            <div className="mt-0.5 font-mono text-base font-semibold">
              {data?.applied_version ? `v${data.applied_version}` : data?.target_version ? `v${data.target_version}` : "—"}
            </div>
          </div>
        </Card>
      </div>

      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">在线子服</h2>
          <span className="text-xs text-muted-foreground">{activeServers.length} 个运行中</span>
        </div>

        {loading && !data ? (
          <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
            <LoaderIcon className="size-3.5" />
            <span>正在获取状态…</span>
          </div>
        ) : activeServers.length > 0 && online ? (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
            {activeServers.map((server) => {
              const ready = isReadyState(server.state);
              return (
                <div
                  key={server.server_id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface/60 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className={cn("size-2 shrink-0 rounded-full", ready ? "bg-emerald-500" : "bg-amber-500")} />
                    <span className="truncate font-mono text-sm font-medium text-foreground">{server.server_id}</span>
                  </div>
                  <Badge tone={ready ? "positive" : "warning"}>{stateLabels[server.state] ?? server.state}</Badge>
                </div>
              );
            })}
          </div>
        ) : (
          <EmptyState
            icon={<ServerIcon className="size-5" />}
            title={online ? "暂无运行中的子服" : "服务器当前未在线"}
            description={!online && data?.captured_at ? `上次在线：${formatTime(data.captured_at)}` : undefined}
          />
        )}
      </Card>

      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">在线玩家</h2>
          <span className="text-xs text-muted-foreground">{online ? `${data?.player_count ?? 0} 人在线` : "0 人在线"}</span>
        </div>

        {online && players.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {players.map((name) => (
              <span
                key={name}
                className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 font-mono text-xs font-medium text-foreground"
              >
                <span className="flex size-5 items-center justify-center rounded bg-selected text-[10px] font-semibold text-selected-foreground">
                  {name.slice(0, 1).toUpperCase()}
                </span>
                {name}
              </span>
            ))}
          </div>
        ) : online && (data?.player_count ?? 0) > 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            当前有 <span className="font-mono font-medium text-foreground">{data?.player_count}</span> 名玩家在线（等待主机上报玩家名单）。
          </p>
        ) : (
          <p className="py-2 text-xs text-muted-foreground">当前没有在线玩家</p>
        )}
      </Card>
    </div>
  );
}
