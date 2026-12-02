import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { Bindings } from "./session.ts";
import { forward, serviceUrl } from "./services.ts";
import { archivedLogs, archivedStatus } from "./telemetry.ts";
import { hasReleaseViewer, productionTarget } from "./release-db.ts";

const unavailable = "宿主机代理未连接";
const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
const updateInput = z.strictObject({
  expected_revision: z.uuid().optional(),
  force: z.boolean().optional(),
  no_pull: z.boolean().optional(),
});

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

export async function findOnlinePlayer(env: Bindings, name: string) {
  const status = await request(env, "prod/status");
  const players = z.array(z.object({ username: z.string(), uuid: z.guid() })).safeParse(status.players);
  if (!players.success) throw new HTTPException(503, { message: "无法读取生产服在线玩家" });
  return players.data.find((player) => player.username === name);
}

export const runtime = new Hono<{ Bindings: Bindings }>();
runtime.get("/prod/status", async (c) => {
  const configured = hasReleaseViewer(c.env);
  const [host, target] = await Promise.all([
    request(c.env, "prod/status").catch((error: unknown) => {
      if (!(error instanceof HTTPException) || error.status !== 503) throw error;
      return undefined;
    }),
    productionTarget(c.env),
  ]);
  const databaseMode = configured || host?.release_mode === "postgresql";
  const release = databaseMode ? {
    release_mode: "postgresql", target_revision: target ?? null,
    release_ready: host?.release_mode === "postgresql" && target !== undefined,
  } : {};
  if (host) return c.json({ ...host, ...release, connected: true });
  const archive = await archivedStatus(c.env, "prod");
  return c.json({ ...release, connected: false, ...(archive && { archive }) });
});
runtime.post("/prod/update", async (c) => {
  const body = updateInput.parse(await c.req.json());
  if (hasReleaseViewer(c.env) || body.expected_revision) {
    if (body.force || body.no_pull || !body.expected_revision) {
      throw new HTTPException(400, { message: "数据库发布必须指定已批准版本，且不支持强制更新" });
    }
    const [host, target] = await Promise.all([request(c.env, "prod/status"), productionTarget(c.env)]);
    if (host.release_mode !== "postgresql" || target === undefined) {
      throw new HTTPException(503, { message: "宿主机或发布数据库未就绪" });
    }
    if (target !== body.expected_revision) throw new HTTPException(409, { message: "生产目标版本已变更，请刷新后确认" });
    return c.json(await request(c.env, "prod/update", { expected_revision: target }));
  }
  const host = await request(c.env, "prod/status");
  if (host.release_mode === "postgresql") throw new HTTPException(503, { message: "面板未配置生产发布数据库" });
  return c.json(await request(c.env, "prod/update", body));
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
