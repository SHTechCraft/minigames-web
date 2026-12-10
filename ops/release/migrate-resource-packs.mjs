#!/usr/bin/env node
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { inflateRawSync } from "node:zlib";
import { pathToFileURL } from "node:url";

const MAX_PACK_SIZE = 512 * 1024 * 1024;
const MAX_MCMETA_SIZE = 1024 * 1024;
const MAX_ZIP_ENTRIES = 100_000;
const DNS_NAMESPACE = Buffer.from("6ba7b8109dad11d180b400c04fd430c8", "hex");
const SHA1 = /^[0-9a-f]{40}$/;
const SERVER_PATH = /^servers\/([A-Za-z0-9_-]+)\.json$/;

function fail(message) { throw new Error(message); }
function json(value) { return JSON.stringify(value, null, 2) + "\n"; }
async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, json(value), { mode: 0o600 });
  await rename(temporary, path);
}

export function packUuid(packId) {
  const digest = createHash("sha1").update(DNS_NAMESPACE).update(packId).digest();
  digest[6] = (digest[6] & 0x0f) | 0x50;
  digest[8] = (digest[8] & 0x3f) | 0x80;
  const hex = digest.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function unpackConfigs(input) {
  if (input && typeof input === "object" && input.files && typeof input.files === "object") {
    const configs = Object.entries(input.files).filter(([path]) => SERVER_PATH.test(path) || path === "resourcepacks.json");
    return { shape: "snapshot", root: input, configs: Object.fromEntries(configs.map(([path, body]) => {
      if (typeof body !== "string") fail(`${path}: snapshot file is not text`);
      try { return [path, JSON.parse(body)]; } catch { fail(`${path}: invalid JSON`); }
    })) };
  }
  const configs = input?.configs && typeof input.configs === "object" ? input.configs : input;
  if (!configs || typeof configs !== "object" || Array.isArray(configs)) fail("input must be a configs export or snapshot");
  return { shape: input?.configs === configs ? "workspace" : "configs", root: input, configs: structuredClone(configs) };
}

export function repackConfigs(source, configs) {
  if (source.shape === "snapshot") {
    const files = { ...source.root.files };
    for (const [path, value] of Object.entries(configs)) if (JSON.stringify(source.configs[path]) !== JSON.stringify(value)) files[path] = json(value);
    return { ...source.root, files };
  }
  if (source.shape === "workspace") return { ...source.root, configs };
  return configs;
}

function sourcePacks(configs, allowedHosts) {
  const packs = [];
  for (const [path, server] of Object.entries(configs)) {
    const match = SERVER_PATH.exec(path);
    if (!match || !server || typeof server !== "object") continue;
    const properties = server.properties;
    const raw = properties?.["resource-pack"]?.trim();
    if (!raw) continue;
    const expectedSha1 = properties["resource-pack-sha1"]?.trim().toLowerCase();
    if (!SHA1.test(expectedSha1 ?? "")) fail(`${path}: resource-pack-sha1 is required and must be exact`);
    let url;
    try { url = new URL(raw.replace(/^https\\:/i, "https:")); } catch { fail(`${path}: invalid resource-pack URL`); }
    if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443" || url.search || url.hash || !allowedHosts.has(url.hostname)) fail(`${path}: resource pack must use an allowed credential-free HTTPS host`);
    packs.push({ path, packId: match[1], url: url.href, expectedSha1 });
  }
  return packs;
}

function packFormat(metadata) {
  const pack = metadata?.pack;
  let value = pack?.pack_format;
  if (value === undefined) value = Array.isArray(pack?.min_format) ? pack.min_format.length >= 1 && pack.min_format.length <= 2 ? pack.min_format[0] : undefined : pack?.min_format;
  if (!Number.isInteger(value) || value <= 0) fail("pack.mcmeta has no valid pack_format/min_format");
  return value;
}

export function inspectPack(buffer) {
  if (buffer.length > MAX_PACK_SIZE) fail("resource pack exceeds size limit");
  let eocd = -1;
  for (let offset = buffer.length - 22, floor = Math.max(0, buffer.length - 65_557); offset >= floor; offset--) if (buffer.readUInt32LE(offset) === 0x06054b50) { eocd = offset; break; }
  if (eocd < 0) fail("invalid ZIP end record");
  const entries = buffer.readUInt16LE(eocd + 10), directorySize = buffer.readUInt32LE(eocd + 12), directoryOffset = buffer.readUInt32LE(eocd + 16);
  if (entries > MAX_ZIP_ENTRIES || directoryOffset + directorySize > eocd) fail("invalid or excessive ZIP directory");
  let offset = directoryOffset, found;
  for (let index = 0; index < entries; index++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) fail("invalid ZIP directory entry");
    const flags = buffer.readUInt16LE(offset + 8), method = buffer.readUInt16LE(offset + 10), compressed = buffer.readUInt32LE(offset + 20), uncompressed = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28), extraLength = buffer.readUInt16LE(offset + 30), commentLength = buffer.readUInt16LE(offset + 32), localOffset = buffer.readUInt32LE(offset + 42);
    const end = offset + 46 + nameLength + extraLength + commentLength;
    if (end > buffer.length) fail("invalid ZIP directory bounds");
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    if (name === "pack.mcmeta") {
      if (found) fail("duplicate pack.mcmeta");
      if (flags & 1 || ![0, 8].includes(method) || uncompressed > MAX_MCMETA_SIZE || compressed > MAX_MCMETA_SIZE) fail("unsupported pack.mcmeta entry");
      if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) fail("invalid pack.mcmeta local entry");
      const localName = buffer.readUInt16LE(localOffset + 26), localExtra = buffer.readUInt16LE(localOffset + 28), start = localOffset + 30 + localName + localExtra;
      if (start + compressed > buffer.length) fail("invalid pack.mcmeta data bounds");
      const bytes = buffer.subarray(start, start + compressed);
      found = method === 0 ? bytes : inflateRawSync(bytes, { maxOutputLength: MAX_MCMETA_SIZE });
      if (found.length !== uncompressed) fail("pack.mcmeta size mismatch");
    }
    offset = end;
  }
  if (!found) fail("pack.mcmeta is missing");
  let metadata;
  try { metadata = JSON.parse(found.toString("utf8")); } catch { fail("pack.mcmeta is invalid JSON"); }
  return { sha1: createHash("sha1").update(buffer).digest("hex"), sha256: createHash("sha256").update(buffer).digest("hex"), size: buffer.length, pack_format: packFormat(metadata) };
}

export function inspectConfiguredPack(buffer, path) {
  try { return inspectPack(buffer); }
  catch (error) { fail(`${path}: ${error instanceof Error ? error.message : String(error)}`); }
}

async function writeDownload(body, destination) {
  const temporary = `${destination}.${process.pid}.part`;
  await rm(temporary, { force: true });
  try {
    await pipeline(body, createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
    await rename(temporary, destination);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function download(pack, destination) {
  const response = await fetch(pack.url, { redirect: "manual", signal: AbortSignal.timeout(120_000) });
  if (!response.ok || response.status >= 300 && response.status < 400 || !response.body) fail(`${pack.path}: download failed (${response.status})`);
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_PACK_SIZE) fail(`${pack.path}: resource pack exceeds size limit`);
  await writeDownload(Readable.fromWeb(response.body), destination);
}

async function downloadExistingPack(s3, bucket, pack, destination) {
  const { GetObjectCommand } = await import("@aws-sdk/client-s3");
  const key = `shtechcraft/packs/${pack.packId}/${pack.expectedSha1}.zip`;
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    await writeDownload(object.Body, destination);
    return { etag: object.ETag };
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404 || error?.name === "NotFound" || error?.name === "NoSuchKey") return false;
    throw error;
  }
}

export async function prepare({ inputPath, statePath, workDir, allowedHosts = [], preferOss = false }) {
  if (!allowedHosts.length) fail("at least one allowed source host is required (--allow-host or LEGACY_PACKS_HOSTS)");
  const source = unpackConfigs(JSON.parse(await readFile(inputPath, "utf8")));
  const packs = sourcePacks(source.configs, new Set(allowedHosts));
  const state = existsSync(statePath) ? JSON.parse(await readFile(statePath, "utf8")) : { version: 1, input: resolve(inputPath), packs: {} };
  if (state.version !== 1 || state.input !== resolve(inputPath)) fail("state belongs to a different input");
  await mkdir(workDir, { recursive: true });
  const bucket = preferOss && process.env.OSS_PACKS_BUCKET;
  const client = bucket ? await s3Client() : undefined;
  for (const pack of packs) {
    const previous = state.packs[pack.packId];
    if (previous && previous.source_url === pack.url && previous.sha1 === pack.expectedSha1 && existsSync(previous.file)) continue;
    const file = resolve(workDir, `${pack.packId}-${pack.expectedSha1}.zip`);
    let existing;
    if (!existsSync(file)) existing = client && await downloadExistingPack(client, bucket, pack, file);
    if (!existsSync(file)) await download(pack, file);
    const details = inspectConfiguredPack(await readFile(file), pack.path);
    if (details.sha1 !== pack.expectedSha1) fail(`${pack.path}: downloaded SHA-1 does not match configured resource-pack-sha1`);
    const registered = source.configs["resourcepacks.json"]?.packs?.[pack.packId];
    state.packs[pack.packId] = {
      source_path: pack.path, source_url: pack.url, file, uuid: packUuid(pack.packId), ...details,
      ...(existing?.etag ? { object_etag: existing.etag } : {}),
      ...(registered?.sha1 === details.sha1 && registered.uuid === packUuid(pack.packId) ? { link_id: registered.link_id, url: registered.url, updated_at: registered.updated_at } : {}),
    };
    await atomicJson(statePath, state);
  }
  if (Object.keys(state.packs).length !== packs.length) fail("state contains an incomplete pack set");
  return state;
}

function signerOrigin(raw) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) fail("S3_SIGNER_BASE_URL must be a credential-free HTTPS origin");
  return url.origin;
}

export function signerProfile(value = process.env.S3_SIGNER_PROFILE ?? "packs") {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) fail("signer profile must be a UUID or name");
  return value;
}

async function signerRequest(origin, key, path = "", body) {
  const apiKey = process.env.S3_SIGNER_API_KEY;
  if (!apiKey?.startsWith("s3s_")) fail("S3_SIGNER_API_KEY must be an s3s_ service key");
  const response = await fetch(`${origin}/api/v1/links${path}`, { method: body ? "POST" : "GET", redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { Authorization: `Bearer ${apiKey}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body && JSON.stringify(body) });
  if (!response.ok) { if (!body && response.status === 404) return undefined; fail(`signer request failed (${response.status})`); }
  const link = (await response.json())?.link;
  let url;
  try { url = new URL(link?.downloadUrl); } catch { fail("signer returned an invalid link URL"); }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(link?.id ?? "") || link?.objectKey !== key || link.bucket !== process.env.OSS_PACKS_BUCKET || link.validUntil !== null || link.maxDownloads !== null || link.isArchive || link.isDisabled || link.isExpired || url.protocol !== "https:" || url.username || url.password || url.search || url.hash) fail("signer returned a mismatched or non-permanent link");
  return { id: link.id, url: url.href };
}

export async function uploadPack(s3, bucket, key, file, expected) {
  const { AbortMultipartUploadCommand, CompleteMultipartUploadCommand, CreateMultipartUploadCommand, GetObjectCommand, HeadObjectCommand, UploadPartCommand } = await import("@aws-sdk/client-s3");
  let head;
  try { head = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key })); } catch (error) { if (error?.$metadata?.httpStatusCode !== 404 && error?.name !== "NotFound" && error?.name !== "NoSuchKey") throw error; }
  if (head) {
    if (Number(head.ContentLength) !== expected.size) fail(`existing OSS object has unexpected size: ${key}`);
    if (expected.object_etag && head.ETag === expected.object_etag) return;
    const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const hash = createHash("sha256");
    for await (const chunk of object.Body) hash.update(chunk);
    if (hash.digest("hex") !== expected.sha256) fail(`existing OSS object has unexpected SHA-256: ${key}`);
    return;
  }
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  const created = await s3.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: "application/zip", Metadata: { sha1: expected.sha1 } }));
  if (!created.UploadId) fail(`OSS did not return a multipart upload ID: ${key}`);
  try {
    const bytes = await readFile(file), parts = [], partSize = 8 * 1024 * 1024;
    for (let offset = 0, partNumber = 1; offset < bytes.length; offset += partSize, partNumber++) {
      const body = bytes.subarray(offset, Math.min(offset + partSize, bytes.length));
      const url = await getSignedUrl(s3, new UploadPartCommand({ Bucket: bucket, Key: key, UploadId: created.UploadId, PartNumber: partNumber }), { expiresIn: 900 });
      const response = await fetch(url, { method: "PUT", body, redirect: "manual", signal: AbortSignal.timeout(120_000) });
      const etag = response.headers.get("etag");
      if (!response.ok || !etag) fail(`OSS multipart part ${partNumber} failed (${response.status})`);
      parts.push({ PartNumber: partNumber, ETag: etag });
    }
    await s3.send(new CompleteMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: created.UploadId, MultipartUpload: { Parts: parts } }));
  } catch (error) {
    await s3.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: created.UploadId })).catch(() => undefined);
    throw error;
  }
}

async function s3Client() {
  const { S3Client } = await import("@aws-sdk/client-s3");
  const prefix = "OSS_PACKS_", endpoint = new URL(process.env[prefix + "ENDPOINT"]);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !["", "/"].includes(endpoint.pathname)) fail("OSS_PACKS_ENDPOINT must be a credential-free HTTPS origin");
  return new S3Client({ endpoint: endpoint.origin, region: process.env[prefix + "REGION"], forcePathStyle: process.env[prefix + "FORCE_PATH_STYLE"]?.toLowerCase() === "true", requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED", credentials: { accessKeyId: process.env[prefix + "ACCESS_KEY_ID"], secretAccessKey: process.env[prefix + "SECRET_ACCESS_KEY"], ...(process.env[prefix + "SESSION_TOKEN"] ? { sessionToken: process.env[prefix + "SESSION_TOKEN"] } : {}) } });
}

export async function publish({ inputPath, statePath, outputPath, linksPath, profile }) {
  const source = unpackConfigs(JSON.parse(await readFile(inputPath, "utf8")));
  const state = JSON.parse(await readFile(statePath, "utf8"));
  if (linksPath) {
    const links = JSON.parse(await readFile(linksPath, "utf8"));
    for (const [packId, linkId] of Object.entries(links)) {
      if (!state.packs[packId] || typeof linkId !== "string") fail(`invalid existing link mapping for ${packId}`);
      if (state.packs[packId].link_id && state.packs[packId].link_id !== linkId) fail(`existing link mapping conflicts for ${packId}`);
      state.packs[packId].link_id = linkId;
    }
    await atomicJson(statePath, state);
  }
  const expected = sourcePacks(source.configs, new Set(Object.values(state.packs).map((pack) => new URL(pack.source_url).hostname)));
  if (expected.length !== Object.keys(state.packs).length) fail("state does not exactly cover configured packs");
  const bucket = process.env.OSS_PACKS_BUCKET;
  if (!bucket) fail("OSS_PACKS_BUCKET is required");
  const client = await s3Client(), origin = signerOrigin(process.env.S3_SIGNER_BASE_URL), profileName = signerProfile(profile);
  for (const pack of expected) {
    const item = state.packs[pack.packId];
    if (!item || item.source_path !== pack.path || item.source_url !== pack.url || item.sha1 !== pack.expectedSha1 || !existsSync(item.file) || (await stat(item.file)).size !== item.size) fail(`${pack.path}: prepared state is stale or incomplete`);
    const verified = inspectConfiguredPack(await readFile(item.file), pack.path);
    if (verified.sha1 !== item.sha1 || verified.sha256 !== item.sha256 || verified.pack_format !== item.pack_format) fail(`${pack.path}: prepared archive changed`);
    const objectKey = `shtechcraft/packs/${pack.packId}/${item.sha1}.zip`;
    await uploadPack(client, bucket, objectKey, item.file, item);
    let link = item.link_id ? await signerRequest(origin, objectKey, `/${item.link_id}`) : undefined;
    if (!link) {
      link = await signerRequest(origin, objectKey, "", { profile: profileName, objectKey, validForSeconds: null, downloadFilename: `${pack.packId}.zip` });
      item.link_id = link.id;
    }
    item.url = link.url;
    item.updated_at ??= new Date().toISOString();
    await atomicJson(statePath, state);
  }
  const configs = structuredClone(source.configs), registry = configs["resourcepacks.json"] ?? { schema_version: 1, packs: {} };
  if (registry.schema_version !== 1 || !registry.packs || typeof registry.packs !== "object") fail("resourcepacks.json has an unsupported shape");
  for (const pack of expected) {
    const item = state.packs[pack.packId], server = configs[pack.path], properties = server.properties;
    registry.packs[pack.packId] = { uuid: item.uuid, sha1: item.sha1, sha256: item.sha256, size: item.size, pack_format: item.pack_format, link_id: item.link_id, url: item.url, updated_at: item.updated_at };
    properties["resource-pack"] = item.url; properties["resource-pack-id"] = item.uuid; properties["resource-pack-sha1"] = item.sha1;
  }
  configs["resourcepacks.json"] = registry;
  await atomicJson(outputPath, repackConfigs(source, configs));
}

function options(argv) {
  const result = { allowedHosts: [] };
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index], value = argv[index + 1];
    if (!key?.startsWith("--") || value === undefined) fail("arguments must be --name value pairs");
    if (key === "--allow-host") result.allowedHosts.push(value); else result[key.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
  }
  return result;
}

async function main() {
  const [mode, ...args] = process.argv.slice(2), option = options(args);
  if (!option.input || !option.state) fail("--input and --state are required");
  const envHosts = (process.env.LEGACY_PACKS_HOSTS ?? "").split(",").map((value) => value.trim()).filter(Boolean);
  if (mode === "prepare") await prepare({ inputPath: option.input, statePath: option.state, workDir: option.workDir ?? dirname(option.state), allowedHosts: option.allowedHosts.length ? option.allowedHosts : envHosts, preferOss: option.preferOss === "true" });
  else if (mode === "publish") { if (!option.output) fail("--output is required"); await publish({ inputPath: option.input, statePath: option.state, outputPath: option.output, linksPath: option.links, profile: option.signerProfile }); }
  else fail("usage: migrate-resource-packs.mjs prepare|publish --input FILE --state FILE [--allow-host HOST|--work-dir DIR|--prefer-oss true|--links FILE|--signer-profile NAME|--output FILE]");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
