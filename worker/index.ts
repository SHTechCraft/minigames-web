import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { versionBumps } from "../shared/release-version.ts";
import { z } from "zod";
import { assets } from "./assets.ts";
import { accessForAccount, muaDisplayNames } from "./identity.ts";
import { bingoRankingQuery, readBingoRankings } from "./rankings.ts";
import { productionVersions } from "./release-db.ts";
import { approveWorkspaceChange, closeWorkspaceChange, mergeWorkspaceChanges, previewMergeWorkspaceChanges, rollbackWorkspaceChange, submitWorkspaceChange, workspaceChange, workspaceChangeFile, workspaceChanges, workspaceFile, workspaceSnapshot } from "./release-workspace.ts";
import { checkUpgrades, resolveResource, resolveSchema, searchResources, searchSchema, upgradeSchema } from "./resolver.ts";
import { runtime } from "./runtime.ts";
import { auth, readSession } from "./session.ts";
import { schedulerRelease } from "./scheduler-release.ts";
import { readTelemetry } from "./telemetry.ts";
import type { Bindings } from "./session.ts";

type WorkspaceEnv = { Bindings: Bindings; Variables: { actor: string; canEdit: boolean; canApprove: boolean } };
const app = new Hono<WorkspaceEnv>();
const revision = z.uuid();
const configPath = z.string().min(1).max(1024);
const approval = z.strictObject({ bump: z.enum(versionBumps).default("patch") });

const requirePermission = (permission: "canEdit" | "canApprove") =>
  createMiddleware<WorkspaceEnv>(async (c, next) => {
    if (!c.get(permission)) throw new HTTPException(403, { message: "没有执行此操作的权限" });
    await next();
  });

app.route("/api/scheduler/v1", schedulerRelease);
app.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("Origin") !== (c.env.PUBLIC_ORIGIN ?? new URL(c.req.url).origin)) {
    return c.json({ error: "请求来源与面板不一致" }, 403);
  }
  await next();
});
app.route("/api", auth);
app.get("/api/public/status", async (c) => {
  const telemetry = await readTelemetry(c.env);
  const versions = await productionVersions(c.env, telemetry?.revision);
  return c.json({
    online: Boolean(telemetry && !telemetry.stale),
    stale: telemetry?.stale ?? true,
    captured_at: telemetry?.captured_at ?? null,
    applied_version: versions?.applied_version ?? null,
    target_version: versions?.target_version ?? null,
    player_count: telemetry?.player_count ?? 0,
    servers: telemetry?.servers ?? [],
    players: [] as string[],
  });
});
app.get("/api/public/rankings/bingo", async (c) => {
  const query = bingoRankingQuery.parse(c.req.query());
  return c.json(await readBingoRankings(c.env, query));
});
app.use("/api/*", bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: "请求过大" }, 413) }));
app.use("/api/*", async (c, next) => {
  const session = await readSession(c);
  if (!session) return c.json({ error: "请先登录" }, 401);
  const access = await accessForAccount(c.env, session.accountId);
  if (!access.muaSubject || !access.canView) return c.json({ error: "没有配置查看权限" }, 403);
  c.set("actor", access.muaSubject);
  c.set("canEdit", access.canEdit);
  c.set("canApprove", access.canApprove);
  await next();
});

app.get("/api/snapshot", async (c) => c.json(await workspaceSnapshot(c.env)));
app.get("/api/snapshot/file", async (c) => c.json(await workspaceFile(
  c.env, revision.parse(c.req.query("revision")), configPath.parse(c.req.query("path")),
)));
app.get("/api/changes", async (c) => {
  const { changes } = await workspaceChanges(c.env);
  const names = await muaDisplayNames(c.env, changes.map((change) => change.submittedBy));
  const actor = c.get("actor");
  return c.json({ changes: changes.map((change) => ({ ...change, submittedByName: names[change.submittedBy] ?? null, mine: change.submittedBy === actor })) });
});
app.post("/api/changes", requirePermission("canEdit"), async (c) => {
  const input = z.strictObject({
    revision, title: z.string().trim().min(1).max(120),
    changes: z.record(z.string().max(1024), z.string().max(512 * 1024).nullable()),
  }).parse(await c.req.json());
  return c.json(await submitWorkspaceChange(c.env, input, c.get("actor")), 201);
});
app.post("/api/changes/merge-preview", requirePermission("canApprove"), async (c) => {
  const input = z.strictObject({ ids: z.array(revision).min(1).max(50) }).parse(await c.req.json());
  return c.json(await previewMergeWorkspaceChanges(c.env, input.ids, c.get("actor"), c.get("canApprove")));
});
app.post("/api/changes/merge", requirePermission("canApprove"), async (c) => {
  const input = z.strictObject({
    ids: z.array(revision).min(1).max(50),
    bump: z.enum(versionBumps).default("patch"),
    title: z.string().trim().max(120).optional(),
    resolutions: z.record(z.string().max(1024), z.string().max(512 * 1024).nullable()).optional(),
  }).parse(await c.req.json());
  return c.json(await mergeWorkspaceChanges(c.env, input, c.get("actor")));
});
app.get("/api/changes/:id", async (c) => {
  const change = await workspaceChange(c.env, revision.parse(c.req.param("id")), c.get("actor"), c.get("canApprove"), c.get("canEdit"));
  const names = await muaDisplayNames(c.env, [change.submittedBy]);
  return c.json({ ...change, submittedByName: names[change.submittedBy] ?? null, mine: change.submittedBy === c.get("actor") });
});
app.get("/api/changes/:id/file", async (c) => c.json(await workspaceChangeFile(
  c.env, revision.parse(c.req.param("id")), configPath.parse(c.req.query("path")),
)));
app.post("/api/changes/:id/rollback", requirePermission("canEdit"), async (c) => {
  const input = z.strictObject({ revision }).parse(await c.req.json());
  return c.json(await rollbackWorkspaceChange(c.env, revision.parse(c.req.param("id")), input.revision, c.get("actor")), 201);
});
app.post("/api/changes/:id/approve", requirePermission("canApprove"), async (c) => {
  const { bump } = approval.parse(await c.req.json());
  return c.json(await approveWorkspaceChange(c.env, revision.parse(c.req.param("id")), c.get("actor"), bump));
});
app.post("/api/changes/:id/close", async (c) => {
  if (!c.get("canEdit") && !c.get("canApprove")) throw new HTTPException(403, { message: "没有关闭变更的权限" });
  await closeWorkspaceChange(c.env, revision.parse(c.req.param("id")), c.get("actor"), c.get("canApprove"));
  return c.json({ ok: true });
});
app.get("/api/resolver/search", async (c) => c.json(await searchResources(searchSchema.parse(c.req.query()), c.env)));
app.post("/api/resolver/resolve", requirePermission("canEdit"), async (c) => {
  const input = resolveSchema.parse(await c.req.json());
  return c.json(await resolveResource({ ...input, mode: "locked" }, c.env));
});
app.post("/api/resolver/upgrade", requirePermission("canEdit"), async (c) => c.json(await checkUpgrades(upgradeSchema.parse(await c.req.json()), c.env)));
app.use("/api/assets/*", requirePermission("canEdit"));
app.route("/api/assets", assets);
app.route("/api/runtime", runtime);

app.notFound((c) => c.json({ error: "接口不存在" }, 404));
app.onError((error, c) => {
  if (error.name === "MergeConflictError" && "currentRevision" in error && "conflicts" in error) {
    const conflictError = error as Error & { currentRevision: string; conflicts: unknown[] };
    return c.json({ error: conflictError.message, code: "merge_conflict", currentRevision: conflictError.currentRevision, conflicts: conflictError.conflicts }, 409);
  }
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof z.ZodError) return c.json({ error: error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n") }, 400);
  if (error instanceof SyntaxError) return c.json({ error: "请求格式不是有效 JSON" }, 400);
  console.error("API 请求失败", error.name);
  return c.json({ error: "请求失败，请重试" }, 502);
});

export default app;
