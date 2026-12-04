import { Client } from "pg";
import { z } from "zod";

export const bingoModes = [
  { id: "hard_3", label: "困难 3 线" },
  { id: "hard_12", label: "困难全棋盘" },
  { id: "extreme_3", label: "极难 3 线" },
  { id: "extreme_12", label: "极难全棋盘" },
] as const;

export type BingoModeId = (typeof bingoModes)[number]["id"];
export type RankingScope = "all" | "month";

export type BingoRankingEntry = {
  rank: number;
  playerName: string;
  durationMs: number;
  recordedAt: string | null;
};

export type BingoRankingResponse = {
  configured: boolean;
  game: "bingo";
  mode: BingoModeId;
  scope: RankingScope;
  month: string;
  availableMonths: string[];
  entries: BingoRankingEntry[];
};

export type RankingsEnv = {
  BINGO_STATS_DATABASE_URL?: string;
  SCHEDULER_POSTGRES_URL?: string;
  TELEMETRY_DATABASE_URL?: string;
  IDENTITY_DATABASE_URL?: string;
};

export const bingoRankingQuery = z.object({
  mode: z.enum(["hard_3", "hard_12", "extreme_3", "extreme_12"]).default("hard_3"),
  scope: z.enum(["all", "month"]).default("all"),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

const rawRecordSchema = z.object({
  playerName: z.string().min(1),
  millis: z.coerce.number().positive(),
  recordedAt: z.string().nullish(),
});

const modeBoardSchema = z.object({
  overallLeaderboard: z.array(rawRecordSchema).optional(),
  monthlyLeaderboard: z.array(rawRecordSchema).optional(),
  recordLeaderboard: z.array(rawRecordSchema).optional(),
});

const bingoStateSchema = z.object({
  month: z.string().optional(),
  modeBoards: z.record(z.string(), modeBoardSchema).optional(),
});

function currentYearMonth(): string {
  const now = new Date();
  const shanghai = new Date(now.getTime() + 8 * 60 * 60 * 1000);
  return `${shanghai.getUTCFullYear()}-${String(shanghai.getUTCMonth() + 1).padStart(2, "0")}`;
}

function toShanghaiYearMonth(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const shanghai = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return `${shanghai.getUTCFullYear()}-${String(shanghai.getUTCMonth() + 1).padStart(2, "0")}`;
}

function isLoopback(hostname: string): boolean {
  return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname);
}

/**
 * Resolve connection string for `bingo_stats` without requiring extra env vars:
 * 1. Explicit BINGO_STATS_DATABASE_URL if set
 * 2. Host/port from TELEMETRY_DATABASE_URL or IDENTITY_DATABASE_URL (same PG cluster)
 *    paired with credentials from SCHEDULER_POSTGRES_URL (shtechcraft_games_runtime)
 * 3. Direct non-loopback SCHEDULER_POSTGRES_URL switched to /bingo_stats
 */
function resolveBingoStatsUrl(env: RankingsEnv): string | undefined {
  if (env.BINGO_STATS_DATABASE_URL?.trim()) return env.BINGO_STATS_DATABASE_URL.trim();

  const hostCandidate = [env.TELEMETRY_DATABASE_URL, env.IDENTITY_DATABASE_URL]
    .map((v) => v?.trim())
    .find(Boolean);

  if (env.SCHEDULER_POSTGRES_URL?.trim()) {
    try {
      const sched = new URL(env.SCHEDULER_POSTGRES_URL.trim());
      if (!isLoopback(sched.hostname)) {
        sched.pathname = "/bingo_stats";
        return sched.href;
      }
      if (hostCandidate) {
        const target = new URL(hostCandidate);
        target.username = sched.username;
        target.password = sched.password;
        target.pathname = "/bingo_stats";
        return target.href;
      }
    } catch {
      // ignore malformed URL
    }
  }
  return undefined;
}

function deduplicateBestByPlayer(records: z.infer<typeof rawRecordSchema>[]): BingoRankingEntry[] {
  const best = new Map<string, { playerName: string; durationMs: number; recordedAt: string | null }>();
  for (const rec of records) {
    const key = rec.playerName.toLowerCase();
    const prev = best.get(key);
    if (!prev || rec.millis < prev.durationMs) {
      best.set(key, {
        playerName: rec.playerName,
        durationMs: rec.millis,
        recordedAt: rec.recordedAt ?? null,
      });
    }
  }
  return [...best.values()]
    .sort((a, b) => a.durationMs - b.durationMs)
    .slice(0, 100)
    .map((item, index) => ({ rank: index + 1, ...item }));
}

export async function readBingoRankings(
  env: RankingsEnv,
  raw: { mode: BingoModeId; scope: RankingScope; month?: string },
): Promise<BingoRankingResponse> {
  const month = raw.month ?? currentYearMonth();
  const connectionString = resolveBingoStatsUrl(env);
  if (!connectionString) {
    return {
      configured: false,
      game: "bingo",
      mode: raw.mode,
      scope: raw.scope,
      month,
      availableMonths: [],
      entries: [],
    };
  }

  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 2000,
    query_timeout: 3000,
    statement_timeout: 2500,
  });

  try {
    await client.connect();
    const { rows } = await client.query<{ state: unknown }>(
      "SELECT state FROM public.bingo_stats_state WHERE id = 1",
    );
    const parsed = bingoStateSchema.safeParse(rows[0]?.state);
    if (!parsed.success) {
      return {
        configured: true,
        game: "bingo",
        mode: raw.mode,
        scope: raw.scope,
        month,
        availableMonths: [],
        entries: [],
      };
    }

    const state = parsed.data;
    const board = state.modeBoards?.[raw.mode];
    const allRecords = board?.recordLeaderboard ?? [];
    const monthSet = new Set<string>();
    if (state.month) monthSet.add(state.month);
    for (const rec of allRecords) {
      const ym = toShanghaiYearMonth(rec.recordedAt);
      if (ym) monthSet.add(ym);
    }
    const availableMonths = [...monthSet].sort((a, b) => b.localeCompare(a)).slice(0, 24);

    let entries: BingoRankingEntry[];
    if (raw.scope === "all") {
      const source = board?.overallLeaderboard?.length ? board.overallLeaderboard : allRecords;
      entries = deduplicateBestByPlayer(source);
    } else if (state.month === month && board?.monthlyLeaderboard?.length) {
      entries = deduplicateBestByPlayer(board.monthlyLeaderboard);
    } else {
      const filtered = allRecords.filter((rec) => toShanghaiYearMonth(rec.recordedAt) === month);
      entries = deduplicateBestByPlayer(filtered);
    }

    return {
      configured: true,
      game: "bingo",
      mode: raw.mode,
      scope: raw.scope,
      month,
      availableMonths,
      entries,
    };
  } catch (error) {
    console.error("Bingo 排行榜查询失败", error instanceof Error ? error.message : String(error));
    return {
      configured: false,
      game: "bingo",
      mode: raw.mode,
      scope: raw.scope,
      month,
      availableMonths: [],
      entries: [],
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}
