import { HTTPException } from "hono/http-exception";
import { Client } from "pg";
import { z } from "zod";

type TelemetryEnv = { TELEMETRY_DATABASE_URL?: string };

export const telemetryServerId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const servers = z.array(z.strictObject({
  server_id: telemetryServerId, state: z.string().min(1).max(64),
})).max(200);
const count = z.number().int().min(0).max(2_147_483_647);
const update = z.strictObject({
  phase: z.enum(["none", "queued", "running", "waiting", "complete", "partial", "failed"]),
  completed: count.optional(), total: count.optional(),
});
const lines = z.array(z.string().max(2000).regex(/^[^\r\n\0]*$/)).max(100);
const sample = z.strictObject({
  revision: z.uuid().nullable(), player_count: count, servers,
  logs: z.record(telemetryServerId, lines).refine((value) => Object.keys(value).length <= 200),
  update: update.nullish(),
});
const statusRow = z.object({
  captured_at: z.coerce.date(),
  revision: z.union([z.uuid(), z.string().regex(/^[a-f0-9]{40}$/)]).nullable(),
  player_count: count, servers, update_status: update.nullable(),
});
const logRow = z.object({ captured_at: z.coerce.date(), lines: z.array(z.string().max(2000)).max(500) });

const stale = (captured: Date) => Date.now() - captured.getTime() > 90_000;
// Do not persist player chat, endpoint identifiers, or credential-like lines sent by a host.
const sensitive = /token|secret|password|passwd|authorization|bearer|credential|api[-_ ]?key|private[-_ ]?key|-----BEGIN |\b(?:uuid|xuid|ip address|jdbc:|postgres(?:ql)?:\/\/|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b)|\b(?:joined|left|logged in|disconnected|lost connection|issued server command|made the advancement|whispered|teleported)\b|<[^>]{1,32}>|\b\d{1,3}(?:\.\d{1,3}){3}\b|(?:[0-9a-f]{0,4}:){3}[0-9a-f]{0,4}|\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|https?:\/\/[^\s/]+@/i;

async function withDatabase<T>(env: TelemetryEnv, run: (client: Client) => Promise<T>): Promise<T> {
  if (!env.TELEMETRY_DATABASE_URL) throw new HTTPException(503, { message: "遥测数据库未配置" });
  const client = new Client({ connectionString: env.TELEMETRY_DATABASE_URL, connectionTimeoutMillis: 2000, query_timeout: 2500, statement_timeout: 2000 });
  try { await client.connect(); return await run(client); }
  finally { await client.end().catch(() => undefined); }
}

export async function storeTelemetry(env: TelemetryEnv, input: unknown) {
  const value = sample.parse(input);
  const safeLogs = Object.fromEntries(Object.entries(value.logs).map(
    ([id, tail]) => [id, tail.filter((line) => !sensitive.test(line))],
  ));
  await withDatabase(env, (client) => client.query(
    "SELECT telemetry.write_prod_sample($1, $2, $3::jsonb, $4::jsonb, $5::jsonb)",
    [value.revision, value.player_count, JSON.stringify(value.servers), value.update ? JSON.stringify(value.update) : null, JSON.stringify(safeLogs)],
  ));
}

export async function readTelemetry(env: TelemetryEnv) {
  if (!env.TELEMETRY_DATABASE_URL) return undefined;
  return withDatabase(env, async (client) => {
    const { rows } = await client.query(
      "SELECT captured_at, revision, player_count, servers, update_status FROM telemetry.status_snapshots WHERE environment = 'prod' ORDER BY captured_at DESC LIMIT 1",
    );
    const row = statusRow.safeParse(rows[0]).data;
    if (!row) return undefined;
    return {
      captured_at: row.captured_at.toISOString(), revision: row.revision, player_count: row.player_count,
      servers: row.servers, update: row.update_status, stale: stale(row.captured_at),
    };
  }).catch(() => {
    console.error("遥测数据库不可用");
    return undefined;
  });
}

export async function readTelemetryLogs(env: TelemetryEnv, id: string, limit: number) {
  if (!env.TELEMETRY_DATABASE_URL) return undefined;
  return withDatabase(env, async (client) => {
    const { rows } = await client.query(
      "SELECT captured_at, lines FROM telemetry.latest_log_tails WHERE environment = 'prod' AND server_id = $1",
      [id],
    );
    const row = logRow.safeParse(rows[0]).data;
    if (!row) return undefined;
    return { lines: row.lines.filter((line) => !sensitive.test(line)).slice(-limit), captured_at: row.captured_at.toISOString(), stale: stale(row.captured_at) };
  });
}
