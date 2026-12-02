import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { describe, expect, it, vi } from "vitest";
import { presignReleaseObject, type OssUploadEnv } from "../worker/oss-upload.ts";
import { signPendingDownloads, type ReleaseSignerDb } from "../worker/release-signer.ts";

vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: vi.fn(async () => "https://download.example/signed?secret=hidden") }));

const env: OssUploadEnv = {
  OSS_CAS_ENDPOINT: "https://s3.oss-cn-hangzhou.aliyuncs.com",
  OSS_CAS_REGION: "cn-hangzhou",
  OSS_CAS_BUCKET: "cas-bucket",
  OSS_CAS_ACCESS_KEY_ID: "test-key",
  OSS_CAS_SECRET_ACCESS_KEY: "test-secret",
};
const key = `cas/sha256/aa/${"a".repeat(64)}.jar`;

describe("release download signer", () => {
  it("signs only keys claimed by the database and stores the short-lived result", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: "7", object_key: key }] })
      .mockResolvedValueOnce({ rows: [] });
    const db = { query } as unknown as ReleaseSignerDb;
    const sign = vi.fn(async () => ({ url: "https://download.example/signed", expiresAt: new Date("2030-01-01T00:00:00Z") }));

    await expect(signPendingDownloads(db, env, sign)).resolves.toBe(1);
    expect(sign).toHaveBeenCalledWith(env, key);
    expect(query).toHaveBeenNthCalledWith(1, "SELECT id::text, object_key FROM release.claim_downloads($1)", [50]);
    expect(query).toHaveBeenNthCalledWith(2, "SELECT release.complete_download($1::bigint,$2,$3)", ["7", "https://download.example/signed", new Date("2030-01-01T00:00:00Z")]);
  });

  it("rejects non-CAS keys before calling the SDK", async () => {
    await expect(presignReleaseObject(env, "arbitrary/private-key")).rejects.toThrow("Invalid release object key");
    await expect(presignReleaseObject(env, key.replace("/aa/", "/00/"))).rejects.toThrow("Invalid release object key");
    expect(getSignedUrl).not.toHaveBeenCalled();

    await presignReleaseObject(env, key.replace(".jar", ".tar.zst"));
    expect(vi.mocked(getSignedUrl).mock.calls[0]?.[1]).toBeInstanceOf(GetObjectCommand);
    expect((vi.mocked(getSignedUrl).mock.calls[0]?.[1] as GetObjectCommand).input.Key).toBe("shtechcraft/" + key.replace(".jar", ".tar.zst"));
  });
});
