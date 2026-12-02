import { Client } from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import type { Bindings } from "./session.ts";

export const provider = z.enum(["qq", "github", "pocketid"]);
export type Provider = z.infer<typeof provider>;
export type Identity = { provider: Provider; subject: string; login?: string; nickname?: string };
type Queryable = { query(text: string, values: readonly unknown[]): Promise<{ rows: unknown[]; rowCount?: number | null }> };
export const playerName = z.string().regex(/^[A-Za-z0-9_]{1,16}$/);

async function database<T>(env: Bindings, run: (db: Queryable) => Promise<T>) {
  if (!env.IDENTITY_DATABASE_URL) throw new Error("Identity database is not configured");
  const db = new Client({ connectionString: env.IDENTITY_DATABASE_URL, connectionTimeoutMillis: 2000, query_timeout: 2000, statement_timeout: 1500 });
  try { await db.connect(); return await run(db); } finally { await db.end().catch(() => undefined); }
}

export async function accountForIdentity(env: Bindings, identity: Identity) {
  return database(env, async (db) => {
    const read = async () => z.object({ account_id: z.string().uuid() }).safeParse((await db.query(
      "SELECT account_id FROM identity.links WHERE provider=$1 AND subject=$2", [identity.provider, identity.subject],
    )).rows[0]).data?.account_id;
    const existing = await read();
    if (existing) {
      if (identity.provider === "qq" && identity.nickname) await db.query(
        "UPDATE identity.links SET nickname=$3 WHERE provider=$1 AND subject=$2 AND nickname IS DISTINCT FROM $3",
        [identity.provider, identity.subject, identity.nickname],
      );
      return existing;
    }
    try {
      const made = await db.query(
        "WITH a AS (INSERT INTO identity.accounts DEFAULT VALUES RETURNING id) INSERT INTO identity.links(account_id,provider,subject,nickname) SELECT id,$1,$2,$3 FROM a RETURNING account_id",
        [identity.provider, identity.subject, identity.nickname ?? null],
      );
      return z.object({ account_id: z.string().uuid() }).parse(made.rows[0]).account_id;
    } catch (cause) {
      if (typeof cause !== "object" || cause === null || !("code" in cause) || cause.code !== "23505") throw cause;
      const winner = await read();
      if (!winner) throw cause;
      if (identity.provider === "qq" && identity.nickname) await db.query(
        "UPDATE identity.links SET nickname=$3 WHERE provider=$1 AND subject=$2 AND nickname IS DISTINCT FROM $3",
        [identity.provider, identity.subject, identity.nickname],
      );
      return winner;
    }
  });
}

export async function linkIdentity(env: Bindings, accountId: string, identity: Identity) {
  return database(env, async (db) => {
    const owners = z.array(z.object({ account_id: z.coerce.string(), subject: z.string() })).parse((await db.query(
      "SELECT account_id,subject FROM identity.links WHERE provider=$1 AND (subject=$2 OR account_id=$3)",
      [identity.provider, identity.subject, accountId],
    )).rows);
    const owner = owners.find((row) => row.subject === identity.subject);
    if (owner && owner.account_id !== accountId) throw new Error("Identity already belongs to another account");
    if (owners.some((row) => row.account_id === accountId && row.subject !== identity.subject)) throw new Error("Account already has a different identity for this provider");
    if (!owner) await db.query("INSERT INTO identity.links(account_id,provider,subject,nickname) VALUES($1,$2,$3,$4)", [accountId, identity.provider, identity.subject, identity.nickname ?? null]);
    else if (identity.provider === "qq" && identity.nickname) await db.query(
      "UPDATE identity.links SET nickname=$3 WHERE provider=$1 AND subject=$2 AND nickname IS DISTINCT FROM $3",
      [identity.provider, identity.subject, identity.nickname],
    );
  });
}

export async function identitySummary(env: Bindings, accountId: string) {
  return database(env, async (db) => z.array(z.object({ provider, subject: z.string(), nickname: z.string().nullable() })).parse(
    (await db.query("SELECT provider,subject,nickname FROM identity.links WHERE account_id=$1 AND provider=ANY($2::text[])", [accountId, provider.options])).rows,
  ));
}

const boundPlayer = z.object({ uuid: z.guid(), name: z.string() });
export async function playerForAccount(env: Bindings, accountId: string) {
  return database(env, async (db) => boundPlayer.safeParse((await db.query(
    "SELECT uuid, name FROM identity.players WHERE account_id=$1", [accountId],
  )).rows[0]).data ?? null);
}

const pendingLink = z.object({ name: z.string(), status: z.enum(["pending", "cancelled", "expired", "conflict"]) });

export async function playerLinkForAccount(env: Bindings, accountId: string) {
  return database(env, async (db) => {
    return pendingLink.safeParse((await db.query(
      `SELECT name, CASE WHEN status='pending' AND expires_at<=now() THEN 'expired' ELSE status END AS status
       FROM identity.player_link_requests WHERE account_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`, [accountId],
    )).rows[0]).data ?? null;
  });
}

export async function requestPlayerLink(env: Bindings, accountId: string, uuid: string, name: string) {
  return database(env, async (db) => {
    await db.query("BEGIN", []);
    try {
      await db.query("DELETE FROM identity.player_link_requests WHERE created_at < now() - interval '1 day'", []);
      await db.query("UPDATE identity.player_link_requests SET status='expired', updated_at=now() WHERE status='pending' AND expires_at<=now() AND (account_id=$1 OR uuid=$2)", [accountId, uuid]);
      const result = await db.query(
        `INSERT INTO identity.player_link_requests(account_id,uuid,name,qq_name)
         SELECT l.account_id,$2,$3,l.nickname FROM identity.links l
         WHERE l.account_id=$1 AND l.provider='qq' AND l.nickname IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM identity.players p WHERE p.account_id=$1 OR p.uuid=$2)
           AND NOT EXISTS (
             SELECT 1 FROM identity.player_link_requests r
             WHERE (r.account_id=$1 OR r.uuid=$2)
               AND (r.status='pending' OR (r.status='cancelled' AND r.updated_at > now() - interval '30 seconds'))
           )
         RETURNING id`,
        [accountId, uuid, name],
      );
      await db.query("COMMIT", []);
      return result.rows.length === 1;
    } catch (error) {
      await db.query("ROLLBACK", []).catch(() => undefined);
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") return false;
      throw error;
    }
  });
}

const bridgeRequest = z.object({ id: z.uuid(), uuid: z.guid(), qqName: z.string() });
export async function listPlayerLinks(env: Bindings) {
  return database(env, async (db) => {
    return z.array(bridgeRequest).parse((await db.query(
      `SELECT id,uuid,qq_name AS "qqName" FROM identity.player_link_requests
       WHERE status='pending' AND expires_at>now() ORDER BY created_at`,
      [],
    )).rows);
  });
}

export async function decidePlayerLink(env: Bindings, id: string, uuid: string, decision: "confirm" | "cancel") {
  return database(env, async (db) => {
    await db.query("BEGIN", []);
    try {
      const result = decision === "confirm"
        ? await db.query(
          `WITH claimed AS (
             UPDATE identity.player_link_requests SET status='confirmed',updated_at=now()
             WHERE id=$1 AND uuid=$2 AND status='pending' AND expires_at>now()
               AND NOT EXISTS (SELECT 1 FROM identity.players p WHERE p.account_id=identity.player_link_requests.account_id OR p.uuid=$2)
             RETURNING account_id,uuid,name
           )
           INSERT INTO identity.players(account_id,uuid,name)
           SELECT account_id,uuid,name FROM claimed RETURNING uuid`,
          [id, uuid],
        )
        : await db.query(
          `UPDATE identity.player_link_requests SET status='cancelled',updated_at=now()
           WHERE id=$1 AND uuid=$2 AND status='pending' AND expires_at>now() RETURNING uuid`,
          [id, uuid],
        );
      if (result.rows.length !== 1) await db.query(
        "UPDATE identity.player_link_requests SET status=CASE WHEN expires_at<=now() THEN 'expired' ELSE 'conflict' END,updated_at=now() WHERE id=$1 AND uuid=$2 AND status='pending'",
        [id, uuid],
      );
      await db.query("COMMIT", []);
      return result.rows.length === 1;
    } catch (error) {
      await db.query("ROLLBACK", []).catch(() => undefined);
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        await db.query("UPDATE identity.player_link_requests SET status='conflict',updated_at=now() WHERE id=$1 AND uuid=$2 AND status='pending'", [id, uuid]);
        return false;
      }
      throw error;
    }
  });
}

export async function unlinkPlayer(env: Bindings, accountId: string, uuid: string) {
  return database(env, async (db) => (await db.query(
    "DELETE FROM identity.players WHERE account_id=$1 AND uuid=$2 RETURNING uuid", [accountId, uuid],
  )).rows.length === 1);
}

const json = async (response: Response) => response.ok ? response.json() : undefined;
const oauthFetch = (input: string | URL, init: RequestInit = {}) => fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(8000) });

export function sanitizeQqNickname(value: string) {
  return [...value.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "").trim()].slice(0, 64).join("");
}
export async function exchangeCode(env: Bindings, name: Provider, code: string, verifier: string | undefined, redirectUri: string, nonce?: string): Promise<Identity & { token?: string }> {
  if (name === "github") {
    const body = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID!, client_secret: env.GITHUB_CLIENT_SECRET!, code, redirect_uri: redirectUri });
    if (verifier) body.set("code_verifier", verifier);
    const token = z.object({ access_token: z.string().min(1) }).parse(await json(await oauthFetch("https://github.com/login/oauth/access_token", { method: "POST", headers: { Accept: "application/json" }, body })));
    const user = z.object({ id: z.number().int().positive(), login: z.string().min(1) }).parse(await json(await oauthFetch("https://api.github.com/user", { headers: { Authorization: `Bearer ${token.access_token}`, "User-Agent": "SHTechCraft GitOps" } })));
    return { provider: name, subject: String(user.id), login: user.login, token: token.access_token };
  }
  if (name === "qq") {
    const token = await oauthFetch(`https://graph.qq.com/oauth2.0/token?${new URLSearchParams({ grant_type: "authorization_code", client_id: env.QQ_CLIENT_ID!, client_secret: env.QQ_CLIENT_SECRET!, code, redirect_uri: redirectUri })}`);
    if (!token.ok) throw new Error("QQ token denied");
    const accessToken = new URLSearchParams(await token.text()).get("access_token");
    if (!accessToken) throw new Error("QQ token denied");
    const me = await oauthFetch(`https://graph.qq.com/oauth2.0/me?${new URLSearchParams({ access_token: accessToken, fmt: "json" })}`);
    if (!me.ok) throw new Error("QQ user request denied");
    const raw = (await me.text()).trim();
    const { client_id, openid: subject } = z.object({ client_id: z.coerce.string(), openid: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).parse(JSON.parse(raw.replace(/^callback\s*\(/, "").replace(/\);?\s*$/, "")));
    if (client_id !== env.QQ_CLIENT_ID) throw new Error("QQ app mismatch");
    const profile = z.object({ ret: z.literal(0), nickname: z.string() }).parse(await json(await oauthFetch(
      `https://graph.qq.com/user/get_user_info?${new URLSearchParams({ access_token: accessToken, oauth_consumer_key: env.QQ_CLIENT_ID!, openid: subject, format: "json" })}`,
    )));
    const nickname = sanitizeQqNickname(profile.nickname);
    if (!nickname) throw new Error("QQ nickname is empty");
    return { provider: name, subject, nickname };
  }
  if (!verifier || !nonce || !env.POCKET_ID_CLIENT_ID || !env.POCKET_ID_CLIENT_SECRET) throw new Error("Missing Pocket ID configuration or challenge");
  const token = z.object({ id_token: z.string().min(1) }).parse(await json(await oauthFetch("https://id.talexck.com/api/oidc/token", { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: env.POCKET_ID_CLIENT_ID, client_secret: env.POCKET_ID_CLIENT_SECRET, code, redirect_uri: redirectUri, code_verifier: verifier }) })));
  const verified = await jwtVerify(token.id_token, createRemoteJWKSet(new URL("https://id.talexck.com/.well-known/jwks.json")), { issuer: "https://id.talexck.com", audience: env.POCKET_ID_CLIENT_ID });
  const claims = z.object({ sub: z.string().min(1), nonce: z.string() }).parse(verified.payload);
  if (!nonce || claims.nonce !== nonce) throw new Error("Pocket ID nonce mismatch");
  return { provider: name, subject: claims.sub };
}
