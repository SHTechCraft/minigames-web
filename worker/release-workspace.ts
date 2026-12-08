import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HTTPException } from "hono/http-exception";
import { mergeFileContent, type MergeConflict } from "../shared/merge.ts";
import { editablePath, manifestKinds, manifestSchema, serverSchema, validateSnapshot } from "../shared/schema.ts";
import type { ResourceFile, ServerDefinition } from "../shared/schema.ts";
import type { ReleaseBump } from "../shared/release-version.ts";
import { releaseClient, type ReleaseViewerEnv } from "./release-db.ts";
import { getCasText, putCasJar, putCasText, requireCasObject, type OssUploadEnv } from "./oss-upload.ts";
import { downloadLockedJar, resolveResource, type ResolverEnv } from "./resolver.ts";

const corePages = { paper: "https://papermc.io/", velocity: "https://papermc.io/", fabric: "https://fabricmc.net/" } as const;
const maxEditableSize = 512 * 1024;

type Env = ReleaseViewerEnv & OssUploadEnv & ResolverEnv;
type ObjectMeta = { sha256: string; size: number; object_key: string };
type Revision = { id: string; version: string | null; configs: Record<string, unknown>; objects: Record<string, ObjectMeta> };
type ChangeInput = { revision: string; title: string; changes: Record<string, string | null> };

export class MergeConflictError extends Error {
  readonly status = 409;
  readonly currentRevision: string;
  readonly conflicts: MergeConflict[];
  constructor(message: string, currentRevision: string, conflicts: MergeConflict[]) {
    super(message);
    this.name = "MergeConflictError";
    this.currentRevision = currentRevision;
    this.conflicts = conflicts;
  }
}

async function query<T>(env: Env, role: "VIEW" | "SUBMITTER" | "APPROVER", text: string, values: unknown[] = []): Promise<T[]> {
  const client = releaseClient(env, role);
  try { await client.connect(); return (await client.query<T & Record<string, unknown>>(text, values)).rows; }
  finally { await client.end().catch(() => undefined); }
}

function fail(error: unknown): never {
  const message = error instanceof Error ? error.message : "发布数据库操作失败";
  if (/target moved|stale|base revision/i.test(message)) throw new HTTPException(409, { message: "生产配置已更新，请刷新后重试" });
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

const configFiles = (value: Revision) => Object.fromEntries(Object.entries(value.configs).map(([path, body]) => [path, `${JSON.stringify(body, null, 2)}\n`]));
const readable = (path: string, meta?: ObjectMeta) => !!meta && path.startsWith("files/") && editablePath(path) && meta.size <= maxEditableSize;
const equalMeta = (left?: ObjectMeta, right?: ObjectMeta) => !!left && !!right && left.sha256 === right.sha256 && left.size === right.size && left.object_key === right.object_key;

export async function workspaceSnapshot(env: Env) {
  const value = await revision(env);
  return {
    revision: value.id,
    version: value.version,
    files: configFiles(value),
    attachments: Object.fromEntries(Object.entries(value.objects)
      .filter(([path]) => path.startsWith("files/"))
      .map(([path, meta]) => [path, { size: meta.size, sha256: meta.sha256, editable: readable(path, meta) }])),
  };
}

export async function workspaceFile(env: Env, revisionId: string, path: string) {
  const value = await revision(env, revisionId), meta = value.objects[path];
  if (!meta) throw new HTTPException(404, { message: "文件不存在" });
  if (!readable(path, meta)) throw new HTTPException(400, { message: "文件不可打开" });
  const text = await getCasText(env, meta.object_key, meta.sha256, meta.size);
  if (text === undefined) throw new HTTPException(400, { message: "文件不是可编辑文本" });
  return { text };
}

function assignChangeNumbers<T extends { id: string; createdAt: Date | string }>(rows: T[]): Map<string, number> {
  const ordered = [...rows].sort((a, b) => {
    const diff = new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    return diff !== 0 ? diff : a.id.localeCompare(b.id);
  });
  const numbers = new Map<string, number>();
  ordered.forEach((row, index) => numbers.set(row.id, index + 1));
  return numbers;
}

export async function workspaceChanges(env: Env) {
  const rows = await query<{ id: string; title: string; state: "pending" | "approved" | "closed"; submittedBy: string; createdAt: Date; version: string | null }>(env, "VIEW",
    'SELECT id::text,title,state,submitted_by AS "submittedBy",created_at AS "createdAt",version FROM release.workspace_changes()');
  const numbers = assignChangeNumbers(rows);
  return { changes: rows.map((row) => ({ ...row, number: numbers.get(row.id) ?? 0 })) };
}

type ChangeRow = { id: string; title: string; state: "pending" | "approved" | "closed"; submittedBy: string; createdAt: Date; baseId: string | null; revisionId: string; version: string | null; baseVersion: string | null };

async function changeRow(env: Env, id: string): Promise<ChangeRow> {
  const rows = await query<ChangeRow>(env, "VIEW",
    'SELECT id::text,title,state,submitted_by AS "submittedBy",created_at AS "createdAt",base_revision_id::text AS "baseId",revision_id::text AS "revisionId",version,base_version AS "baseVersion" FROM release.workspace_change($1::uuid)', [id]);
  if (!rows[0]) throw new HTTPException(404, { message: "变更不存在" });
  return rows[0];
}

function changedPath(before: Revision | undefined, after: Revision, path: string) {
  return Object.hasOwn(after.configs, path)
    ? JSON.stringify(before?.configs[path]) !== JSON.stringify(after.configs[path])
    : Object.hasOwn(before?.configs ?? {}, path)
      || ((Object.hasOwn(before?.objects ?? {}, path) || Object.hasOwn(after.objects, path)) && !equalMeta(before?.objects[path], after.objects[path]));
}

function changedPaths(before: Revision | undefined, after: Revision) {
  const paths = new Set([...Object.keys(before?.configs ?? {}), ...Object.keys(after.configs), ...Object.keys(before?.objects ?? {}), ...Object.keys(after.objects)]);
  return [...paths].filter((path) => changedPath(before, after, path)).sort();
}

export async function workspaceChange(env: Env, id: string, actor: string, canApprove: boolean, canEdit: boolean) {
  const [item, list] = await Promise.all([changeRow(env, id), workspaceChanges(env)]);
  const number = list.changes.find((row) => row.id === id)?.number ?? 0;
  const after = await revision(env, item.revisionId), before = item.baseId ? await revision(env, item.baseId) : undefined;
  const files = changedPaths(before, after).map((path) => ({ path, readable: path in (before?.configs ?? {}) || path in after.configs || readable(path, before?.objects[path]) || readable(path, after.objects[path]) }));
  return { ...item, number, files, canApprove: item.state === "pending" && canApprove, canClose: item.state === "pending" && (canApprove || (canEdit && item.submittedBy === actor)) };
}

export async function workspaceChangeFile(env: Env, id: string, path: string) {
  const item = await changeRow(env, id);
  const after = await revision(env, item.revisionId), before = item.baseId ? await revision(env, item.baseId) : undefined;
  if (!changedPath(before, after, path)) throw new HTTPException(404, { message: "变更中没有此文件" });
  const load = async (value?: Revision): Promise<string | null> => {
    if (!value) return null;
    if (path in value.configs) return `${JSON.stringify(value.configs[path], null, 2)}\n`;
    const meta = value.objects[path];
    if (!meta) return null;
    if (!readable(path, meta)) throw new HTTPException(400, { message: "文件不可打开" });
    const text = await getCasText(env, meta.object_key, meta.sha256, meta.size);
    if (text === undefined) throw new HTTPException(400, { message: "文件不是可编辑文本" });
    return text;
  };
  const [oldText, newText] = await Promise.all([load(before), load(after)]);
  return { before: oldText, after: newText };
}

function directModrinth(source: ResourceFile["source"]) {
  if (source.type === "modrinth") return source;
  if (source.type !== "url") return undefined;
  const url = new URL(source.url);
  if (url.hostname !== "cdn.modrinth.com") return undefined;
  const path = /^\/data\/([A-Za-z0-9]{8})\/versions\/([A-Za-z0-9]{8})\/([^/]+)$/.exec(url.pathname);
  let filename;
  try { filename = path && decodeURIComponent(path[3]); } catch { /* Invalid percent encoding. */ }
  if (!path || !filename || url.port || url.search || url.hash || /[/\\\p{Cc}]/u.test(filename) || !/\.jar$/i.test(filename)) {
    throw new HTTPException(400, { message: "Modrinth 下载地址必须指向固定版本的 JAR" });
  }
  return { type: "modrinth" as const, project: path[1], version: path[2], filename };
}

async function normalizeManifests(env: Env, files: Record<string, string>, objects: Record<string, ObjectMeta>, previousMods: unknown) {
  const oldMods = manifestSchema.parse(previousMods).artifacts;
  const referenced = new Set<string>(), retired = new Set<string>();
  for (const kind of manifestKinds) {
    const path = `${kind}.json`, manifest = manifestSchema.parse(JSON.parse(files[path]));
    let changed = false;
    for (const [key, bundle] of Object.entries(manifest.artifacts)) for (const file of bundle.files) {
      let { source, sha256, size } = file;
      if (source.type === "file") {
        const meta = objects[source.path];
        if (!meta || (sha256 !== undefined && sha256 !== meta.sha256) || (size !== undefined && size !== meta.size)) throw new HTTPException(400, { message: `${path}: 文件对象或校验值不匹配：${source.path}` });
        referenced.add(source.path);
        continue;
      }
      if (kind === "mods") {
        if (source.type === "modrinth_latest") {
          if (source.loader !== "fabric") throw new HTTPException(400, { message: "模组只支持 Fabric" });
          const url = `https://modrinth.com/mod/${encodeURIComponent(source.project)}`;
          const { resource } = await resolveResource({ url, loader: "fabric", gameVersion: source.game_version, mode: "locked" }, env);
          const pinned = resource?.origin;
          if (pinned?.type !== "modrinth" || !(resource?.sha256 || resource?.sha512)) throw new HTTPException(400, { message: "无法锁定 Modrinth 模组版本" });
          Object.assign(file, { origin: source, sha256: resource.sha256, sha512: resource.sha512, size: resource.size });
          source = pinned;
          changed = true;
        }
        const pinned = directModrinth(source);
        if (pinned) {
          if (!/^[A-Za-z0-9]{8}$/.test(pinned.project) || !/^[A-Za-z0-9]{8}$/.test(pinned.version)
              || pinned.filename.length > 255 || !/\.jar$/i.test(pinned.filename) || /[/\\\p{Cc}]/u.test(pinned.filename)) {
            throw new HTTPException(400, { message: "Modrinth 模组必须锁定项目、版本、文件与 SHA-256" });
          }
          if (!file.sha256) {
            const url = `https://cdn.modrinth.com/data/${pinned.project}/versions/${pinned.version}/${encodeURIComponent(pinned.filename)}`;
            Object.assign(file, await downloadLockedJar(url, undefined, file));
            changed = true;
          }
          if (file.source !== pinned) { file.source = pinned; changed = true; }
          const previous = Object.hasOwn(oldMods, key) && oldMods[key].files.find(({ target }) => target === file.target);
          if (previous && previous.source.type === "file") retired.add(previous.source.path);
          continue;
        }
      }
      if (source.type === "paper" || source.type === "fabric") {
        const loader = source.type === "fabric" ? "fabric" : source.project === "velocity" ? "velocity" : "paper";
        const resolved = await resolveResource({ url: corePages[loader], loader, gameVersion: source.game_version, mode: "locked" }, env);
        if (resolved.resource?.source.type === "url" && typeof resolved.resource.source.url === "string") {
          source = { type: "url", url: resolved.resource.source.url }; sha256 = resolved.resource.sha256; size = resolved.resource.size;
        }
      }
      if (!sha256 && !(source.type === "url" && file.origin?.type === "modrinth" && file.sha512 && directModrinth(source))) {
        throw new HTTPException(400, { message: `${path}: 请先锁定资源或上传到私有 CAS` });
      }
      let objectKey: string;
      if (source.type === "oss" && size !== undefined && sha256) objectKey = source.key;
      else if (source.type === "url" && kind !== "worlds" && file.target.endsWith(".jar")) {
        const directory = await mkdtemp(join(tmpdir(), "minigames-jar-"));
        try {
          const jar = join(directory, "resource.jar");
          ({ sha256, size } = await downloadLockedJar(source.url, jar, { sha256, sha512: file.sha512, size }));
          objectKey = `cas/sha256/${sha256.slice(0, 2)}/${sha256}.jar`;
          await putCasJar(env, objectKey, jar, size);
        }
        finally { await rm(directory, { recursive: true, force: true }); }
      } else throw new HTTPException(400, { message: `${path}: 请将资源上传到私有 CAS` });
      if (size === undefined || !sha256) throw new HTTPException(400, { message: `${path}: 缺少资源大小或校验值` });
      const objectPath = `depend/${sha256}/${objectKey.split("/").at(-1)}`;
      objects[objectPath] = { sha256, size, object_key: objectKey };
      referenced.add(objectPath);
      Object.assign(file, { origin: file.origin ?? file.source, source: { type: "file", path: objectPath }, sha256, size }); changed = true;
    }
    if (changed) files[path] = `${JSON.stringify(manifest, null, 2)}\n`;
  }
  for (const path of retired) if (!referenced.has(path)) delete objects[path];
}

async function storeRevision(env: Env, base: string, title: string, actor: string, configs: Record<string, unknown>, objects: Record<string, ObjectMeta>) {
  const id = randomUUID();
  try { await query(env, "SUBMITTER", "SELECT release.submit_workspace($1::uuid,$2::jsonb,$3::jsonb,$4::uuid,$5,$6)", [id, configs, objects, base, actor, title]); }
  catch (error) { fail(error); }
  return { id };
}

function renderSource(server: ServerDefinition, renderPath: string, exists: (path: string) => boolean) {
  const layers = server.files ?? [];
  for (let index = layers.length - 1; index >= 0; index--) {
    const { source, target } = layers[index], prefix = !target || target === "." ? "" : `${target}/`;
    if (!renderPath.startsWith(prefix)) continue;
    const candidate = `files/${source}/${renderPath.slice(prefix.length)}`;
    if (exists(candidate)) return candidate;
  }
}

async function loadAffectedTemplates(env: Env, base: Revision, files: Record<string, string>, objects: Record<string, ObjectMeta>) {
  for (const [path, raw] of Object.entries(files)) {
    if (!path.startsWith("servers/")) continue;
    const parsed = serverSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || !parsed.data.render_files?.length) continue;
    const server = parsed.data, previous = serverSchema.safeParse(base.configs[path]).data;
    for (const renderPath of server.render_files ?? []) {
      const current = renderSource(server, renderPath, (name) => Object.hasOwn(files, name) || Object.hasOwn(objects, name));
      if (!current || Object.hasOwn(files, current)) continue;
      const old = previous?.render_files?.includes(renderPath)
        ? renderSource(previous, renderPath, (name) => Object.hasOwn(base.objects, name)) : undefined;
      if (old === current) continue;
      const meta = objects[current];
      if (!readable(current, meta)) throw new HTTPException(400, { message: `${current}: 渲染模板必须为可读文本` });
      const text = await getCasText(env, meta.object_key, meta.sha256, meta.size);
      if (text === undefined) throw new HTTPException(400, { message: `${current}: 渲染模板必须为可读文本` });
      files[current] = text;
    }
  }
}

async function readRevisionText(env: Env, value: Revision | undefined, path: string): Promise<string | null> {
  if (!value) return null;
  if (Object.hasOwn(value.configs, path)) return `${JSON.stringify(value.configs[path], null, 2)}\n`;
  const meta = value.objects[path];
  if (!meta) return null;
  if (!readable(path, meta)) throw new HTTPException(400, { message: `${path}: 文件不可打开` });
  const text = await getCasText(env, meta.object_key, meta.sha256, meta.size);
  if (text === undefined) throw new HTTPException(400, { message: `${path}: 文件不是可编辑文本` });
  return text;
}

export async function submitWorkspaceChange(env: Env, input: ChangeInput, actor: string) {
  const base = await revision(env);
  const ancestor = base.id === input.revision ? base : await revision(env, input.revision);
  const files = configFiles(base), objects = { ...base.objects }, changed = new Set<string>();
  const conflicts: MergeConflict[] = [];

  for (const [path, incoming] of Object.entries(input.changes)) {
    const meta = Object.hasOwn(objects, path) ? objects[path] : undefined;
    const old = Object.hasOwn(files, path) ? files[path] : null;
    if (!editablePath(path) || (meta && !readable(path, meta))) throw new HTTPException(400, { message: `${path}: 文件不可编辑` });
    if (incoming !== null && (Buffer.byteLength(incoming) > maxEditableSize || incoming.includes("\0"))) throw new HTTPException(400, { message: `${path}: 必须是 512 KiB 以内的文本` });

    let body = incoming;
    if (base.id !== ancestor.id) {
      const ancestorText = await readRevisionText(env, ancestor, path);
      const currentText = await readRevisionText(env, base, path);
      const merged = mergeFileContent(path, ancestorText, currentText, incoming, {
        current: base.version ? `当前线上 v${base.version}` : "当前线上版本",
        incoming: "本次提交",
      });
      if (!merged.ok) {
        conflicts.push(merged.conflict);
        continue;
      }
      body = merged.content;
    }

    if (meta) {
      if (body !== null && Buffer.byteLength(body) === meta.size && createHash("sha256").update(body).digest("hex") === meta.sha256) continue;
      if (await getCasText(env, meta.object_key, meta.sha256, meta.size) === undefined) throw new HTTPException(400, { message: `${path}: 文件不是可编辑文本` });
    } else if (old === body) continue;
    changed.add(path);
    if (body === null) { delete files[path]; delete objects[path]; } else files[path] = body;
  }

  if (conflicts.length > 0) {
    throw new MergeConflictError("线上配置已更新，部分文件存在合并冲突，请解决后再提交", base.id, conflicts);
  }
  if (!changed.size) throw new HTTPException(400, { message: "没有配置改动" });
  if (!files["servers/Lobby.json"] || !files["servers/Proxy.json"]) throw new HTTPException(400, { message: "Lobby 和 Proxy 不能删除" });
  await loadAffectedTemplates(env, base, files, objects);
  const errors = validateSnapshot(files, Object.keys(objects).filter((path) => !(path in files)));
  if (errors.length) throw new HTTPException(400, { message: errors.join("\n") });
  await normalizeManifests(env, files, objects, base.configs["mods.json"]);
  const configs: Record<string, unknown> = {};
  for (const [path, body] of Object.entries(files)) if (!path.startsWith("files/")) configs[path] = JSON.parse(body);
  for (const path of changed) {
    const body = files[path];
    if (!path.startsWith("files/") || body === undefined) continue;
    const bytes = Buffer.from(body), sha256 = createHash("sha256").update(bytes).digest("hex");
    const object_key = `cas/sha256/${sha256.slice(0, 2)}/${sha256}.txt`;
    await putCasText(env, object_key, body);
    objects[path] = { sha256, size: bytes.length, object_key };
  }
  for (const [path, meta] of Object.entries(objects)) {
    const old = base.objects[path];
    if (path.startsWith("depend/") && !equalMeta(old, meta)) await requireCasObject(env, meta.object_key, meta.size);
  }
  return storeRevision(env, base.id, input.title, actor, configs, objects);
}

async function computeMergePlan(
  env: Env,
  ids: string[],
  resolutions: Record<string, string | null> = {},
) {
  if (ids.length === 0) throw new HTTPException(400, { message: "请至少选择一个待审批变更" });
  const uniqueIds = [...new Set(ids)];
  const [current, list] = await Promise.all([revision(env), workspaceChanges(env)]);
  const numberMap = new Map(list.changes.map((c) => [c.id, c.number]));
  const items = await Promise.all(uniqueIds.map((id) => changeRow(env, id)));
  for (const item of items) {
    if (item.state !== "pending") throw new HTTPException(409, { message: `变更 #${numberMap.get(item.id) ?? "?"} 不是待审批状态` });
  }
  // Order chronologically so earlier changes apply first
  items.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || a.id.localeCompare(b.id));

  const workingFiles = configFiles(current);
  const workingObjects: Record<string, ObjectMeta> = { ...current.objects };
  const removedDependPaths = new Set<string>();
  const changedTextPaths = new Set<string>();
  const allTouchedPaths = new Set<string>();
  const conflictMap = new Map<string, MergeConflict>();

  for (const item of items) {
    const num = numberMap.get(item.id) ?? 0;
    const after = await revision(env, item.revisionId);
    const before = item.baseId ? await revision(env, item.baseId) : undefined;
    const paths = changedPaths(before, after);

    for (const path of paths) {
      allTouchedPaths.add(path);
      const isText = path in (before?.configs ?? {}) || path in after.configs || readable(path, before?.objects[path]) || readable(path, after.objects[path]) || path in workingFiles;
      if (!isText) {
        const beforeMeta = before?.objects[path];
        const currentMeta = workingObjects[path];
        const afterMeta = after.objects[path];
        if (path.startsWith("depend/")) {
          // Content-addressed CAS objects are immutable: union additions and prune unreferenced removals after manifests merge.
          if (afterMeta) {
            workingObjects[path] = afterMeta;
            removedDependPaths.delete(path);
          } else if (beforeMeta) {
            removedDependPaths.add(path);
          }
          continue;
        }
        if (equalMeta(beforeMeta, afterMeta)) continue;
        if (equalMeta(beforeMeta, currentMeta) || equalMeta(currentMeta, afterMeta)) {
          if (afterMeta) workingObjects[path] = afterMeta;
          else delete workingObjects[path];
        } else {
          conflictMap.set(path, {
            path,
            base: null,
            current: null,
            incoming: null,
            merged: null,
            reason: `二进制资源 ${path} 在当前线上版本与 #${num} 中均有改动`,
          });
        }
        continue;
      }

      if (Object.hasOwn(resolutions, path)) {
        const resolved = resolutions[path];
        if (resolved === null) {
          delete workingFiles[path];
          delete workingObjects[path];
        } else {
          workingFiles[path] = resolved;
        }
        changedTextPaths.add(path);
        conflictMap.delete(path);
        continue;
      }

      const baseText = await readRevisionText(env, before, path);
      const currentText = Object.hasOwn(workingFiles, path)
        ? workingFiles[path]
        : await readRevisionText(env, current, path);
      const incomingText = await readRevisionText(env, after, path);

      const merged = mergeFileContent(path, baseText, currentText, incomingText, {
        current: current.version ? `当前线上 v${current.version}` : "当前线上版本",
        incoming: `#${num} ${item.title}`,
      });
      if (!merged.ok) {
        conflictMap.set(path, merged.conflict);
      } else {
        if (merged.content === null) {
          delete workingFiles[path];
          delete workingObjects[path];
        } else {
          workingFiles[path] = merged.content;
        }
        changedTextPaths.add(path);
      }
    }
  }

  for (const [path, resolved] of Object.entries(resolutions)) {
    if (!allTouchedPaths.has(path)) continue;
    if (resolved === null) {
      delete workingFiles[path];
      delete workingObjects[path];
    } else {
      workingFiles[path] = resolved;
    }
    changedTextPaths.add(path);
    conflictMap.delete(path);
  }

  return {
    current,
    items: items.map((item) => ({ ...item, number: numberMap.get(item.id) ?? 0 })),
    workingFiles,
    workingObjects,
    removedDependPaths,
    changedTextPaths,
    allTouchedPaths: [...allTouchedPaths].sort(),
    conflicts: [...conflictMap.values()],
  };
}

export async function previewMergeWorkspaceChanges(env: Env, ids: string[], _actor: string, canApprove: boolean) {
  const plan = await computeMergePlan(env, ids);
  return {
    targetBaseRevision: plan.current.id,
    targetBaseVersion: plan.current.version,
    changes: plan.items.map((item) => ({ id: item.id, number: item.number, title: item.title, submittedBy: item.submittedBy, baseVersion: item.baseVersion })),
    files: plan.allTouchedPaths,
    conflicts: plan.conflicts,
    canMerge: canApprove && plan.conflicts.length === 0,
  };
}

export async function mergeWorkspaceChanges(
  env: Env,
  input: { ids: string[]; bump: ReleaseBump; resolutions?: Record<string, string | null>; title?: string },
  actor: string,
) {
  const resolutions = input.resolutions ?? {};
  const plan = await computeMergePlan(env, input.ids, resolutions);
  if (plan.conflicts.length > 0) {
    throw new MergeConflictError("存在未解决的合并冲突", plan.current.id, plan.conflicts);
  }

  // Fast path: single up-to-date change with no manual resolutions
  if (plan.items.length === 1 && plan.items[0]!.baseId === plan.current.id && Object.keys(resolutions).length === 0) {
    return approveWorkspaceChange(env, plan.items[0]!.id, actor, input.bump);
  }

  const submitter = plan.items.find((item) => item.submittedBy !== actor)?.submittedBy ?? plan.items[0]!.submittedBy;

  const { current, workingFiles, workingObjects, removedDependPaths, changedTextPaths } = plan;
  if (!workingFiles["servers/Lobby.json"] || !workingFiles["servers/Proxy.json"]) {
    throw new HTTPException(400, { message: "Lobby 和 Proxy 不能删除" });
  }
  await loadAffectedTemplates(env, current, workingFiles, workingObjects);
  const errors = validateSnapshot(workingFiles, Object.keys(workingObjects).filter((path) => !(path in workingFiles)));
  if (errors.length) throw new HTTPException(400, { message: errors.join("\n") });
  await normalizeManifests(env, workingFiles, workingObjects, current.configs["mods.json"]);
  if (removedDependPaths.size > 0) {
    const referencedDepend = new Set<string>();
    for (const kind of manifestKinds) {
      const manifest = manifestSchema.parse(JSON.parse(workingFiles[`${kind}.json`]));
      for (const bundle of Object.values(manifest.artifacts)) {
        for (const file of bundle.files) {
          if (file.source.type === "file") referencedDepend.add(file.source.path);
        }
      }
    }
    for (const path of removedDependPaths) {
      if (!referencedDepend.has(path)) delete workingObjects[path];
    }
  }

  const configs: Record<string, unknown> = {};
  for (const [path, body] of Object.entries(workingFiles)) if (!path.startsWith("files/")) configs[path] = JSON.parse(body);
  for (const path of changedTextPaths) {
    const body = workingFiles[path];
    if (!path.startsWith("files/") || body === undefined) continue;
    const bytes = Buffer.from(body), sha256 = createHash("sha256").update(bytes).digest("hex");
    const object_key = `cas/sha256/${sha256.slice(0, 2)}/${sha256}.txt`;
    await putCasText(env, object_key, body);
    workingObjects[path] = { sha256, size: bytes.length, object_key };
  }
  for (const [path, meta] of Object.entries(workingObjects)) {
    const old = current.objects[path];
    if (path.startsWith("depend/") && !equalMeta(old, meta)) await requireCasObject(env, meta.object_key, meta.size);
  }

  const defaultTitle = plan.items.length === 1
    ? plan.items[0]!.title
    : `合并 ${plan.items.map((item) => `#${item.number}`).join("、")}`;
  const mergeTitle = (input.title?.trim() || defaultTitle).slice(0, 120);

  const { id: mergedId } = await storeRevision(env, current.id, mergeTitle, submitter, configs, workingObjects);
  const approved = await approveWorkspaceChange(env, mergedId, actor, input.bump);
  for (const item of plan.items) {
    await closeWorkspaceChange(env, item.id, actor, true).catch(() => undefined);
  }
  return { ...approved, id: mergedId };
}

export async function approveWorkspaceChange(env: Env, id: string, actor: string, bump: ReleaseBump = "patch") {
  try {
    const rows = await query<{ version: string }>(env, "APPROVER", "SELECT release.approve_workspace($1::uuid,$2,$3) AS version", [id, actor, bump]);
    return { ok: true as const, ...(rows[0]?.version ? { version: rows[0].version } : {}) };
  } catch (error) { fail(error); }
}

export async function closeWorkspaceChange(env: Env, id: string, actor: string, canApprove: boolean) {
  try { await query(env, canApprove ? "APPROVER" : "SUBMITTER", `SELECT release.${canApprove ? "close_workspace" : "close_own_workspace"}($1::uuid,$2)`, [id, actor]); return { ok: true as const }; } catch (error) { fail(error); }
}

export async function rollbackWorkspaceChange(env: Env, id: string, revisionId: string, actor: string) {
  const current = await revision(env);
  if (current.id !== revisionId || current.id !== id) throw new HTTPException(409, { message: "只能回滚当前已批准的生产版本" });
  const rows = await query<{ baseId: string | null }>(env, "VIEW", "SELECT base_revision_id::text AS \"baseId\" FROM release.workspace_change($1::uuid) WHERE state='approved'", [id]);
  const baseId = rows[0]?.baseId;
  if (!baseId) throw new HTTPException(409, { message: "首个生产版本没有可回滚的前序版本" });
  const target = await revision(env, baseId);
  return storeRevision(env, current.id, target.version ? `回滚至 ${target.version}` : "回滚至上一版", actor, target.configs, target.objects);
}
