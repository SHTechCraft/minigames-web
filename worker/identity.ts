import { Client } from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import type { Bindings } from "./session.ts";

export const provider = z.enum(["mua", "github", "pocketid"]);
export type Provider = z.infer<typeof provider>;
export type Identity = { provider: Provider; subject: string; login?: string; nickname?: string };
const identityNickname = (identity: Identity) => identity.nickname ?? identity.login ?? null;
type Queryable = { query(text: string, values: readonly unknown[]): Promise<{ rows: unknown[]; rowCount?: number | null }> };
export const playerName = z.string().regex(/^[A-Za-z0-9_]{1,16}$/);

export function pocketIdIssuer(env: Pick<Bindings, "POCKET_ID_ISSUER">): string | undefined {
  const raw = env.POCKET_ID_ISSUER?.trim();
  if (!raw) return undefined;
  const url = URL.parse(raw);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) {
    return undefined;
  }
  return url.origin;
}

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
      const nickname = identityNickname(identity);
      if (nickname) await db.query(
        "UPDATE identity.links SET nickname=$3 WHERE provider=$1 AND subject=$2 AND nickname IS DISTINCT FROM $3",
        [identity.provider, identity.subject, nickname],
      );
      return existing;
    }
    try {
      const made = await db.query(
        "WITH a AS (INSERT INTO identity.accounts DEFAULT VALUES RETURNING id) INSERT INTO identity.links(account_id,provider,subject,nickname) SELECT id,$1,$2,$3 FROM a RETURNING account_id",
        [identity.provider, identity.subject, identityNickname(identity)],
      );
      return z.object({ account_id: z.string().uuid() }).parse(made.rows[0]).account_id;
    } catch (cause) {
      if (typeof cause !== "object" || cause === null || !("code" in cause) || cause.code !== "23505") throw cause;
      const winner = await read();
      if (!winner) throw cause;
      const nickname = identityNickname(identity);
      if (nickname) await db.query(
        "UPDATE identity.links SET nickname=$3 WHERE provider=$1 AND subject=$2 AND nickname IS DISTINCT FROM $3",
        [identity.provider, identity.subject, nickname],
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
    const nickname = identityNickname(identity);
    if (!owner) await db.query("INSERT INTO identity.links(account_id,provider,subject,nickname) VALUES($1,$2,$3,$4)", [accountId, identity.provider, identity.subject, nickname]);
    else if (nickname) await db.query(
      "UPDATE identity.links SET nickname=$3 WHERE provider=$1 AND subject=$2 AND nickname IS DISTINCT FROM $3",
      [identity.provider, identity.subject, nickname],
    );
  });
}

export async function identitySummary(env: Bindings, accountId: string) {
  return database(env, async (db) => z.array(z.object({ provider, subject: z.string(), nickname: z.string().nullable() })).parse(
    (await db.query("SELECT provider,subject,nickname FROM identity.links WHERE account_id=$1 AND provider=ANY($2::text[])", [accountId, provider.options])).rows,
  ));
}

export const permission = z.enum(["admin.view", "admin.server", "admin.superadmin"]);
export type Permission = z.infer<typeof permission>;

export async function accessForAccount(env: Bindings, accountId: string) {
  return database(env, async (db) => {
    const row = z.object({
      mua_subject: z.string().nullable(), pocket_subjects: z.array(z.string()), grants: z.array(permission),
    }).parse((await db.query(
      `SELECT
         (SELECT subject FROM identity.links WHERE account_id=$1 AND provider='mua') AS mua_subject,
         coalesce((SELECT array_agg(subject) FROM identity.links WHERE account_id=$1 AND provider='pocketid'), '{}') AS pocket_subjects,
         coalesce((SELECT array_agg(permission) FROM identity.permission_grants
                   WHERE mua_subject=(SELECT subject FROM identity.links WHERE account_id=$1 AND provider='mua')), '{}') AS grants`,
      [accountId],
    )).rows[0]);
    const grants = new Set(row.grants);
    const admins = new Set((env.PERMISSIONS_ADMIN_POCKET_ID_SUBJECTS ?? "").split(",").map((value) => value.trim()).filter(Boolean));
    return {
      muaSubject: row.mua_subject,
      canView: grants.size > 0,
      canEdit: grants.has("admin.server"),
      canApprove: grants.has("admin.superadmin"),
      canManagePermissions: row.pocket_subjects.some((subject) => admins.has(subject)),
    };
  });
}

const permissionUser = z.object({
  account_id: z.string().uuid(), mua_subject: z.string().nullable(), mua_nickname: z.string().nullable(),
  player_name: z.string().nullable(), github_linked: z.boolean(), pocket_id_linked: z.boolean(),
  grants: z.array(permission),
});

export async function listPermissionUsers(env: Bindings, after?: string) {
  return database(env, async (db) => {
    const rows = z.array(permissionUser).parse((await db.query(
      `SELECT a.id AS account_id,
         max(l.subject) FILTER (WHERE l.provider='mua') AS mua_subject,
         max(l.nickname) FILTER (WHERE l.provider='mua') AS mua_nickname,
         max(p.name) AS player_name,
         coalesce(bool_or(l.provider='github'),false) AS github_linked,
         coalesce(bool_or(l.provider='pocketid'),false) AS pocket_id_linked,
         coalesce(array_agg(DISTINCT g.permission ORDER BY g.permission) FILTER (WHERE g.permission IS NOT NULL), '{}') AS grants
       FROM identity.accounts a
       LEFT JOIN identity.links l ON l.account_id=a.id
       LEFT JOIN identity.players p ON p.account_id=a.id
       LEFT JOIN identity.permission_grants g ON g.mua_subject=l.subject AND l.provider='mua'
       WHERE ($1::uuid IS NULL OR a.id>$1)
       GROUP BY a.id ORDER BY a.id LIMIT 101`,
      [after ?? null],
    )).rows);
    const page = rows.slice(0, 100);
    return {
      users: page.map((row) => ({
        accountId: row.account_id, muaSubject: row.mua_subject, muaNickname: row.mua_nickname,
        playerName: row.player_name, githubLinked: row.github_linked, pocketIdLinked: row.pocket_id_linked,
        grants: row.grants,
      })),
      next: rows.length > 100 ? page.at(-1)!.account_id : null,
    };
  });
}

export async function setPermissionGrants(env: Bindings, accountId: string, grants: Permission[]) {
  return database(env, async (db) => {
    await db.query("BEGIN", []);
    try {
      const mua = z.object({ subject: z.string() }).safeParse((await db.query(
        "SELECT subject FROM identity.links WHERE account_id=$1 AND provider='mua' FOR UPDATE", [accountId],
      )).rows[0]).data;
      if (!mua) { await db.query("ROLLBACK", []); return false; }
      await db.query("DELETE FROM identity.permission_grants WHERE mua_subject=$1", [mua.subject]);
      if (grants.length) await db.query(
        "INSERT INTO identity.permission_grants(mua_subject,permission) SELECT $1,unnest($2::text[])",
        [mua.subject, grants],
      );
      await db.query("COMMIT", []);
      return true;
    } catch (cause) {
      await db.query("ROLLBACK", []).catch(() => undefined);
      throw cause;
    }
  });
}

const boundPlayer = z.object({ name: playerName });
export async function playerForAccount(env: Bindings, accountId: string) {
  return database(env, async (db) => boundPlayer.safeParse((await db.query(
    `SELECT p.name FROM identity.players p WHERE p.account_id=$1
       AND EXISTS (SELECT 1 FROM identity.links l WHERE l.account_id=p.account_id AND l.provider='mua')`, [accountId],
  )).rows[0]).data ?? null);
}

export async function bindPlayer(env: Bindings, accountId: string, name: string) {
  return database(env, async (db) => {
    const result = await db.query(
      `WITH mua AS (SELECT account_id FROM identity.links WHERE account_id=$1 AND provider='mua'),
            binding AS (
              INSERT INTO identity.players(account_id,name) SELECT account_id,$2 FROM mua
              ON CONFLICT DO NOTHING RETURNING account_id
            )
       SELECT CASE WHEN EXISTS (SELECT 1 FROM binding) THEN 'bound'
                   WHEN EXISTS (SELECT 1 FROM mua) THEN 'conflict' ELSE 'mua_required' END AS status`,
      [accountId, name],
    );
    return z.object({ status: z.enum(["bound", "conflict", "mua_required"]) }).parse(result.rows[0]).status;
  });
}

export async function unlinkPlayer(env: Bindings, accountId: string, name: string) {
  return database(env, async (db) => (await db.query(
    "DELETE FROM identity.players WHERE account_id=$1 AND name=$2 RETURNING account_id", [accountId, name],
  )).rows.length === 1);
}

const json = async (response: Response) => response.ok ? response.json() : undefined;
const oauthFetch = (input: string | URL, init: RequestInit = {}) => fetch(input, { ...init, redirect: "error", signal: AbortSignal.timeout(8000) });

function sanitizeNickname(value: string) {
  return [...value.replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "").trim()].slice(0, 64).join("");
}
export async function exchangeCode(env: Bindings, name: Provider, code: string, verifier: string | undefined, redirectUri: string, nonce?: string): Promise<Identity> {
  if (name === "github") {
    const body = new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID!, client_secret: env.GITHUB_CLIENT_SECRET!, code, redirect_uri: redirectUri });
    if (verifier) body.set("code_verifier", verifier);
    const token = z.object({ access_token: z.string().min(1) }).parse(await json(await oauthFetch("https://github.com/login/oauth/access_token", { method: "POST", headers: { Accept: "application/json" }, body })));
    const user = z.object({ id: z.number().int().positive(), login: z.string().min(1) }).parse(await json(await oauthFetch("https://api.github.com/user", { headers: { Authorization: `Bearer ${token.access_token}`, "User-Agent": "SHTechCraft Console" } })));
    return { provider: name, subject: String(user.id), login: user.login };
  }
  if (name === "mua") {
    if (!env.MUA_CLIENT_ID || !env.MUA_CLIENT_SECRET) throw new Error("Missing MUA configuration");
    const base = "https://skin.mualliance.ltd/api/union/oauth2";
    const body = new URLSearchParams({
      grant_type: "authorization_code", client_id: env.MUA_CLIENT_ID, client_secret: env.MUA_CLIENT_SECRET,
      code, redirect_uri: redirectUri,
    });
    const token = z.object({ access_token: z.string().min(1) }).parse(await json(await oauthFetch(
      `${base}/token`, { method: "POST", headers: { Accept: "application/json" }, body },
    )));
    const profile = z.object({ sub: z.string().regex(/^[A-Za-z0-9_-]+:[0-9]+$/).max(128), nickname: z.string() }).parse(await json(await oauthFetch(
      `${base}/user`, { headers: { Accept: "application/json", Authorization: `Bearer ${token.access_token}` } },
    )));
    return { provider: name, subject: profile.sub, nickname: sanitizeNickname(profile.nickname) || profile.sub };
  }
  const issuer = pocketIdIssuer(env);
  if (!verifier || !nonce || !issuer || !env.POCKET_ID_CLIENT_ID || !env.POCKET_ID_CLIENT_SECRET) throw new Error("Missing Pocket ID configuration or challenge");
  const token = z.object({ id_token: z.string().min(1) }).parse(await json(await oauthFetch(`${issuer}/api/oidc/token`, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", client_id: env.POCKET_ID_CLIENT_ID, client_secret: env.POCKET_ID_CLIENT_SECRET, code, redirect_uri: redirectUri, code_verifier: verifier }) })));
  const verified = await jwtVerify(token.id_token, createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`)), { issuer, audience: env.POCKET_ID_CLIENT_ID });
  const claims = z.object({ sub: z.string().min(1), nonce: z.string() }).parse(verified.payload);
  if (!nonce || claims.nonce !== nonce) throw new Error("Pocket ID nonce mismatch");
  return { provider: name, subject: claims.sub };
}

export async function muaDisplayNames(env: Bindings, subjects: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(subjects)].filter(Boolean);
  if (!unique.length || !env.IDENTITY_DATABASE_URL) return {};
  try {
    return await database(env, async (db) => {
      const rows = z.array(z.object({ subject: z.string(), name: z.string().nullable() })).parse((await db.query(
        `SELECT l.subject, coalesce(l.nickname, p.name) AS name FROM identity.links l
           LEFT JOIN identity.players p ON p.account_id=l.account_id
          WHERE l.provider='mua' AND l.subject=ANY($1::text[])`, [unique],
      )).rows);
      return Object.fromEntries(rows.flatMap((row) => row.name ? [[row.subject, row.name]] : []));
    });
  } catch {
    return {};
  }
}
