import pg from "pg";

const { Client } = pg;
const environment = 'prod';
const base = new URL(process.env.HOST_AGENT_URL ?? "");
const token = process.env.HOST_AGENT_TOKEN;
const databaseUrl = process.env.TELEMETRY_WRITER_DATABASE_URL;
if (!token || !databaseUrl) throw new Error('HOST_AGENT_TOKEN and TELEMETRY_WRITER_DATABASE_URL are required');
if (base.username || base.password || base.search || base.hash || (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)))) throw new Error('HOST_AGENT_URL must be HTTPS or loopback HTTP');

const headers = { Authorization: `Bearer ${token}` };
if (token.length < 32) throw new Error('HOST_AGENT_TOKEN must contain at least 32 characters');
const get = async (path) => {
  const response = await fetch(new URL(`/v1/${path}`, base), { headers, redirect: 'error', signal: AbortSignal.timeout(5_000) });
  if (!response.ok) throw new Error(`host-agent ${path} returned ${response.status}`);
  return response.json();
};
const serverId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const state = (value) => typeof value === 'string' && value.length > 0 && value.length <= 64 ? value : 'unknown';
const safeServers = (value) => {
  if (Array.isArray(value)) return value.flatMap((item) => item && serverId(item.server_id) ? [{ server_id: item.server_id, state: state(item.state) }] : []).slice(0, 200);
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([id, item]) => serverId(id) ? [{ server_id: id, state: state(typeof item === 'string' ? item : item?.state) }] : []).slice(0, 200);
  return [];
};
const sensitive = /(?:\b(?:token|secret|password|authorization|bearer|uuid|xuid|ip address)\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b|\b(?:joined|left|logged in|disconnected) the game\b|\b(?:issued server command|made the advancement|was slain|whispered|teleported)\b|<[^>]{1,32}>|\b\d{1,3}(?:\.\d{1,3}){3}\b)/i;
const safeLines = (value) => (Array.isArray(value?.lines) ? value.lines : []).filter((line) => typeof line === 'string' && line.length <= 2_000 && !sensitive.test(line)).slice(-100);

const status = await get(`${environment}/status`);
if (!status.health || !Array.isArray(status.servers) || !Array.isArray(status.players)) {
  throw new Error('Production Scheduler status is unavailable; archive not overwritten');
}
const servers = safeServers(status.servers);
const revision = typeof status.applied_revision === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(status.applied_revision) ? status.applied_revision : null;
const playerCount = Array.isArray(status.players) ? status.players.length : Number.isSafeInteger(status.player_count) && status.player_count >= 0 ? status.player_count : 0;
const capturedAt = new Date();
const tails = [];
for (const server of servers) {
  try { tails.push([server.server_id, safeLines(await get(`${environment}/servers/${encodeURIComponent(server.server_id)}/logs?lines=100`))]); }
  catch (error) { console.error(`skipping ${server.server_id} logs:`, error.message); }
}

const client = new Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
try {
  await client.connect();
  await client.query(`SELECT telemetry.write_${environment}_status($1,$2,$3,$4::jsonb)`, [capturedAt, revision, playerCount, JSON.stringify(servers)]);
  for (const [id, lines] of tails) await client.query(`SELECT telemetry.write_${environment}_log_tail($1,$2,$3::jsonb)`, [id, capturedAt, JSON.stringify(lines)]);
} finally {
  await client.end();
}
