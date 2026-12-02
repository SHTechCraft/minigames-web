import { sha1 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { api } from "../api";

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export async function hashBlob(blob: Blob, includeSha1 = false, onProgress?: (done: number) => void): Promise<{ sha256: string; sha1?: string }> {
  const h256 = sha256.create(), h1 = includeSha1 ? sha1.create() : undefined;
  for (let offset = 0; offset < blob.size; offset += 8 * 1024 * 1024) {
    const chunk = new Uint8Array(await blob.slice(offset, offset + 8 * 1024 * 1024).arrayBuffer());
    h256.update(chunk); h1?.update(chunk); onProgress?.(Math.min(blob.size, offset + chunk.length));
  }
  return { sha256: hex(h256.digest()), ...(h1 ? { sha1: hex(h1.digest()) } : {}) };
}

export async function hashPack(blob: Blob): Promise<{ sha1: string; sha256: string }> {
  const bytes = await blob.arrayBuffer();
  const [one, two] = await Promise.all([crypto.subtle.digest("SHA-1", bytes), crypto.subtle.digest("SHA-256", bytes)]);
  return { sha1: hex(new Uint8Array(one)), sha256: hex(new Uint8Array(two)) };
}

type Target = { profileName: "packs" | "cas"; objectKey: string };
type Signed = { exists?: boolean; objectKey: string; uploadUrl?: string; headers?: Record<string, string> };
type MultipartInit = { exists?: boolean; objectKey: string; uploadId?: string; partSize?: number };
type SignedParts = { parts: { partNumber: number; uploadUrl: string; headers?: Record<string, string> }[] };

async function put(url: string, body: Blob, headers?: Record<string, string>): Promise<Response> {
  const response = await fetch(url, { method: "PUT", headers, body });
  if (!response.ok) throw new Error(`上传失败（${response.status}）`);
  return response;
}

export async function uploadBlob(blob: Blob, target: Target, contentType: string, onProgress?: (done: number) => void): Promise<void> {
  const metadata = { ...target, contentType, contentLength: blob.size };
  if (blob.size < 100 * 1024 * 1024) {
    const signed = await api<Signed>("/api/assets/uploads/presign", metadata);
    if (signed.exists) { onProgress?.(blob.size); return; }
    if (!signed.uploadUrl) throw new Error("私有资源库未返回上传地址");
    await put(signed.uploadUrl, blob, signed.headers); onProgress?.(blob.size); return;
  }
  const initialized = await api<MultipartInit>("/api/assets/uploads/multipart", { ...metadata, action: "init" });
  if (initialized.exists) { onProgress?.(blob.size); return; }
  if (!initialized.uploadId) throw new Error("私有资源库未返回上传编号");
  const uploadId = initialized.uploadId;
  const partSize = initialized.partSize;
  try {
    if (!partSize || !Number.isSafeInteger(partSize) || partSize < 5 * 1024 * 1024) throw new Error("私有资源库返回了无效分片大小");
    const count = Math.ceil(blob.size / partSize);
    const parts: { partNumber: number; etag: string }[] = [];
    for (let first = 1; first <= count; first += 8) {
      const partNumbers = Array.from({ length: Math.min(8, count - first + 1) }, (_, i) => first + i);
      const signed = await api<SignedParts>("/api/assets/uploads/multipart", { ...target, uploadId, partNumbers, action: "sign-parts" });
      const byNumber = new Map(signed.parts.map((part) => [part.partNumber, part]));
      for (const partNumber of partNumbers) {
        const part = byNumber.get(partNumber);
        if (!part) throw new Error(`缺少第 ${partNumber} 段上传地址`);
        const start = (partNumber - 1) * partSize;
        const end = Math.min(blob.size, start + partSize);
        const response = await put(part.uploadUrl, blob.slice(start, end), part.headers);
        const etag = response.headers.get("ETag");
        if (!etag) throw new Error(`第 ${partNumber} 段未返回 ETag`);
        parts.push({ partNumber, etag });
        onProgress?.(end);
      }
    }
    await api("/api/assets/uploads/multipart", { ...target, uploadId, parts, action: "complete" });
  } catch (error) {
    try { await api("/api/assets/uploads/multipart", { ...target, uploadId, action: "abort" }); } catch { /* 原错误更有用 */ }
    throw error;
  }
}
