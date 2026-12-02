import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type CompletedPart,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { HTTPException } from "hono/http-exception";

export type OssUploadEnv = Partial<Record<`${"OSS_PACKS" | "OSS_CAS"}_${"ENDPOINT" | "REGION" | "BUCKET" | "ACCESS_KEY_ID" | "SECRET_ACCESS_KEY" | "SESSION_TOKEN" | "FORCE_PATH_STYLE"}`, string>>;
type Target = { profileName: "packs" | "cas"; objectKey: string };
type Metadata = Target & { contentType: string; contentLength: number };
type MultipartInput =
  | (Metadata & { action: "init" })
  | (Target & { action: "sign-parts"; uploadId: string; partNumbers: number[] })
  | (Target & { action: "complete"; uploadId: string; parts: { partNumber: number; etag: string }[] })
  | (Target & { action: "abort"; uploadId: string });

const MiB = 1024 ** 2;
const MAX_SIZE = 5 * 1024 ** 3;
const clients = new Map<string, S3Client>();

function storage(env: OssUploadEnv, profileName: Target["profileName"]) {
  const prefix = profileName === "packs" ? "OSS_PACKS" : "OSS_CAS";
  const value = (name: string) => env[`${prefix}_${name}` as keyof OssUploadEnv];
  const endpoint = value("ENDPOINT"), region = value("REGION"), bucket = value("BUCKET");
  const accessKeyId = value("ACCESS_KEY_ID"), secretAccessKey = value("SECRET_ACCESS_KEY");
  if (!endpoint || !region || !bucket || !accessKeyId || !secretAccessKey) throw new HTTPException(503, { message: "对象存储未配置" });
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new HTTPException(503, { message: "对象存储地址无效" }); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new HTTPException(503, { message: "对象存储地址必须是无凭据、无路径的 HTTPS 源地址" });
  }
  const clientKey = [url.href, region, accessKeyId, value("SESSION_TOKEN") || "", value("FORCE_PATH_STYLE")].join("\0");
  let client = clients.get(clientKey);
  if (!client) {
    client = new S3Client({
      endpoint: url.href,
      region,
      forcePathStyle: value("FORCE_PATH_STYLE") === "true",
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      credentials: { accessKeyId, secretAccessKey, ...(value("SESSION_TOKEN") ? { sessionToken: value("SESSION_TOKEN") } : {}) },
    });
    clients.set(clientKey, client);
  }
  return { bucket, client };
}

function checkTarget(input: Target) {
  if (!input.objectKey.startsWith(`${input.profileName}/`)) throw new HTTPException(400, { message: "对象路径和存储桶不匹配" });
}

export const storageKey = (objectKey: string) => `shtechcraft/${objectKey}`;

function statusCode(error: unknown): number | undefined {
  if (!error || typeof error !== "object" || !("$metadata" in error)) return undefined;
  const metadata = error.$metadata;
  if (!metadata || typeof metadata !== "object" || !("httpStatusCode" in metadata)) return undefined;
  return typeof metadata.httpStatusCode === "number" ? metadata.httpStatusCode : undefined;
}

async function readObject(client: S3Client, bucket: string, key: string) {
  try {
    return await client.send(new HeadObjectCommand({ Bucket: bucket, Key: storageKey(key) }));
  } catch (error) {
    if (statusCode(error) !== 404) throw error;
    return undefined;
  }
}

async function exists(client: S3Client, bucket: string, input: Metadata): Promise<boolean> {
  const object = await readObject(client, bucket, input.objectKey);
  if (!object) return false;
  if (object.ContentLength !== input.contentLength) throw new HTTPException(409, { message: "对象路径已存在但大小不同" });
  return true;
}

export async function requirePackObject(env: OssUploadEnv, objectKey: string, contentLength?: number): Promise<void> {
  checkTarget({ profileName: "packs", objectKey });
  const { client, bucket } = storage(env, "packs");
  const object = await readObject(client, bucket, objectKey);
  if (!object) throw new HTTPException(404, { message: "对象不存在" });
  if (contentLength !== undefined && object.ContentLength !== contentLength) {
    throw new HTTPException(409, { message: "对象路径已存在但大小不同" });
  }
}
export async function requireCasObject(env: OssUploadEnv, objectKey: string, contentLength?: number) {
  checkTarget({ profileName: "cas", objectKey });
  const { client, bucket } = storage(env, "cas");
  const object = await readObject(client, bucket, objectKey);
  if (!object) throw new HTTPException(400, { message: "私有 CAS 对象不存在" });
  if (contentLength !== undefined && object.ContentLength !== contentLength) throw new HTTPException(409, { message: "CAS 对象大小与配置不一致" });
  return { size: object.ContentLength ?? 0, contentType: object.ContentType ?? "application/octet-stream" };
}

export async function putCasText(env: OssUploadEnv, objectKey: string, body: string): Promise<void> {
  const bytes = Buffer.from(body);
  checkTarget({ profileName: "cas", objectKey });
  const { client, bucket } = storage(env, "cas");
  if (await exists(client, bucket, { profileName: "cas", objectKey, contentType: "text/plain; charset=utf-8", contentLength: bytes.length })) return;
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: storageKey(objectKey), Body: bytes, ContentType: "text/plain; charset=utf-8", ContentLength: bytes.length, IfNoneMatch: "*" }));
}

export async function putCasJar(env: OssUploadEnv, objectKey: string, path: string, contentLength: number): Promise<void> {
  const { client, bucket } = storage(env, "cas");
  const contentType = "application/java-archive";
  if (await exists(client, bucket, { profileName: "cas", objectKey, contentType, contentLength })) return;
  const body = createReadStream(path);
  try {
    await client.send(new PutObjectCommand({ Bucket: bucket, Key: storageKey(objectKey), Body: body, ContentType: contentType, ContentLength: contentLength, IfNoneMatch: "*" }));
  } finally { body.destroy(); }
}

export async function getCasText(env: OssUploadEnv, objectKey: string, expectedDigest: string, size: number): Promise<string | undefined> {
  checkTarget({ profileName: "cas", objectKey });
  const { client, bucket } = storage(env, "cas");
  const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: storageKey(objectKey) }), { abortSignal: AbortSignal.timeout(15_000) });
  if (!result.Body || result.ContentLength !== size) throw new HTTPException(502, { message: "配置文本对象大小不符" });
  const bytes = await result.Body.transformToByteArray();
  if (createHash("sha256").update(bytes).digest("hex") !== expectedDigest) throw new HTTPException(502, { message: "配置文本对象校验失败" });
  if (bytes.includes(0)) return undefined;
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { return undefined; }
}


export async function presignUpload(env: OssUploadEnv, input: Metadata) {
  checkTarget(input);
  const { client, bucket } = storage(env, input.profileName);
  if (await exists(client, bucket, input)) return { exists: true, objectKey: input.objectKey };
  const headers = { "Content-Type": input.contentType, "If-None-Match": "*" };
  const uploadUrl = await getSignedUrl(client, new PutObjectCommand({
    Bucket: bucket, Key: storageKey(input.objectKey), ContentType: input.contentType, ContentLength: input.contentLength, IfNoneMatch: "*",
  }), { expiresIn: 900, signableHeaders: new Set(["content-type", "content-length", "if-none-match"]) });
  return { exists: false, objectKey: input.objectKey, uploadUrl, headers };
}

export async function presignReleaseObject(env: OssUploadEnv, objectKey: string, expiresIn = 900) {
  if (!/^cas\/sha256\/([0-9a-f]{2})\/\1[0-9a-f]{62}(?:\.[A-Za-z0-9._-]{1,48})?$/.test(objectKey)) {
    throw new Error("Invalid release object key");
  }
  const { client, bucket } = storage(env, "cas");
  const url = await getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: storageKey(objectKey) }), { expiresIn });
  return { url, expiresAt: new Date(Date.now() + expiresIn * 1000) };
}

export async function multipartUpload(env: OssUploadEnv, input: MultipartInput) {
  checkTarget(input);
  const { client, bucket } = storage(env, input.profileName);
  const common = { Bucket: bucket, Key: storageKey(input.objectKey) };
  if (input.action === "init") {
    if (input.contentLength < 100 * MiB || input.contentLength > MAX_SIZE) throw new HTTPException(400, { message: "分段上传大小超出范围" });
    if (await exists(client, bucket, input)) return { exists: true, objectKey: input.objectKey };

    const result = await client.send(new CreateMultipartUploadCommand({ ...common, ContentType: input.contentType }));
    if (!result.UploadId) throw new Error("对象存储未返回上传编号");
    const partSize = Math.max(16 * MiB, Math.ceil(input.contentLength / 10_000 / MiB) * MiB);
    return { exists: false, objectKey: input.objectKey, uploadId: result.UploadId, partSize };
  }
  if (input.action === "sign-parts") {
    const parts = await Promise.all(input.partNumbers.map(async (partNumber) => ({
      partNumber,
      uploadUrl: await getSignedUrl(client, new UploadPartCommand({ ...common, UploadId: input.uploadId, PartNumber: partNumber }), { expiresIn: 900 }),
    })));
    return { parts };
  }
  if (input.action === "complete") {
    const Parts: CompletedPart[] = input.parts.map(({ partNumber, etag }) => ({ PartNumber: partNumber, ETag: etag }));
    if (Parts.some((part, index) => part.PartNumber !== index + 1)) {
      throw new HTTPException(400, { message: "分片编号必须从 1 开始连续递增" });
    }
    if (await readObject(client, bucket, input.objectKey)) {
      throw new HTTPException(409, { message: "对象已存在，请重试以复用现有文件" });
    }
    await client.send(new CompleteMultipartUploadCommand({ ...common, UploadId: input.uploadId, MultipartUpload: { Parts } }));
    return { exists: false, objectKey: input.objectKey };
  }
  await client.send(new AbortMultipartUploadCommand({ ...common, UploadId: input.uploadId }));
  return { exists: false, objectKey: input.objectKey };
}
