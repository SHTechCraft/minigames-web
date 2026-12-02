import { Client } from "pg";
import { z } from "zod";
import type { Bindings } from "./session.ts";

const environment = z.literal("prod");
const serverId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const archivedServer = z.strictObject({ server_id: serverId, state: z.string().min(1).max(64) });
const statusRow = z.object({
  captured_at: z.coerce.date(),
  revision: z.union([z.uuid(), z.string().regex(/^[a-f0-9]{40}$/)]).nullable(),
  player_count: z.coerce.number().int().min(0),
  servers: z.array(archivedServer).max(200),
});
const logRow = z.object({ captured_at: z.coerce.date(), lines: z.array(z.string().max(2_000)).max(500) });

type Queryable = { query: (text: string, values: readonly unknown[]) => Promise<{ rows: unknown[] }> };

async function withDatabase<T>(env: Bindings, run: (client: Queryable) => Promise<T>): Promise<T | undefined> {
  if (!env.TELEMETRY_DATABASE_URL) return undefined;
  const client = new Client({ connectionString: env.TELEMETRY_DATABASE_URL, connectionTimeoutMillis: 2000, query_timeout: 2000, statement_timeout: 1500 });
  try {
    await client.connect();
    return await run(client);
  } catch {
    console.error("遥测存档数据库不可用");
    return undefined;
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function queryArchivedStatus(client: Queryable, value: string) {
  const env = environment.parse(value);
  const result = await client.query(
    "SELECT captured_at, revision, player_count, servers FROM telemetry.status_snapshots WHERE environment = $1 ORDER BY captured_at DESC LIMIT 1",
    [env],
  );
  const row = statusRow.safeParse(result.rows[0]);
  if (!row.success) return undefined;
  return {
    captured_at: row.data.captured_at.toISOString(),
    revision: row.data.revision,
    player_count: row.data.player_count,
    servers: row.data.servers,
    stale: true as const,
  };
}

export async function queryArchivedLogs(client: Queryable, value: string, id: string, limit: number) {
  const env = environment.parse(value);
  const server = serverId.parse(id);
  const count = z.number().int().min(1).max(500).parse(limit);
  const result = await client.query(
    "SELECT captured_at, lines FROM telemetry.latest_log_tails WHERE environment = $1 AND server_id = $2 LIMIT 1",
    [env, server],
  );
  const row = logRow.safeParse(result.rows[0]);
  if (!row.success) return undefined;
  return { lines: row.data.lines.slice(-count), archived: true as const, captured_at: row.data.captured_at.toISOString() };
}

export const archivedStatus = (env: Bindings, value: string) => withDatabase(env, (client) => queryArchivedStatus(client, value));
export const archivedLogs = (env: Bindings, value: string, id: string, limit: number) => withDatabase(env, (client) => queryArchivedLogs(client, value, id, limit));
