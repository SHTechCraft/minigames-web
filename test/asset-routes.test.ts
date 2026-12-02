import { HeadObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assets } from "../worker/assets";

const storage = {
  OSS_PACKS_ENDPOINT: "https://s3.oss-cn-shanghai.aliyuncs.com",
  OSS_PACKS_BUCKET: "private-test-packs", OSS_PACKS_REGION: "cn-shanghai",
  OSS_PACKS_ACCESS_KEY_ID: "test-key", OSS_PACKS_SECRET_ACCESS_KEY: "test-secret",
  OSS_CAS_ENDPOINT: "https://s3.oss-cn-shanghai.aliyuncs.com",
  OSS_CAS_BUCKET: "private-test-cas", OSS_CAS_REGION: "cn-shanghai",
  OSS_CAS_ACCESS_KEY_ID: "test-key", OSS_CAS_SECRET_ACCESS_KEY: "test-secret",
};
const env = { ...storage, S3_SIGNER_BASE_URL: "https://signer.example", S3_SIGNER_API_KEY: "s3s_test" };
const objectKey = `packs/Lobby/${"a".repeat(40)}.zip`;
const id = "7d7bcdb1-77d1-4b71-a4d3-d1c5b50c5ffa";
const downloadUrl = `https://download.example/${id}`;
const link = {
  id, downloadUrl, objectKey: "shtechcraft/" + objectKey, bucket: storage.OSS_PACKS_BUCKET, validUntil: null, maxDownloads: null,
  isArchive: false, isDisabled: false, isExpired: false,
};
const head = () => vi.spyOn(S3Client.prototype, "send").mockResolvedValue({ ContentLength: 10 });
const json = (body: unknown) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const createLink = (existingLinkId?: string) => assets.request("/links", json({ objectKey, contentLength: 10, existingLinkId }), env);

afterEach(() => vi.restoreAllMocks());

describe("OSS and s3-signer integration", () => {
  it("presigns a browser PUT to OSS without a signer key", async () => {
    const send = vi.spyOn(S3Client.prototype, "send").mockRejectedValue({ $metadata: { httpStatusCode: 404 } });
    const signerFetch = vi.spyOn(globalThis, "fetch");
    const type = "application/java-archive";
    const key = `cas/sha256/ab/ab${"c".repeat(62)}.jar`;
    const r = await assets.request("/uploads/presign", json({ profileName: "cas", objectKey: key, contentType: type, contentLength: 10 }), { ...storage, OSS_CAS_FORCE_PATH_STYLE: "true" });
    expect(r.status).toBe(200);
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(HeadObjectCommand);
    const result = await r.json();
    expect(result.headers).toEqual({ "Content-Type": type, "If-None-Match": "*" });
    const signed = new URL(result.uploadUrl);
    expect(signed.hostname).toBe("s3.oss-cn-shanghai.aliyuncs.com");
    expect(signed.pathname).toBe(`/${storage.OSS_CAS_BUCKET}/shtechcraft/${key}`);
    expect(signed.searchParams.get("X-Amz-SignedHeaders")?.split(";")).toEqual(expect.arrayContaining(["host", "if-none-match", "content-length", "content-type"]));
    expect(signerFetch).not.toHaveBeenCalled();
    const wrong = await assets.request("/uploads/presign", json({ profileName: "cas", objectKey: key.replace("/ab/", "/00/"), contentType: type, contentLength: 10 }), storage);
    expect(wrong.status).toBe(400);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("creates a permanent v1 link only for an uploaded object", async () => {
    head().mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } });
    const signerFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ url: downloadUrl, link }, { status: 201 }));
    expect((await createLink()).status).toBe(404);
    expect(signerFetch).not.toHaveBeenCalled();
    const r = await createLink();
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ id, url: downloadUrl });
    const [[url, request]] = signerFetch.mock.calls;
    expect(String(url)).toBe("https://signer.example/api/v1/links");
    expect(new Headers(request?.headers).get("authorization")).toBe("Bearer s3s_test");
    expect(JSON.parse(String(request?.body))).toEqual({ profile: "packs", objectKey: "shtechcraft/" + objectKey, validForSeconds: null, downloadFilename: "Lobby.zip" });
  });

  it("creates the link with the configured OSS profile", async () => {
    head();
    const signerFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ link }, { status: 201 }));
    const response = await assets.request("/links", json({ objectKey, contentLength: 10 }), { ...env, S3_SIGNER_PROFILE: "OSCA" });
    expect(response.status).toBe(201);
    expect(JSON.parse(String(signerFetch.mock.calls[0]?.[1]?.body)).profile).toBe("OSCA");
  });

  it("reuses an existing matching permanent short link", async () => {
    head();
    const signerFetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ link }));
    const r = await createLink(id);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ id, url: downloadUrl });
    expect(signerFetch.mock.calls.map(([url, request]) => [String(url), request?.method])).toEqual([[`https://signer.example/api/v1/links/${id}`, "GET"]]);
  });

  it("recreates a deleted link but rejects a mismatched bucket in the response", async () => {
    head();
    const signerFetch = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ link: { ...link, bucket: "different-bucket" } }, { status: 201 }));
    expect((await createLink(id)).status).toBe(502);
    expect(signerFetch.mock.calls.map(([, request]) => request?.method)).toEqual(["GET", "POST"]);
  });
});
