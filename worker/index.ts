import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { assets } from "./assets.ts";
import { authorize, getChange, getSnapshot, listChanges, openChange, reviewChange, rollbackChange } from "./github.ts";
import type { Repository } from "./github.ts";
import { checkUpgrades, resolveResource, resolveSchema, searchResources, searchSchema, upgradeSchema } from "./resolver.ts";
import { runtime } from "./runtime.ts";
import { auth, bridge, readSession } from "./session.ts";
import { playerForAccount } from "./identity.ts";
import type { Bindings, Session } from "./session.ts";

const app = new Hono<{ Bindings: Bindings; Variables: { session: Session; repo: Repository } }>();
const revision = z.string().regex(/^[a-f0-9]{40}$/);
const pullNumber = z.coerce.number().int().positive();

app.use("/api/*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  const machineRoute = c.req.method === "GET" && c.req.path === "/api/bridge/player-links"
    || c.req.method === "POST" && /^\/api\/bridge\/player-links\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(c.req.path);
  if (!machineRoute && c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("Origin") !== (c.env.PUBLIC_ORIGIN ?? new URL(c.req.url).origin)) {
    return c.json({ error: "请求来源与面板不一致" }, 403);
  }
  await next();
});
app.route("/api", auth);
app.route("/api/bridge", bridge);
app.use("/api/*", bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: "请求过大" }, 413) }));
app.use("/api/*", async (c, next) => {
  const session = await readSession(c);
  if (!session) return c.json({ error: "请先登录" }, 401);
  if (!await playerForAccount(c.env, session.accountId)) return c.json({ error: "请先绑定 QQ 和玩家 ID" }, 403);
  if (!session.githubToken || !session.githubLogin) return c.json({ error: "请重新授权 GitHub" }, 403);
  const target = c.env.TARGET_REPOSITORY;
  if (!target || !/^[\w.-]+\/[\w.-]+$/.test(target)) return c.json({ error: "未配置 GitHub 仓库" }, 503);
  c.set("session", session);
  c.set("repo", await authorize({ GITHUB_REPOSITORY: target }, session.githubToken));
  await next();
});

app.get("/api/snapshot", async (c) => c.json(await getSnapshot(c.get("repo"))));
app.get("/api/changes", async (c) => c.json(await listChanges(c.get("repo"))));
app.post("/api/changes", async (c) => {
  const input = z.strictObject({
    revision, title: z.string().trim().min(1).max(120),
    changes: z.record(z.string().max(1024), z.string().max(512 * 1024).nullable()),
  }).parse(await c.req.json());
  const number = await openChange(c.get("repo"), input);
  return c.json({ number }, 201);
});
app.get("/api/changes/:number", async (c) => c.json(await getChange(c.get("repo"), pullNumber.parse(c.req.param("number")), c.get("session").login)));
app.post("/api/changes/:number/rollback", async (c) => {
  const input = z.strictObject({ revision }).parse(await c.req.json());
  const number = await rollbackChange(c.get("repo"), pullNumber.parse(c.req.param("number")), input);
  return c.json({ number }, 201);
});
app.post("/api/changes/:number/:action", async (c) => {
  const number = pullNumber.parse(c.req.param("number"));
  const action = z.enum(["approve", "close", "merge"]).parse(c.req.param("action"));
  const { head } = z.strictObject({ head: revision }).parse(await c.req.json());
  return c.json(await reviewChange(c.get("repo"), number, action, head));
});
app.get("/api/resolver/search", async (c) => c.json(await searchResources(searchSchema.parse(c.req.query()), c.env)));
app.post("/api/resolver/resolve", async (c) => c.json(await resolveResource(resolveSchema.parse(await c.req.json()), c.env)));
app.post("/api/resolver/upgrade", async (c) => c.json(await checkUpgrades(upgradeSchema.parse(await c.req.json()), c.env)));
app.route("/api/assets", assets);
app.route("/api/runtime", runtime);

app.notFound((c) => c.json({ error: "接口不存在" }, 404));
app.onError((error, c) => {
  if (error instanceof HTTPException) return c.json({ error: error.message }, error.status);
  if (error instanceof z.ZodError) return c.json({ error: error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("\n") }, 400);
  if (error instanceof SyntaxError) return c.json({ error: "请求格式不是有效 JSON" }, 400);
  console.error("API 请求失败", error.name);
  return c.json({ error: "请求失败，请重试" }, 502);
});

export default app;
