import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { EncryptJWT, jwtDecrypt } from "jose";
import { z } from "zod";
import { accessForAccount, accountForIdentity, bindPlayer, exchangeCode, identitySummary, linkIdentity, listPermissionUsers, permission, playerForAccount, playerName, provider, setPermissionGrants, unlinkPlayer } from "./identity.ts";
import type { Provider } from "./identity.ts";
import { playerSecretFormat, verifyPlayerSecret } from "./player-secret.ts";
import type { OssUploadEnv } from "./oss-upload.ts";
import type { ReleaseViewerEnv } from "./release-db.ts";

export type Bindings = OssUploadEnv & ReleaseViewerEnv & {
  PUBLIC_ORIGIN?: string;
  SESSION_SECRET?: string;
  IDENTITY_DATABASE_URL?: string;
  SECRET_SALT?: string;
  MUA_CLIENT_ID?: string;
  MUA_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  POCKET_ID_CLIENT_ID?: string;
  POCKET_ID_CLIENT_SECRET?: string;
  CURSEFORGE_API_KEY?: string;
  PERMISSIONS_ADMIN_POCKET_ID_SUBJECTS?: string;
  S3_SIGNER_BASE_URL?: string;
  S3_SIGNER_API_KEY?: string;
  S3_SIGNER_PROFILE?: string;
  HOST_AGENT_URL?: string;
  HOST_AGENT_TOKEN?: string;
  SCHEDULER_API_KEY?: string;
  SCHEDULER_POSTGRES_URL?: string;
  CF_ACCESS_CLIENT_ID?: string;
  CF_ACCESS_CLIENT_SECRET?: string;
  TELEMETRY_DATABASE_URL?: string;
};

const sessionSchema = z.object({
  accountId: z.string().uuid(), login: z.string().min(1),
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
const sessionMaxAge = 7 * 24 * 60 * 60;

function cookieOptions<E extends Env>(c: Context<E>) {
  return { httpOnly: true, sameSite: "Lax" as const, secure: new URL(c.env.PUBLIC_ORIGIN ?? c.req.url).protocol === "https:", path: "/" };
}

const configured = (env: Bindings, name: Provider) => {
  const credentials = name === "mua" ? [env.MUA_CLIENT_ID, env.MUA_CLIENT_SECRET]
    : name === "github" ? [env.GITHUB_CLIENT_ID, env.GITHUB_CLIENT_SECRET]
    : [env.POCKET_ID_CLIENT_ID, env.POCKET_ID_CLIENT_SECRET];
  return Boolean(credentials.every(Boolean));
};
const sessionConfigured = (env: Bindings) => Boolean(env.IDENTITY_DATABASE_URL && (env.SESSION_SECRET?.length ?? 0) >= 32);
const configuredPlayerSalt = (value?: string) => value && value.trim().length >= 32 ? value : undefined;

async function encryptionKey(env: Bindings) {
  if (!env.SESSION_SECRET || env.SESSION_SECRET.length < 32) throw new Error("Session secret is not configured");
  return new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(env.SESSION_SECRET)));
}

async function writeCookie<E extends Env>(c: Context<E>, name: string, payload: Record<string, string>, maxAge: number) {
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

export async function readSession<E extends Env>(c: Context<E>, renew = true) {
  const session = sessionSchema.safeParse(await readCookie(c, sessionCookie)).data;
  if (session && renew) await writeCookie(c, sessionCookie, session, sessionMaxAge);
  return session;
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
  const query = new URLSearchParams({ client_id: name === "mua" ? c.env.MUA_CLIENT_ID! : name === "github" ? c.env.GITHUB_CLIENT_ID! : c.env.POCKET_ID_CLIENT_ID!, redirect_uri: callbackUri(c, name), state, response_type: "code" });
  if (name === "pocketid") { query.set("scope", "openid"); query.set("nonce", nonce!); }
  if (verifier) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(verifier)));
    query.set("code_challenge", btoa(String.fromCharCode(...digest)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""));
    query.set("code_challenge_method", "S256");
  }
  const endpoint = name === "mua" ? "https://skin.mualliance.ltd/api/union/oauth2/authorize" : name === "github" ? "https://github.com/login/oauth/authorize" : "https://id.talexck.com/authorize";
  return c.redirect(`${endpoint}?${query}`, mode === "link" ? 303 : 302);
}

export const auth = new Hono<Env>();
auth.get("/session", async (c) => {
  const current = await readSession(c);
  const links = current ? await identitySummary(c.env, current.accountId) : [];
  const player = current ? await playerForAccount(c.env, current.accountId) : null;
  const access = current ? await accessForAccount(c.env, current.accountId) : {
    canView: false, canEdit: false, canApprove: false, canManagePermissions: false,
  };
  const ready = sessionConfigured(c.env);
  const mua = links.find((link) => link.provider === "mua");
  return c.json({
    accountId: current?.accountId ?? null,
    login: current?.login ?? null, configured: ready && configured(c.env, "mua"),
    player,
    playerBindConfigured: Boolean(ready && configuredPlayerSalt(c.env.SECRET_SALT)),
    muaNickname: mua?.nickname ?? null,
    githubLogin: links.find((link) => link.provider === "github")?.nickname ?? null,
    muaLinked: Boolean(mua),
    pocketIdLinked: links.some((link) => link.provider === "pocketid"),
    githubConfigured: ready && configured(c.env, "github"), pocketIdConfigured: ready && configured(c.env, "pocketid"),
    permissions: {
      canView: access.canView, canEdit: access.canEdit, canApprove: access.canApprove,
      canManagePermissions: access.canManagePermissions,
    },
  });
});
auth.post("/auth/link/player", bodyLimit({ maxSize: 256 }), async (c) => {
  const current = await readSession(c);
  if (!current) return c.json({ error: "请先登录" }, 401);
  const salt = configuredPlayerSalt(c.env.SECRET_SALT);
  if (!salt) return c.json({ error: "玩家绑定未配置" }, 503);
  const input = z.strictObject({ player: playerName, secret: z.string().regex(playerSecretFormat) })
    .safeParse(await c.req.json().catch(() => null)).data;
  if (!input) return c.json({ error: "玩家 ID 或 Secret 格式不正确" }, 400);
  if (!verifyPlayerSecret(salt, input.player, input.secret)) return c.json({ error: "玩家 ID 或 Secret 不正确" }, 403);
  const status = await bindPlayer(c.env, current.accountId, input.player);
  if (status === "mua_required") return c.json({ error: "请先绑定 MUA" }, 403);
  if (status === "conflict") return c.json({ error: "该 MUA 账号或玩家已绑定" }, 409);
  return c.json({ ok: true });
});
auth.post("/auth/unlink/player", bodyLimit({ maxSize: 128 }), async (c) => {
  const current = await readSession(c);
  if (!current) return c.json({ error: "请先登录" }, 401);
  const { player } = z.strictObject({ player: playerName }).parse(await c.req.json());
  if (!await unlinkPlayer(c.env, current.accountId, player)) return c.json({ error: "该玩家未绑定到当前账号" }, 404);
  return c.json({ ok: true });
});
auth.post("/auth/logout", (c) => {
  deleteCookie(c, sessionCookie, cookieOptions(c));
  deleteCookie(c, flowCookie, cookieOptions(c));
  return c.json({ ok: true });
});
auth.get("/auth/login/:provider", async (c) => {
  const name = provider.safeParse(c.req.param("provider")).data;
  if (!name) return c.notFound();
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
  const current = await readSession(c, false);
  if (flow.mode === "link" && (!current || current.accountId !== flow.accountId)) return c.redirect("/?auth=expired");
  try {
    const identity = await exchangeCode(c.env, name, code, flow.verifier, callbackUri(c, name), flow.nonce);
    if (flow.mode === "link") {
      await linkIdentity(c.env, flow.accountId!, identity);
      await writeCookie(c, sessionCookie, current!, sessionMaxAge);
      return c.redirect("/account?auth=linked", 303);
    }
    const accountId = await accountForIdentity(c.env, identity);
    await writeCookie(c, sessionCookie, {
      accountId, login: identity.login ?? identity.nickname ?? (name === "pocketid" ? "Pocket ID 用户" : "MUA 用户"),
    }, sessionMaxAge);
    return c.redirect("/");
  } catch {
    return c.redirect(flow.mode === "link" ? "/account?auth=denied" : "/?auth=denied");
  }
});

auth.get("/permissions/users", async (c) => {
  const current = await readSession(c);
  if (!current) return c.json({ error: "请先登录" }, 401);
  if (!(await accessForAccount(c.env, current.accountId)).canManagePermissions) return c.json({ error: "无权限" }, 403);
  const after = z.string().uuid().optional().parse(c.req.query("after"));
  return c.json(await listPermissionUsers(c.env, after));
});

auth.post("/permissions/users/:accountId", bodyLimit({ maxSize: 1024 }), async (c) => {
  const current = await readSession(c);
  if (!current) return c.json({ error: "请先登录" }, 401);
  if (!(await accessForAccount(c.env, current.accountId)).canManagePermissions) return c.json({ error: "无权限" }, 403);
  const accountId = z.string().uuid().parse(c.req.param("accountId"));
  const { grants } = z.strictObject({ grants: z.array(permission).max(permission.options.length) }).parse(await c.req.json());
  const unique = [...new Set(grants)];
  if (!await setPermissionGrants(c.env, accountId, unique)) return c.json({ error: "账号未关联 MUA" }, 409);
  return c.json({ ok: true });
});
