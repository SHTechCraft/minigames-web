import { useState } from "react";
import { useApi } from "../api.ts";
import { Alert, Button, EmptyState, Select, cn } from "../components/ui/index.tsx";
import { LoaderIcon, RefreshIcon, TrophyIcon } from "../components/ui/icons.tsx";

export const rankingGames = [
  { id: "bingo", label: "Bingo", path: "/rankings/bingo" },
] as const;

const bingoDifficulties = [
  { id: "hard_3", label: "困难 3 线" },
  { id: "hard_12", label: "困难全棋盘" },
  { id: "extreme_3", label: "极难 3 线" },
  { id: "extreme_12", label: "极难全棋盘" },
] as const;

type BingoMode = (typeof bingoDifficulties)[number]["id"];
type Scope = "all" | "month";

type BingoRankingResponse = {
  configured: boolean;
  game: "bingo";
  mode: BingoMode;
  scope: Scope;
  month: string;
  availableMonths: string[];
  entries: {
    rank: number;
    playerName: string;
    durationMs: number;
    recordedAt: string | null;
  }[];
};

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const totalSeconds = Math.floor(ms / 1000);
  const millis = Math.floor(ms % 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const frac = String(millis).padStart(3, "0");
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${frac}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}.${frac}`;
}

function formatRecordTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function currentYearMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function rankBadge(rank: number) {
  if (rank === 1) return "bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-500/40";
  if (rank === 2) return "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-400/20 dark:text-slate-200 dark:border-slate-400/40";
  if (rank === 3) return "bg-orange-100 text-orange-800 border-orange-300 dark:bg-orange-500/20 dark:text-orange-300 dark:border-orange-500/40";
  return "text-muted-foreground border-transparent";
}

export default function RankingsPage({ game = "bingo" }: { game?: string }) {
  const [scope, setScope] = useState<Scope>("all");
  const [mode, setMode] = useState<BingoMode>("hard_3");
  const [month, setMonth] = useState(currentYearMonth);

  const query = new URLSearchParams({ mode, scope, ...(scope === "month" ? { month } : {}) });
  const { data, loading, refreshing, error, reload } = useApi<BingoRankingResponse>(
    game === "bingo" ? `/api/public/rankings/bingo?${query}` : undefined,
  );

  const monthOptions = Array.from(new Set([month, ...(data?.availableMonths ?? [])]))
    .sort((a, b) => b.localeCompare(a))
    .map((ym) => ({ value: ym, label: ym }));

  return (
    <div className="mx-auto grid max-w-4xl gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Bingo 排行榜</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">按个人最佳通关用时排名，所有玩家均可查看</p>
        </div>
        <Button variant="outline" size="icon" aria-label="刷新" title="刷新" onClick={reload} disabled={refreshing}>
          <RefreshIcon className={cn("size-3.5", refreshing && "animate-[spin_0.8s_linear_infinite_reverse]")} />
        </Button>
      </div>

      {/* 顶部控制栏：固定高度单行布局，切换总榜/月榜不引起下方表格上下移动 */}
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-3">
        <div className="flex h-9 items-center gap-2.5">
          <div role="tablist" aria-label="榜单范围" className="inline-flex h-8 items-center rounded-lg bg-muted p-0.5">
            {(
              [
                { value: "all", label: "总榜" },
                { value: "month", label: "月榜" },
              ] as const
            ).map((item) => {
              const active = scope === item.value;
              return (
                <button
                  key={item.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setScope(item.value)}
                  className={cn(
                    "h-7 rounded-md px-3 text-xs font-medium transition-all",
                    active
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className={cn("w-28 transition-opacity", scope === "month" ? "opacity-100" : "pointer-events-none opacity-0")}>
            <Select
              aria-label="选择月份"
              value={month}
              options={monthOptions}
              onValueChange={setMonth}
              disabled={scope !== "month"}
              className="h-8 font-mono text-xs"
            />
          </div>
        </div>

        <div role="tablist" aria-label="难度选择" className="inline-flex h-8 flex-wrap items-center rounded-lg bg-muted p-0.5">
          {bingoDifficulties.map((item) => {
            const active = mode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setMode(item.id)}
                className={cn(
                  "h-7 rounded-md px-3 text-xs font-medium transition-all",
                  active
                    ? "bg-background text-selected-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-xs font-medium text-muted-foreground">
                <th className="w-20 px-4 py-3">排名</th>
                <th className="px-4 py-3">玩家 ID</th>
                <th className="w-36 px-4 py-3 text-right">用时</th>
                <th className="w-44 px-4 py-3 text-right">记录时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading && !data ? (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-2">
                      <LoaderIcon className="size-4" />
                      正在加载榜单…
                    </span>
                  </td>
                </tr>
              ) : data && data.entries.length > 0 ? (
                data.entries.map((entry) => (
                  <tr key={`${entry.rank}-${entry.playerName}`} className="transition-colors hover:bg-accent/40">
                    <td className="px-4 py-3">
                      <span
                        className={cn(
                          "inline-flex size-6 items-center justify-center rounded-md border font-mono text-xs font-semibold",
                          rankBadge(entry.rank),
                        )}
                      >
                        {entry.rank}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2.5">
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-surface font-mono text-xs font-semibold text-foreground">
                          {entry.playerName.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="font-mono text-sm font-medium text-foreground">{entry.playerName}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-sm font-semibold text-foreground">
                      {formatDuration(entry.durationMs)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-xs text-muted-foreground">
                      {formatRecordTime(entry.recordedAt)}
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={4} className="p-6">
                    <EmptyState
                      icon={<TrophyIcon className="size-5" />}
                      title={data && !data.configured ? "排行榜数据源未配置" : "暂无上榜记录"}
                      description={
                        data && !data.configured
                          ? "配置 BINGO_STATS_DATABASE_URL 后即可自动展示实时 Bingo 排行榜"
                          : scope === "month"
                            ? `${month} 暂无该难度的通关记录`
                            : "快去游戏里挑战第一名吧"
                      }
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
