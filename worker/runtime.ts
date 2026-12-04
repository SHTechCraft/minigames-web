import { Hono } from "hono";
import { z } from "zod";
import type { Bindings } from "./session.ts";
import { readTelemetry, readTelemetryLogs, telemetryServerId } from "./telemetry.ts";
import { productionVersions } from "./release-db.ts";

export const runtime = new Hono<{ Bindings: Bindings }>();
runtime.get("/prod/status", async (c) => {
  const telemetry = await readTelemetry(c.env);
  const versions = await productionVersions(c.env, telemetry?.revision);
  return c.json({
    target_revision: versions?.target_revision ?? null,
    target_version: versions?.target_version ?? null,
    applied_version: versions?.applied_version ?? null,
    applied_revision: telemetry?.revision ?? null,
    telemetry,
  });
});

runtime.get("/prod/servers/:id/logs", async (c) => {
  const server = telemetryServerId.parse(c.req.param("id"));
  const limit = z.coerce.number().int().min(1).max(500).parse(c.req.query("lines") ?? 100);
  const tail = await readTelemetryLogs(c.env, server, limit);
  return tail ? c.json(tail) : c.json({ error: "暂无日志" }, 404);
});
