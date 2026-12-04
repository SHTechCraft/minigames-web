import { createHash, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { manifestKinds, manifestSchema } from "../shared/schema.ts";
import { presignReleaseObject, type OssUploadEnv } from "./oss-upload.ts";
import { releaseClient, releaseConnection, type ReleaseViewerEnv } from "./release-db.ts";
import { storeTelemetry } from "./telemetry.ts";

export type SchedulerReleaseEnv = ReleaseViewerEnv & OssUploadEnv & {
  SCHEDULER_API_KEY?: string;
  SCHEDULER_POSTGRES_URL?: string;
  SCHEDULER_POSTGRES_SSH_URL?: string;
  SCHEDULER_POSTGRES_SSH_HOST_KEY?: string;
  SCHEDULER_POSTGRES_SSH_PRIVATE_KEY?: string;
  TELEMETRY_DATABASE_URL?: string;
  SECRET_SALT?: string;
};

type Env = { Bindings: SchedulerReleaseEnv };

const revisionSchema = z.strictObject({
  id: z.uuid(),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  configs: z.record(z.string(), z.record(z.string(), z.unknown())),
  objects: z.record(z.string(), z.strictObject({ sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.coerce.number().int().nonnegative(), object_key: z.string() })),
});
const downloadsSchema = z.strictObject({
  revision: z.uuid(),
  paths: z.array(z.string().min(1).max(1024)).min(1).max(50).refine((paths) => new Set(paths).size === paths.length, "paths must be distinct"),
});

function authorized(header: string | undefined, configured: string | undefined) {
  const supplied = header?.startsWith("Bearer ") ? header.slice(7) : "";
  const expected = configured && configured.length >= 32 ? configured : "";
  return timingSafeEqual(createHash("sha256").update(supplied).digest(), createHash("sha256").update(expected).digest()) && expected.length > 0;
}

async function current(env: SchedulerReleaseEnv) {
  const client = releaseClient(env, "VIEW");
  try {
    await client.connect();
    const result = await client.query("SELECT * FROM release.workspace_current()");
    if (!result.rows[0]) throw new HTTPException(503, { message: "Release unavailable" });
    return revisionSchema.parse(result.rows[0]);
  } finally {
    await client.end().catch(() => undefined);
  }
}

function postgresSsh(env: SchedulerReleaseEnv, host: string, port: number) {
  const { SCHEDULER_POSTGRES_SSH_URL: endpoint, SCHEDULER_POSTGRES_SSH_HOST_KEY: hostKey,
    SCHEDULER_POSTGRES_SSH_PRIVATE_KEY: encodedKey } = env;
  if (!endpoint && !hostKey && !encodedKey) return undefined;
  const url = new URL(endpoint ?? "");
  const sshHost = url.hostname.replace(/^\[|\]$/g, "");
  const sshPort = Number(url.port || 22);
  const privateKey = Buffer.from(encodedKey ?? "", "base64").toString("utf8").trim() + "\n";
  if (host !== "127.0.0.1" || port < 1024 || url.protocol !== "ssh:" || sshPort === 0 || url.password
    || !/^[a-z_][a-z0-9_-]*$/i.test(url.username) || !/^[a-z0-9:][a-z0-9.:-]*$/i.test(sshHost)
    || (url.pathname !== "" && url.pathname !== "/") || url.search || url.hash
    || !/^ssh-ed25519 [a-z0-9+/]+={0,2}$/i.test(hostKey ?? "")
    || !/^-----BEGIN OPENSSH PRIVATE KEY-----\n[\w+/=\n]+\n-----END OPENSSH PRIVATE KEY-----\n$/.test(privateKey)) throw new Error();
  return { host: sshHost, port: sshPort, username: url.username, remote_port: 10864, host_key: hostKey!, private_key: privateKey };
}

function postgres(env: SchedulerReleaseEnv) {
  const value = env.SCHEDULER_POSTGRES_URL;
  try {
    const url = new URL(value ?? "");
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (!loopback || !url.username || !url.password || url.pathname !== "/postgres" || url.hash
      || url.searchParams.size !== 1 || url.searchParams.get("sslmode") !== "disable") throw new Error();
    const validated = new URL(releaseConnection(value, undefined));
    const port = Number(validated.port || 5432);
    const hostname = validated.hostname.startsWith("[") ? validated.hostname.slice(1, -1) : validated.hostname;
    const ssh = postgresSsh(env, hostname, port);
    return {
      host: hostname,
      port,
      username: decodeURIComponent(validated.username),
      password: decodeURIComponent(validated.password),
      ...(ssh && { ssh }),
    };
  } catch {
    throw new HTTPException(503, { message: "Scheduler database is unavailable" });
  }
}

export const schedulerRelease = new Hono<Env>();

schedulerRelease.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  if (!authorized(c.req.header("Authorization"), c.env.SCHEDULER_API_KEY)) return c.json({ error: "Unauthorized" }, 401);
  await next();
});

schedulerRelease.get("/", async (c) => {
  const database = postgres(c.env);
  const value = await current(c.env);
  for (const kind of manifestKinds) {
    const path = `${kind}.json`;
    if (!value.configs[path]) continue;
    const manifest = manifestSchema.parse(value.configs[path]);
    for (const bundle of Object.values(manifest.artifacts)) {
      for (const file of bundle.files) delete file.origin;
    }
    value.configs[path] = manifest;
  }
  return c.json({ ...value, postgres: database, ...(c.env.SECRET_SALT ? { secret_salt: c.env.SECRET_SALT } : {}) });
});

schedulerRelease.post("/downloads", bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: "Request too large" }, 413) }), async (c) => {
  const input = downloadsSchema.parse(await c.req.json());
  const value = await current(c.env);
  if (input.revision !== value.id) throw new HTTPException(409, { message: "Release changed" });
  const objects = input.paths.map((path) => {
    if (!Object.hasOwn(value.objects, path)) throw new HTTPException(404, { message: "Object not found" });
    const object = value.objects[path];
    return [path, object] as const;
  });
  const entries = await Promise.all(objects.map(async ([path, object]) =>
    [path, (await presignReleaseObject(c.env, object.object_key)).url] as const));
  return c.json({ urls: Object.fromEntries(entries) });
});

schedulerRelease.post("/telemetry", bodyLimit({ maxSize: 4 * 1024 * 1024, onError: (c) => c.json({ error: "Request too large" }, 413) }), async (c) => {
  await storeTelemetry(c.env, await c.req.json());
  return c.body(null, 204);
});
