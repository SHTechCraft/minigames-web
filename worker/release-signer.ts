import type { OssUploadEnv } from "./oss-upload.ts";
import { presignReleaseObject } from "./oss-upload.ts";

type QueryResult<T> = { rows: T[] };
export type ReleaseSignerDb = { query<T>(text: string, values?: unknown[]): Promise<QueryResult<T>> };
type Pending = { id: string; object_key: string };

export async function signPendingDownloads(
  db: ReleaseSignerDb,
  env: OssUploadEnv,
  sign: (env: OssUploadEnv, key: string) => Promise<{ url: string; expiresAt: Date }> = presignReleaseObject,
): Promise<number> {
  const { rows } = await db.query<Pending>("SELECT id::text, object_key FROM release.claim_downloads($1)", [50]);
  for (const request of rows) {
    const signed = await sign(env, request.object_key);
    await db.query("SELECT release.complete_download($1::bigint,$2,$3)", [request.id, signed.url, signed.expiresAt]);
  }
  return rows.length;
}
