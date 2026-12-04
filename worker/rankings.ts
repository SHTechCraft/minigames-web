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
};

export const bingoRankingQuery = z.object({
  mode: z.enum(["hard_3", "hard_12", "extreme_3", "extreme_12"]).default("hard_3"),
  scope: z.enum(["all", "month"]).default("all"),
  month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});

function currentYearMonth(): string {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function resolveBingoStatsUrl(env: RankingsEnv): string | undefined {
  if (env.BINGO_STATS_DATABASE_URL?.trim()) return env.BINGO_STATS_DATABASE_URL.trim();
  if (!env.SCHEDULER_POSTGRES_URL?.trim()) return undefined;
  try {
    const parsed = new URL(env.SCHEDULER_POSTGRES_URL.trim());
    // Only reuse non-loopback URLs automatically (loopback scheduler URLs are via game host SSH tunnel)
    if (["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) return undefined;
    parsed.pathname = "/bingo_stats";
    return parsed.href;
  } catch {
    return undefined;
  }
}

async function queryBingoTables(
  client: Client,
  mode: BingoModeId,
  scope: RankingScope,
  month: string,
): Promise<{ entries: BingoRankingEntry[]; availableMonths: string[] }> {
  const { rows: tableRows } = await client.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
  );
  const tables = new Set(tableRows.map((row) => row.table_name.toLowerCase()));

  // Variant A: bingo-stats custom completion table (e.g. bingo_completions / completions / game_completions)
  const completionTable = ["bingo_completions", "completions", "game_completions", "bingo_records"].find((name) => tables.has(name));
  if (completionTable) {
    const { rows: colRows } = await client.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND lower(table_name) = $1`,
      [completionTable],
    );
    const cols = new Set(colRows.map((row) => row.column_name.toLowerCase()));
    const nameCol = ["player_name", "minecraft_name", "username", "name"].find((c) => cols.has(c));
    const durationCol = ["duration_ms", "duration", "elapsed_ms", "time_ms"].find((c) => cols.has(c));
    const modeCol = ["mode", "mode_id", "difficulty_mode"].find((c) => cols.has(c));
    const timeCol = ["recorded_at", "completed_at", "ended_at", "created_at"].find((c) => cols.has(c));

    if (nameCol && durationCol && modeCol) {
      const monthRows = timeCol
        ? await client.query<{ ym: string }>(
            `SELECT DISTINCT to_char(${timeCol} AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') AS ym
             FROM "${completionTable}"
             WHERE ${modeCol} = $1 AND ${timeCol} IS NOT NULL
             ORDER BY ym DESC LIMIT 24`,
            [mode],
          )
        : { rows: [] };
      const availableMonths = monthRows.rows.map((r) => r.ym).filter(Boolean);

      const whereMonth = scope === "month" && timeCol
        ? `AND to_char(${timeCol} AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') = $2`
        : "";
      const params = scope === "month" && timeCol ? [mode, month] : [mode];

      const { rows } = await client.query<{ player_name: string; duration_ms: string | number; recorded_at: string | Date | null }>(
        `SELECT DISTINCT ON (${nameCol})
           ${nameCol} AS player_name,
           ${durationCol} AS duration_ms,
           ${timeCol ? timeCol : "NULL"} AS recorded_at
         FROM "${completionTable}"
         WHERE ${modeCol} = $1
           AND ${durationCol} > 0
           ${whereMonth}
         ORDER BY ${nameCol}, ${durationCol} ASC${timeCol ? `, ${timeCol} ASC` : ""}`,
        params,
      );

      const sorted = rows
        .map((row) => ({
          playerName: String(row.player_name),
          durationMs: Number(row.duration_ms),
          recordedAt: row.recorded_at ? new Date(row.recorded_at).toISOString() : null,
        }))
        .sort((a, b) => a.durationMs - b.durationMs)
        .slice(0, 100)
        .map((item, index) => ({ rank: index + 1, ...item }));

      return { entries: sorted, availableMonths };
    }
  }

  // Variant B: YAB standard Exposed tables (game, gameteam, gameplayer)
  if (tables.has("game") && tables.has("gameteam") && tables.has("gameplayer")) {
    const goalFilter = mode.endsWith("_12")
      ? `(g.bingo_options::text ILIKE '%"lines":12%' OR g.bingo_options::text ILIKE '%"full_card"%' OR g.bingo_options::text ILIKE '%"items":25%')`
      : `(g.bingo_options::text ILIKE '%"lines":3%')`;
    const diffFilter = mode.startsWith("extreme_")
      ? `(g.bingo_options::text ILIKE '%0,0,0,9,16%' OR g.bingo_options::text ILIKE '%extreme%')`
      : `(g.bingo_options::text ILIKE '%0,1,5,10,9%' OR g.bingo_options::text ILIKE '%hard%')`;

    const { rows: monthRows } = await client.query<{ ym: string }>(
      `SELECT DISTINCT to_char(g.ended_at::timestamptz AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') AS ym
       FROM game g
       WHERE g.is_draw = false AND g.is_forfeit = false AND g.duration > 0
         AND ${goalFilter} AND ${diffFilter}
       ORDER BY ym DESC LIMIT 24`,
    ).catch(() => ({ rows: [] as { ym: string }[] }));
    const availableMonths = monthRows.map((r) => r.ym).filter(Boolean);

    const whereMonth = scope === "month"
      ? `AND to_char(g.ended_at::timestamptz AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM') = $1`
      : "";
    const params = scope === "month" ? [month] : [];

    const { rows } = await client.query<{ player_name: string; duration_ms: string | number; recorded_at: string | Date | null }>(
      `SELECT DISTINCT ON (gp.minecraft_name)
         gp.minecraft_name AS player_name,
         g.duration AS duration_ms,
         g.ended_at AS recorded_at
       FROM game g
       JOIN gameteam gt ON gt.game_id = g.id AND gt.is_winner = true
       JOIN gameplayer gp ON gp.game_id = g.id AND gp.team_id = gt.id
       WHERE g.is_draw = false AND g.is_forfeit = false AND g.duration > 0
         AND ${goalFilter} AND ${diffFilter}
         ${whereMonth}
       ORDER BY gp.minecraft_name, g.duration ASC, g.ended_at ASC`,
      params,
    );

    const sorted = rows
      .map((row) => ({
        playerName: String(row.player_name),
        durationMs: Number(row.duration_ms),
        recordedAt: row.recorded_at ? new Date(row.recorded_at).toISOString() : null,
      }))
      .sort((a, b) => a.durationMs - b.durationMs)
      .slice(0, 100)
      .map((item, index) => ({ rank: index + 1, ...item }));

    return { entries: sorted, availableMonths };
  }

  return { entries: [], availableMonths: [] };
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
    const { entries, availableMonths } = await queryBingoTables(client, raw.mode, raw.scope, month);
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
