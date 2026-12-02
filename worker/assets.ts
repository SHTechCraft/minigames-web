import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { multipartUpload, presignUpload, requirePackObject, storageKey } from "./oss-upload.ts";
import type { Bindings } from "./session.ts";
import { forward, serviceUrl } from "./services.ts";

const packsKey = z.string().max(250).regex(/^packs\/[A-Za-z0-9_-]+\/[a-f0-9]{40}\.zip$/);
const casKey = z.string().regex(/^cas\/sha256\/([a-f0-9]{2})\/\1[a-f0-9]{62}\.(?:tar\.zst|tar\.gz|jar)$/);
const target = { profileName: z.enum(["packs", "cas"]), objectKey: z.string().max(250) };
const contentLength = z.number().int().min(1).max(5 * 1024 ** 3);
const metadata = {
  contentLength,
  contentType: z.string().max(255).regex(/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/),
};
const uploadId = z.string().min(1).max(2048);
const partNumber = z.number().int().min(1).max(10_000);
const multipart = z.discriminatedUnion("action", [
  z.strictObject({ ...target, ...metadata, action: z.literal("init") }),
  z.strictObject({ ...target, uploadId, partNumbers: z.array(partNumber).min(1).max(128), action: z.literal("sign-parts") }),
  z.strictObject({ ...target, uploadId, parts: z.array(z.strictObject({ partNumber, etag: z.string().min(1).max(1024) })).min(1).max(1024), action: z.literal("complete") }),
  z.strictObject({ ...target, uploadId, action: z.literal("abort") }),
]);

function assertTarget({ profileName, objectKey }: z.infer<z.ZodObject<typeof target>>) {
  const allowed = profileName === "packs"
    ? packsKey.safeParse(objectKey).success
    : casKey.safeParse(objectKey).success;
  if (!allowed) throw new HTTPException(400, { message: "对象路径与存储配置不匹配" });
}

const linkSchema = z.object({ link: z.object({
  id: z.uuid(),
  bucket: z.string(),
  objectKey: z.string(),
  downloadUrl: z.url({ protocol: /^https$/ }).refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash;
  }),
  validUntil: z.string().nullable(),
  maxDownloads: z.number().nullable(),
  isArchive: z.boolean(),
  isDisabled: z.boolean(),
  isExpired: z.boolean(),
}) });

async function signer(env: Bindings, path: string, payload?: { profile: string; objectKey: string; validForSeconds: null; downloadFilename: string }) {
  if (!env.S3_SIGNER_BASE_URL || !env.S3_SIGNER_API_KEY?.startsWith("s3s_")) throw new HTTPException(503, { message: "材质包签名服务未配置" });
  const headers = { Authorization: "Bearer " + env.S3_SIGNER_API_KEY };
  const raw = await forward(serviceUrl(env.S3_SIGNER_BASE_URL, "/api/v1/links" + path), payload
    ? { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(payload) }
    : { method: "GET", headers }, "材质包签名服务未连接", 20_000);
  const parsed = linkSchema.safeParse(raw);
  if (!parsed.success) throw new HTTPException(502, { message: "签名服务返回了无效下载链接" });
  return parsed.data.link;
}

function isUsableLink(link: z.infer<typeof linkSchema>["link"], env: Bindings, objectKey: string) {
  return link.objectKey === storageKey(objectKey) && link.bucket === env.OSS_PACKS_BUCKET
    && link.validUntil === null && link.maxDownloads === null && !link.isArchive && !link.isDisabled && !link.isExpired;
}

export const assets = new Hono<{ Bindings: Bindings }>();
assets.post("/uploads/presign", async (c) => {
  const payload = z.strictObject({ ...target, ...metadata }).parse(await c.req.json());
  assertTarget(payload);
  return c.json(await presignUpload(c.env, payload));
});
assets.post("/uploads/multipart", async (c) => {
  const payload = multipart.parse(await c.req.json());
  assertTarget(payload);
  return c.json(await multipartUpload(c.env, payload));
});
assets.post("/links", async (c) => {
  const { objectKey, contentLength: size, existingLinkId } = z.strictObject({
    objectKey: packsKey, contentLength, existingLinkId: z.uuid().optional(),
  }).parse(await c.req.json());
  await requirePackObject(c.env, objectKey, size);
  if (existingLinkId) {
    try {
      const link = await signer(c.env, "/" + existingLinkId);
      if (link.id === existingLinkId && isUsableLink(link, c.env, objectKey)) return c.json({ id: link.id, url: link.downloadUrl });
    } catch (error) {
      if (!(error instanceof HTTPException) || error.status !== 404) throw error;
    }
  }
  const link = await signer(c.env, "", { profile: c.env.S3_SIGNER_PROFILE || "packs", objectKey: storageKey(objectKey), validForSeconds: null, downloadFilename: objectKey.split("/")[1] + ".zip" });
  if (!isUsableLink(link, c.env, objectKey)) throw new HTTPException(502, { message: "签名服务的 Profile 或链接配置不匹配" });
  return c.json({ id: link.id, url: link.downloadUrl }, 201);
});
