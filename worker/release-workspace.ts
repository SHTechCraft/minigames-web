import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HTTPException } from "hono/http-exception";
import { editablePath, manifestKinds, manifestSchema, validateSnapshot } from "../shared/schema.ts";
import { releaseClient, type ReleaseViewerEnv } from "./release-db.ts";
import { getCasText, putCasJar, putCasText, requireCasObject, type OssUploadEnv } from "./oss-upload.ts";
import { downloadLockedJar, resolveResource, type ResolverEnv } from "./resolver.ts";

const corePages = { paper: "https://papermc.io/", velocity: "https://papermc.io/", fabric: "https://fabricmc.net/" } as const;

type Env = ReleaseViewerEnv & OssUploadEnv & ResolverEnv;
type ObjectMeta = { sha256: string; size: number; object_key: string };
type Revision = { id: string; configs: Record<string, unknown>; objects: Record<string, ObjectMeta> };
type ChangeInput = { revision: string; title: string; changes: Record<string, string | null> };

async function query<T>(env: Env, role: "VIEW" | "SUBMITTER" | "APPROVER", text: string, values: unknown[] = []): Promise<T[]> {
  const client = releaseClient(env, role);
  try { await client.connect(); return (await client.query<T & Record<string, unknown>>(text, values)).rows; }
  finally { await client.end().catch(() => undefined); }
}

function fail(error: unknown): never {
  const message = error instanceof Error ? error.message : "发布数据库操作失败";
  if (/target moved|stale|base revision/i.test(message)) throw new HTTPException(409, { message: "生产配置已更新，请刷新后重试" });
  if (/own candidate/i.test(message)) throw new HTTPException(409, { message: "提交人与审批人必须不同" });
  if (/no pending|not found/i.test(message)) throw new HTTPException(404, { message: "变更不存在或已处理" });
  throw error;
}

async function revision(env: Env, id?: string): Promise<Revision> {
  const rows = await query<Revision>(env, "VIEW", id
    ? "SELECT * FROM release.workspace_revision($1::uuid)"
    : "SELECT * FROM release.workspace_current()", id ? [id] : []);
  if (!rows[0]) throw new HTTPException(id ? 404 : 503, { message: id ? "版本不存在" : "尚未配置已审批的生产版本" });
  return rows[0];
}

async function filesFor(env: Env, value: Revision) {
  const files: Record<string, string> = {};
  for (const [path, body] of Object.entries(value.configs)) files[path] = `${JSON.stringify(body, null, 2)}\n`;
  const readOnly: string[] = [];
  const entries = Object.entries(value.objects);
  for (let offset = 0; offset < entries.length; offset += 12) {
    await Promise.all(entries.slice(offset, offset + 12).map(async ([path, meta]) => {
      if (!editablePath(path) || meta.size > 512 * 1024) { readOnly.push(path); return; }
      const content = await getCasText(env, meta.object_key, meta.sha256, meta.size);
      if (content === undefined) { readOnly.push(path); return; }
      files[path] = content;
    }));
  }
  return { revision: value.id, files, readOnly: readOnly.sort() };
}

export async function workspaceSnapshot(env: Env) { return filesFor(env, await revision(env)); }

export async function workspaceChanges(env: Env) {
  const changes = await query<{ id: string; title: string; state: "pending" | "approved" | "closed"; submittedBy: string; createdAt: Date }>(env, "VIEW",
    'SELECT id::text,title,state,submitted_by AS "submittedBy",created_at AS "createdAt" FROM release.workspace_changes()');
  return { changes };
}

export async function workspaceChange(env: Env, id: string, actor: string, canApprove: boolean, canEdit: boolean) {
  const rows = await query<{ id: string; title: string; state: "pending" | "approved" | "closed"; submittedBy: string; createdAt: Date; baseId: string | null; revisionId: string }>(env, "VIEW",
    'SELECT id::text,title,state,submitted_by AS "submittedBy",created_at AS "createdAt",base_revision_id::text AS "baseId",revision_id::text AS "revisionId" FROM release.workspace_change($1::uuid)', [id]);
  const item = rows[0];
  if (!item) throw new HTTPException(404, { message: "变更不存在" });
  const after = await filesFor(env, await revision(env, item.revisionId));
  const before = item.baseId ? await filesFor(env, await revision(env, item.baseId)) : { files: {} as Record<string, string> };
  const paths = new Set([...Object.keys(before.files), ...Object.keys(after.files)]);
  const files = [...paths].filter((path) => before.files[path] !== after.files[path]).sort().map((path) => ({ path, before: before.files[path] ?? null, after: after.files[path] ?? null }));
  return { ...item, files, canApprove: item.state === "pending" && canApprove && item.submittedBy !== actor, canClose: item.state === "pending" && (canApprove || (canEdit && item.submittedBy === actor)) };
}

async function normalizeManifests(env: Env, files: Record<string, string>, objects: Record<string, ObjectMeta>) {
  for (const kind of manifestKinds) {
    const path = `${kind}.json`, manifest = manifestSchema.parse(JSON.parse(files[path]));
    let changed = false;
    for (const bundle of Object.values(manifest.artifacts)) for (const file of bundle.files) {
      let { source, sha256, size } = file;
      if (source.type === "file") {
        const meta = objects[source.path];
        if (!meta || (sha256 !== undefined && sha256 !== meta.sha256) || (size !== undefined && size !== meta.size)) {
          throw new HTTPException(400, { message: `${path}: 文件对象或校验值不匹配：${source.path}` });
        }
        continue;
      }
      if (source.type === "paper" || source.type === "fabric") {
        const loader = source.type === "fabric" ? "fabric" : source.project === "velocity" ? "velocity" : "paper";
        const resolved = await resolveResource({ url: corePages[loader], loader, gameVersion: source.game_version, mode: "locked" }, env);
        if (resolved.resource?.source.type === "url" && typeof resolved.resource.source.url === "string") {
          source = { type: "url", url: resolved.resource.source.url };
          sha256 = resolved.resource.sha256;
          size = resolved.resource.size;
        }
      }
      if (!sha256) throw new HTTPException(400, { message: `${path}: 请先锁定资源或上传到私有 CAS` });
      let objectKey: string;
      if (source.type === "oss" && size !== undefined) {
        objectKey = source.key;
      } else if (source.type === "url" && kind !== "worlds" && file.target.endsWith(".jar")) {
        objectKey = `cas/sha256/${sha256.slice(0, 2)}/${sha256}.jar`;
        const directory = await mkdtemp(join(tmpdir(), "minigames-jar-"));
        try {
          const jar = join(directory, "resource.jar");
          size = await downloadLockedJar(source.url, jar, sha256, size);
          await putCasJar(env, objectKey, jar, size);
        } finally {
          await rm(directory, { recursive: true, force: true });
        }
      } else {
        throw new HTTPException(400, { message: `${path}: 请将资源上传到私有 CAS` });
      }
      if (size === undefined) throw new HTTPException(400, { message: `${path}: 缺少资源大小` });
      const objectPath = `depend/${sha256}/${objectKey.split("/").at(-1)}`;
      objects[objectPath] = { sha256, size, object_key: objectKey };
      Object.assign(file, { source: { type: "file", path: objectPath }, sha256, size });
      changed = true;
    }
    if (changed) files[path] = `${JSON.stringify(manifest, null, 2)}\n`;
  }
}

async function storeRevision(env: Env, base: string, title: string, actor: string, configs: Record<string, unknown>, objects: Record<string, ObjectMeta>) {
  const id = randomUUID();
  try { await query(env, "SUBMITTER", "SELECT release.submit_workspace($1::uuid,$2::jsonb,$3::jsonb,$4::uuid,$5,$6)", [id, configs, objects, base, actor, title]); }
  catch (error) { fail(error); }
  return { id };
}

export async function submitWorkspaceChange(env: Env, input: ChangeInput, actor: string) {
  const base = await revision(env);
  if (base.id !== input.revision) throw new HTTPException(409, { message: "生产配置已更新，请刷新后重试" });
  const snapshot = await filesFor(env, base), changed = Object.entries(input.changes).filter(([path, body]) => (snapshot.files[path] ?? null) !== body);
  if (!changed.length) throw new HTTPException(400, { message: "没有配置改动" });
  const readOnly = new Set(snapshot.readOnly);
  const objects = { ...base.objects };
  for (const [path, body] of Object.entries(input.changes)) {
    if (!editablePath(path) || readOnly.has(path)) throw new HTTPException(400, { message: `${path}: 文件不可编辑` });
    if (body !== null && (Buffer.byteLength(body) > 512 * 1024 || body.includes("\0"))) throw new HTTPException(400, { message: `${path}: 必须是 512 KiB 以内的文本` });
    if (body === null) { delete snapshot.files[path]; delete objects[path]; } else snapshot.files[path] = body;
  }
  if (!snapshot.files["servers/Lobby.json"] || !snapshot.files["servers/Proxy.json"]) throw new HTTPException(400, { message: "Lobby 和 Proxy 不能删除" });
  const errors = validateSnapshot(snapshot.files, snapshot.readOnly);
  if (errors.length) throw new HTTPException(400, { message: errors.join("\n") });
  await normalizeManifests(env, snapshot.files, objects);
  const configs: Record<string, unknown> = {};
  for (const [path, body] of Object.entries(snapshot.files)) {
    if (!path.startsWith("files/")) configs[path] = JSON.parse(body);
  }
  for (const [path, body] of changed) {
    if (!path.startsWith("files/") || body === null) continue;
    const bytes = Buffer.from(body), sha256 = createHash("sha256").update(bytes).digest("hex");
    const object_key = `cas/sha256/${sha256.slice(0, 2)}/${sha256}.txt`;
    await putCasText(env, object_key, body);
    objects[path] = { sha256, size: bytes.length, object_key };
  }
  for (const [path, meta] of Object.entries(objects)) {
    const old = base.objects[path];
    if (path.startsWith("depend/") && (!old || old.object_key !== meta.object_key || old.sha256 !== meta.sha256 || old.size !== meta.size)) await requireCasObject(env, meta.object_key, meta.size);
  }
  return storeRevision(env, base.id, input.title, actor, configs, objects);
}

export async function approveWorkspaceChange(env: Env, id: string, actor: string) {
  try { await query(env, "APPROVER", "SELECT release.approve_workspace($1::uuid,$2)", [id, actor]); return { ok: true as const }; } catch (error) { fail(error); }
}

export async function closeWorkspaceChange(env: Env, id: string, actor: string, canApprove: boolean) {
  try { await query(env, canApprove ? "APPROVER" : "SUBMITTER", `SELECT release.${canApprove ? "close_workspace" : "close_own_workspace"}($1::uuid,$2)`, [id, actor]); return { ok: true as const }; } catch (error) { fail(error); }
}

export async function rollbackWorkspaceChange(env: Env, id: string, revisionId: string, actor: string) {
  const current = await revision(env);
  if (current.id !== revisionId || current.id !== id) throw new HTTPException(409, { message: "只能回滚当前已批准的生产版本" });
  const rows = await query<{ baseId: string | null }>(env, "VIEW",
    "SELECT base_revision_id::text AS \"baseId\" FROM release.workspace_change($1::uuid) WHERE state='approved'", [id]);
  const baseId = rows[0]?.baseId;
  if (!baseId) throw new HTTPException(409, { message: "首个生产版本没有可回滚的前序版本" });
  const target = await revision(env, baseId);
  return storeRevision(env, current.id, `回滚至 ${baseId.slice(0, 12)}`, actor, target.configs, target.objects);
}
