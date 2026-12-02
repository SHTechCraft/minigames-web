import { CompleteMultipartUploadCommand, CreateMultipartUploadCommand, HeadObjectCommand, PutObjectCommand, S3Client, UploadPartCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { multipartUpload, presignUpload, requirePackObject, type OssUploadEnv } from "../worker/oss-upload";

vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: vi.fn(async (_client, command) => `https://upload.example/${command.constructor.name}`) }));

const env: OssUploadEnv = {
  OSS_PACKS_ENDPOINT: "https://s3.oss-cn-hangzhou.aliyuncs.com",
  OSS_PACKS_REGION: "cn-hangzhou",
  OSS_PACKS_BUCKET: "packs-bucket",
  OSS_PACKS_ACCESS_KEY_ID: "test-key",
  OSS_PACKS_SECRET_ACCESS_KEY: "test-secret",
  OSS_CAS_ENDPOINT: "https://s3.oss-cn-hangzhou.aliyuncs.com",
  OSS_CAS_REGION: "cn-hangzhou",
  OSS_CAS_BUCKET: "cas-bucket",
  OSS_CAS_ACCESS_KEY_ID: "test-key",
  OSS_CAS_SECRET_ACCESS_KEY: "test-secret",
};
const metadata = { profileName: "packs" as const, objectKey: `packs/demo/${"a".repeat(40)}.zip`, contentType: "application/zip", contentLength: 123 };
const missing = Object.assign(new Error("not found"), { $metadata: { httpStatusCode: 404 } });

afterEach(() => vi.restoreAllMocks());

describe("OSS direct uploads", () => {
  it("fails closed on missing or unsafe configuration", async () => {
    await expect(presignUpload({}, metadata)).rejects.toMatchObject({ status: 503 });
    await expect(presignUpload({ ...env, OSS_PACKS_ENDPOINT: "http://oss.example" }, metadata)).rejects.toMatchObject({ status: 503 });
    expect(vi.mocked(getSignedUrl)).not.toHaveBeenCalled();
  });

  it("deduplicates only an equal-sized object and rejects a collision", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValueOnce({ ContentLength: 123 });
    await expect(presignUpload(env, metadata)).resolves.toEqual({ exists: true, objectKey: metadata.objectKey });
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(HeadObjectCommand);

    send.mockResolvedValueOnce({ ContentLength: 124 });
    await expect(presignUpload(env, metadata)).rejects.toMatchObject({ status: 409 });
  });

  it("presigns a conditional browser PUT after a 404 HEAD", async () => {
    vi.spyOn(S3Client.prototype, "send").mockRejectedValueOnce(missing);
    const result = await presignUpload(env, metadata);
    expect(result).toMatchObject({ exists: false, headers: { "Content-Type": "application/zip", "If-None-Match": "*" } });
    const command = vi.mocked(getSignedUrl).mock.calls[0]?.[1];
    expect(command).toBeInstanceOf(PutObjectCommand);
    const put = command as PutObjectCommand;
    expect(put.input).toMatchObject({ Bucket: "packs-bucket", Key: "shtechcraft/" + metadata.objectKey, ContentLength: 123, IfNoneMatch: "*" });
  });

  it("initializes 100 MiB multipart uploads with 16 MiB parts and batch-signs parts", async () => {
    const contentLength = 100 * 1024 ** 2;
    const send = vi.spyOn(S3Client.prototype, "send")
      .mockRejectedValueOnce(missing)
      .mockResolvedValueOnce({ UploadId: "opaque-upload-id" });
    await expect(multipartUpload(env, { ...metadata, contentLength, action: "init" })).resolves.toEqual({
      exists: false, objectKey: metadata.objectKey, uploadId: "opaque-upload-id", partSize: 16 * 1024 ** 2,
    });
    expect(send.mock.calls[1]?.[0]).toBeInstanceOf(CreateMultipartUploadCommand);

    vi.mocked(getSignedUrl).mockClear();
    const signed = await multipartUpload(env, { profileName: "packs", objectKey: metadata.objectKey, uploadId: "opaque-upload-id", partNumbers: [1, 2], action: "sign-parts" });
    expect("parts" in signed && signed.parts.map(({ partNumber }) => partNumber)).toEqual([1, 2]);
    expect(vi.mocked(getSignedUrl).mock.calls.every(([, command]) => command instanceof UploadPartCommand)).toBe(true);
  });

  it("distinguishes forbidden HEAD and missing linked pack objects", async () => {
    const forbidden = Object.assign(new Error("forbidden"), { $metadata: { httpStatusCode: 403 } });
    vi.spyOn(S3Client.prototype, "send").mockRejectedValueOnce(forbidden);
    await expect(presignUpload(env, metadata)).rejects.toBe(forbidden);

    vi.spyOn(S3Client.prototype, "send").mockRejectedValueOnce(missing);
    await expect(requirePackObject(env, metadata.objectKey)).rejects.toMatchObject({ status: 404 });
  });

  it("rejects a completed-object collision and preserves the returned ETags when completing", async () => {
    const input = {
      profileName: metadata.profileName, objectKey: metadata.objectKey, uploadId: "upload", action: "complete" as const,
      parts: [{ partNumber: 1, etag: '"OSS-ETAG-A"' }, { partNumber: 2, etag: '"OSS-ETAG-B"' }],
    };
    const send = vi.spyOn(S3Client.prototype, "send").mockResolvedValueOnce({ ContentLength: 100 });
    await expect(multipartUpload(env, input)).rejects.toMatchObject({ status: 409 });
    expect(send).toHaveBeenCalledTimes(1);
    await expect(multipartUpload(env, { ...input, parts: [input.parts[1]!] })).rejects.toMatchObject({ status: 400 });
    send.mockRejectedValueOnce(missing).mockResolvedValueOnce({});
    await expect(multipartUpload(env, input)).resolves.toEqual({ exists: false, objectKey: metadata.objectKey });
    const completed = send.mock.lastCall?.[0];
    expect(completed).toBeInstanceOf(CompleteMultipartUploadCommand);
    expect((completed as CompleteMultipartUploadCommand).input.MultipartUpload?.Parts).toEqual([
      { PartNumber: 1, ETag: '"OSS-ETAG-A"' }, { PartNumber: 2, ETag: '"OSS-ETAG-B"' },
    ]);
  });
});
