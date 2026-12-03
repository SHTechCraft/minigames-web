import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Bindings } from "./session.ts";
import { forward, serviceUrl } from "./services.ts";
import { archivedLogs, archivedStatus } from "./telemetry.ts";
import { productionTarget, productionVersions } from "./release-db.ts";

const unavailable = "宿主机代理未连接";
const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const updateInput = z.strictObject({ expected_revision: z.uuid() });

async function request(env: Bindings, path: string, body?: unknown) {
  if (!env.HOST_AGENT_URL || !env.HOST_AGENT_TOKEN) throw new HTTPException(503, { message: unavailable });
  const headers = new Headers({ Authorization: "Bearer " + env.HOST_AGENT_TOKEN });
  if (env.CF_ACCESS_CLIENT_ID && env.CF_ACCESS_CLIENT_SECRET) {
    headers.set("CF-Access-Client-Id", env.CF_ACCESS_CLIENT_ID);
    headers.set("CF-Access-Client-Secret", env.CF_ACCESS_CLIENT_SECRET);
  }
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return forward(serviceUrl(env.HOST_AGENT_URL, "/v1/" + path), {
    method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body),
  }, unavailable, body === undefined ? 5000 : 120_000);
}

const hostStatus = z.object({
  release_mode: z.string().optional().catch(undefined),
  applied_revision: z.unknown().optional(),
  servers: z.array(z.object({ server_id: z.string(), state: z.string() }).catch({ server_id: "", state: "" })).catch([]),
  players: z.array(z.object({ server_id: z.string().nullable().optional(), username: z.string().optional() }).catch({})).catch([]),
  update: z.object({
    phase: z.string().optional(), message: z.string().optional(),
    completed: z.number().optional(), total: z.number().optional(),
    servers: z.record(z.string(), z.string()).optional(),
  }).nullable().catch(null),
});

export const runtime = new Hono<{ Bindings: Bindings }>();
runtime.get("/prod/status", async (c) => {
  const host = await request(c.env, "prod/status").catch((error: unknown) => {
    if (!(error instanceof HTTPException) || error.status !== 503) throw error;
    return undefined;
  });
  const archive = host ? undefined : await archivedStatus(c.env, "prod");
  const versions = await productionVersions(c.env, host?.applied_revision ?? archive?.revision);
  const release = {
    target_revision: versions?.target_revision ?? null, target_version: versions?.target_version ?? null,
    applied_version: versions?.applied_version ?? null,
    release_ready: host?.release_mode === "postgresql" && versions !== undefined,
  };
  if (host) {
    const parsed = hostStatus.parse(host);
    return c.json({
      connected: true, ...release, applied_revision: typeof parsed.applied_revision === "string" ? parsed.applied_revision : null,
      players: parsed.players.map((player) => ({ server_id: player.server_id ?? null, username: player.username ?? null })),
      servers: parsed.servers.filter((server) => server.server_id),
      update: parsed.update ?? null,
    });
  }
  return c.json({ ...release, connected: false, ...(archive && { archive }) });
});
runtime.post("/prod/update", async (c) => {
  const body = updateInput.safeParse(await c.req.json()).data;
  if (!body) throw new HTTPException(400, { message: "必须指定已批准的数据库版本" });
  const [host, target] = await Promise.all([request(c.env, "prod/status"), productionTarget(c.env)]);
  if (host.release_mode !== "postgresql" || target === undefined) {
    throw new HTTPException(503, { message: "宿主机或发布数据库未就绪" });
  }
  if (target !== body.expected_revision) throw new HTTPException(409, { message: "生产目标版本已变更，请刷新后确认" });
  return c.json(await request(c.env, "prod/update", { expected_revision: target }));
});
runtime.get("/prod/servers/:id/logs", async (c) => {
  const server = id.parse(c.req.param("id"));
  const lines = z.coerce.number().int().min(1).max(500).parse(c.req.query("lines") ?? 100);
  try {
    return c.json(await request(c.env, "prod/servers/" + server + "/logs?lines=" + lines));
  } catch (error) {
    if (!(error instanceof HTTPException) || error.status !== 503) throw error;
    const archive = await archivedLogs(c.env, "prod", server, lines);
    if (!archive) throw error;
    return c.json(archive);
  }
});
