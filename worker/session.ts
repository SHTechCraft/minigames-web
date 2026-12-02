import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { EncryptJWT, jwtDecrypt } from "jose";
import { z } from "zod";
import { accountForIdentity, decidePlayerLink, exchangeCode, identitySummary, linkIdentity, listPlayerLinks, playerForAccount, playerLinkForAccount, playerName, provider, requestPlayerLink, unlinkPlayer } from "./identity.ts";
import type { Provider } from "./identity.ts";
import { findOnlinePlayer } from "./runtime.ts";
import type { OssUploadEnv } from "./oss-upload.ts";
import type { ReleaseViewerEnv } from "./release-db.ts";

export type Bindings = OssUploadEnv & ReleaseViewerEnv & {
  PUBLIC_ORIGIN?: string;
  SESSION_SECRET?: string;
  IDENTITY_DATABASE_URL?: string;
  PLAYER_LINK_TOKEN?: string;
  QQ_CLIENT_ID?: string;
  QQ_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  POCKET_ID_CLIENT_ID?: string;
  POCKET_ID_CLIENT_SECRET?: string;
  TARGET_REPOSITORY?: string;
  CURSEFORGE_API_KEY?: string;
  S3_SIGNER_BASE_URL?: string;
  S3_SIGNER_API_KEY?: string;
  HOST_AGENT_URL?: string;
  HOST_AGENT_TOKEN?: string;
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
  TELEMETRY_DATABASE_URL?: string;
};

const sessionSchema = z.object({
  accountId: z.string().uuid(), login: z.string().min(1),
  githubToken: z.string().min(1).optional(), githubLogin: z.string().min(1).optional(),
});
const flowSchema = z.object({
  state: z.string(), provider, mode: z.enum(["login", "link"]), accountId: z.string().uuid().optional(),
  verifier: z.string().optional(), nonce: z.string().optional(),
});
export type Session = z.infer<typeof sessionSchema>;
type Env = { Bindings: Bindings };
const encoder = new TextEncoder();
const sessionCookie = "shtc_session";
const flowCookie = "shtc_oauth";

function cookieOptions(c: Context<Env>) {
  return { httpOnly: true, sameSite: "Lax" as const, secure: new URL(c.env.PUBLIC_ORIGIN ?? c.req.url).protocol === "https:", path: "/" };
}

const configured = (env: Bindings, name: Provider) => {
  const credentials = name === "qq" ? [env.QQ_CLIENT_ID, env.QQ_CLIENT_SECRET]
    : name === "github" ? [env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET]
    : [env.POCKET_ID_CLIENT_ID, env.POCKET_ID_CLIENT_SECRET];
  return Boolean(credentials.every(Boolean));
};
const sessionConfigured = (env: Bindings) => Boolean(env.IDENTITY_DATABASE_URL && (env.SESSION_SECRET?.length ?? 0) >= 32);

async function encryptionKey(env: Bindings) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error("Session secret is not configured");
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(env.SESSION_SECRET)));
}

async function writeCookie(c: Context<Env>, name: string, payload: Record<string, string>, maxAge: number) {
  const value = await new EncryptJWT(payload).setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setAudience(name).setExpirationTime(Math.floor(Date.now() / 1000) + maxAge).encrypt(await encryptionKey(c.env));
  setCookie(c, name, value, { ...cookieOptions(c), maxAge });
}

async function readCookie<E extends Env>(c: Context<E>, name: string) {
  const value = getCookie(c, name);
  if (!value || (c.env.SESSION_SECRET?.length ?? 0) < 32) return undefined;
  try {
    return (await jwtDecrypt(value, await encryptionKey(c.env), {
      audience: name, keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
    })).payload;
  } catch { return undefined; }
}

export async function readSession<E extends Env>(c: Context<E>) {
  return sessionSchema.safeParse(await readCookie(c, sessionCookie)).data;
}

function callbackUri(c: Context<Env>, name: Provider) {
  return new URL(`/api/auth/callback/${name}`, c.env.PUBLIC_ORIGIN ?? c.req.url).href;
}

async function begin(c: Context<Env>, name: Provider, mode: "login" | "link", accountId?: string) {
  if (!configured(c.env, name) || !sessionConfigured(c.env)) return c.json({ error: `${name} OAuth 未配置` }, 503);
  const state = crypto.randomUUID();
  const verifier = name === "github" || name === "pocketid" ? crypto.randomUUID() + crypto.randomUUID() : undefined;
  const nonce = name === "pocketid" ? crypto.randomUUID() : undefined;
  await writeCookie(c, flowCookie, Object.fromEntries(Object.entries({ state, provider: name, mode, accountId, verifier, nonce }).filter((entry) => entry[1] !== undefined)) as Record<string, string>, 600);
  const query = new URLSearchParams({ client_id: name === "qq" ? c.env.QQ_CLIENT_ID! : name === "github" ? c.env.GITHUB_CLIENT_ID! : c.env.POCKET_ID_CLIENT_ID!, redirect_uri: callbackUri(c, name), state, response_type: "code" });
  if (name === "qq") query.set("scope", "get_user_info");
  if (name === "pocketid") { query.set("scope", "openid"); query.set("nonce", nonce!); }
  if (verifier) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)));
    query.set("code_challenge", btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""));
    query.set("code_challenge_method", "S256");
  }
  const endpoint = name === "qq" ? "https://graph.qq.com/oauth2.0/authorize" : name === "github" ? "https://github.com/login/oauth/authorize" : "https://id.talexck.com/authorize";
  return c.redirect(`${endpoint}?${query}`, mode === "link" ? 303 : 302);
}

const playerLinkToken = /^[A-Za-z0-9_-]{32,128}$/;

function bridgeAuthorized(c: Context<Env>, expected: string) {
  const supplied = c.req.header("Authorization")?.match(/^Bearer ([A-Za-z0-9_-]{32,128})$/)?.[1];
  return !!supplied && supplied.length === expected.length
    && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

export const bridge = new Hono<Env>();
bridge.use("*", async (c, next) => {
  const token = c.env.PLAYER_LINK_TOKEN ?? "";
  if (!playerLinkToken.test(token)) return c.json({ error: "玩家绑定未配置" }, 503);
  if (!bridgeAuthorized(c, token)) return c.json({ error: "未授权" }, 401);
  await next();
});
bridge.get("/player-links", async (c) => c.json({ requests: await listPlayerLinks(c.env) }));
bridge.post("/player-links/:id", bodyLimit({ maxSize: 256 }), async (c) => {
  const id = z.string().uuid().parse(c.req.param("id"));
  const { uuid, decision } = z.strictObject({ uuid: z.guid(), decision: z.enum(["confirm", "cancel"]) })
    .parse(await c.req.json());
  if (!await decidePlayerLink(c.env, id, uuid, decision)) return c.json({ error: "绑定请求已失效或冲突" }, 409);
  return c.json({ ok: true });
});

export const auth = new Hono<Env>();
auth.get("/session", async (c) => {
  const current = await readSession(c);
  const links = current ? await identitySummary(c.env, current.accountId) : [];
  const player = current ? await playerForAccount(c.env, current.accountId) : null;
  const ready = sessionConfigured(c.env);
  const qq = links.find((link) => link.provider === "qq");
  return c.json({
    login: current?.login ?? null, configured: ready && configured(c.env, "qq"),
    player,
    playerBindConfigured: Boolean(ready && c.env.HOST_AGENT_URL && c.env.HOST_AGENT_TOKEN && playerLinkToken.test(c.env.PLAYER_LINK_TOKEN ?? "")),
    qqNickname: qq?.nickname ?? null,
    playerLink: current && !player ? await playerLinkForAccount(c.env, current.accountId) : null,
    githubLogin: current?.githubToken ? current.githubLogin ?? null : null,
    qqLinked: Boolean(qq),
    pocketIdLinked: links.some((link) => link.provider === "pocketid"),
    githubConfigured: ready && configured(c.env, "github"), pocketIdConfigured: ready && configured(c.env, "pocketid"),
  });
});
auth.post("/auth/link/player", bodyLimit({ maxSize: 128 }), async (c) => {
  const current = await readSession(c);
  if (!current) return c.json({ error: "请先登录" }, 401);
  if (!c.env.HOST_AGENT_URL || !c.env.HOST_AGENT_TOKEN || !playerLinkToken.test(c.env.PLAYER_LINK_TOKEN ?? "")) return c.json({ error: "玩家绑定未配置" }, 503);
  const input = z.strictObject({ player: playerName })
    .safeParse(await c.req.json().catch(() => null)).data;
  if (!input) return c.json({ error: "玩家 ID 无效" }, 400);
  const links = await identitySummary(c.env, current.accountId);
  const qq = links.find((link) => link.provider === "qq");
  if (!qq) return c.json({ error: "请先绑定 QQ" }, 403);
  if (!qq.nickname) return c.json({ error: "请重新授权 QQ 以获取昵称" }, 409);
  const player = await findOnlinePlayer(c.env, input.player);
  if (!player) return c.json({ error: "请保持该角色在生产服在线，再提交绑定" }, 409);
  if (!await requestPlayerLink(c.env, current.accountId, player.uuid, player.username)) {
    return c.json({ error: "该 QQ、角色已有绑定或绑定请求，请稍后重试" }, 409);
  }
  return c.json({ ok: true }, 202);
});
auth.post("/auth/unlink/player", bodyLimit({ maxSize: 128 }), async (c) => {
  const current = await readSession(c);
  if (!current) return c.json({ error: "请先登录" }, 401);
  const { uuid } = z.strictObject({ uuid: z.guid() }).parse(await c.req.json());
  if (!await unlinkPlayer(c.env, current.accountId, uuid)) return c.json({ error: "该玩家未绑定到当前账号" }, 404);
  return c.json({ ok: true });
});
auth.post("/auth/logout", (c) => {
  deleteCookie(c, sessionCookie, cookieOptions(c));
  deleteCookie(c, flowCookie, cookieOptions(c));
  return c.json({ ok: true });
});
auth.get("/auth/login/:provider", async (c) => {
  const name = z.enum(["qq", "github"]).parse(c.req.param("provider"));
  return begin(c, name, "login");
});
auth.post("/auth/link/:provider", async (c) => {
  const name = provider.safeParse(c.req.param("provider")).data;
  if (!name) return c.notFound();
  const current = await readSession(c);
  if (!current) return c.json({ error: "请先登录" }, 401);
  return begin(c, name, "link", current.accountId);
});
auth.get("/auth/callback/:provider", async (c) => {
  const name = provider.safeParse(c.req.param("provider")).data;
  if (!name) return c.notFound();
  const flow = flowSchema.safeParse(await readCookie(c, flowCookie)).data;
  deleteCookie(c, flowCookie, cookieOptions(c));
  const code = c.req.query("code");
  if (!flow || flow.provider !== name || flow.state !== c.req.query("state") || !code) return c.redirect("/?auth=expired");
  const current = await readSession(c);
  if (flow.mode === "link" && (!current || current.accountId !== flow.accountId)) return c.redirect("/?auth=expired");
  try {
    const identity = await exchangeCode(c.env, name, code, flow.verifier, callbackUri(c, name), flow.nonce);
    if (flow.mode === "link") {
      await linkIdentity(c.env, flow.accountId!, identity);
      const next = name === "github" ? { ...current!, githubToken: identity.token!, githubLogin: identity.login! } : current!;
      await writeCookie(c, sessionCookie, next, 3600);
      return c.redirect("/account?auth=linked", 303);
    }
    const accountId = await accountForIdentity(c.env, identity);
    await writeCookie(c, sessionCookie, {
      accountId, login: identity.login ?? "QQ 用户",
      ...(name === "github" ? { githubToken: identity.token!, githubLogin: identity.login! } : {}),
    }, 3600);
    return c.redirect("/");
  } catch {
    return c.redirect(flow.mode === "link" ? "/account?auth=denied" : "/?auth=denied");
  }
});
