import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import { Client } from "pg";
import { z } from "zod";

export type ReleaseRole = "VIEW" | "SUBMITTER" | "APPROVER";
export type ReleaseViewerEnv = Partial<Record<`MINIGAMES_RELEASE_${ReleaseRole}_DB_URL` | `MINIGAMES_RELEASE_${ReleaseRole}_DB_URL_FILE`, string>>;
export const hasReleaseViewer = (env: ReleaseViewerEnv) => Boolean(env.MINIGAMES_RELEASE_VIEW_DB_URL || env.MINIGAMES_RELEASE_VIEW_DB_URL_FILE);

export function releaseConnection(direct: string | undefined, file: string | undefined) {
  if (Boolean(direct) === Boolean(file)) throw new Error("Set exactly one release database credential variable");
  let value = direct;
  if (file) {
    const fd = openSync(file, "r");
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || (stat.mode & 0o077)) throw new Error("Release database credential file must be private");
      value = readFileSync(fd, "utf8").trim();
    } finally {
      closeSync(fd);
    }
  }
  const url = new URL(value ?? "");
  const mode = url.searchParams.get("sslmode") ?? "verify-full";
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || !url.password || url.hash
    || (mode !== "verify-full" && !(loopback && mode === "disable"))) throw new Error("Invalid release database URL; remote connections require sslmode=verify-full");
  url.searchParams.set("sslmode", mode);
  return url.href;
}
export function releaseClient(env: ReleaseViewerEnv, role: ReleaseRole) {
  const connectionString = releaseConnection(env[`MINIGAMES_RELEASE_${role}_DB_URL`], env[`MINIGAMES_RELEASE_${role}_DB_URL_FILE`]);
  return new Client({ connectionString, connectionTimeoutMillis: 2000, query_timeout: 5000, statement_timeout: 4500 });
}


export async function productionTarget(env: ReleaseViewerEnv): Promise<string | null | undefined> {
  if (!hasReleaseViewer(env)) return undefined;
  let client: Client | undefined;
  try {
    client = releaseClient(env, "VIEW");
    await client.connect();
    const result = await client.query<{ revision: unknown }>("SELECT release.prod_target()::text AS revision");
    return z.uuid().nullable().parse(result.rows[0]?.revision);
  } catch {
    return undefined;
  } finally {
    await client?.end().catch(() => undefined);
  }
}

const releaseVersionsSchema = z.strictObject({
  target_revision: z.uuid().nullable(),
  target_version: z.string().regex(/^\d+\.\d+\.\d+$/).nullable(),
  applied_version: z.string().regex(/^\d+\.\d+\.\d+$/).nullable(),
});

export async function productionVersions(env: ReleaseViewerEnv, applied: unknown) {
  if (!hasReleaseViewer(env)) return undefined;
  let client: Client | undefined;
  try {
    client = releaseClient(env, "VIEW");
    await client.connect();
    const result = await client.query("SELECT * FROM release.workspace_versions($1::uuid)", [z.uuid().safeParse(applied).data ?? null]);
    return releaseVersionsSchema.parse(result.rows[0]);
  } catch { return undefined; }
  finally { await client?.end().catch(() => undefined); }
}
