import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectConfiguredPack, inspectPack, packUuid, repackConfigs, signerProfile, unpackConfigs, uploadPack } from "../ops/release/migrate-resource-packs.mjs";

vi.mock("@aws-sdk/client-s3", () => {
  const command = (name) => class { constructor(input) { this.input = input; this.name = name; } };
  return {
    AbortMultipartUploadCommand: command("abort"), CompleteMultipartUploadCommand: command("complete"),
    CreateMultipartUploadCommand: command("create"), GetObjectCommand: command("get"),
    HeadObjectCommand: command("head"), UploadPartCommand: command("part"),
  };
});
vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl: vi.fn(async (_client, request) => `https://oss.test/part/${request.input.PartNumber}`) }));

afterEach(() => vi.unstubAllGlobals());

function storedZip(name, body) {
  const nameBytes = Buffer.from(name), local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(body.length, 22); local.writeUInt16LE(nameBytes.length, 26);
  central.writeUInt32LE(0x02014b50); central.writeUInt32LE(body.length, 20); central.writeUInt32LE(body.length, 24); central.writeUInt16LE(nameBytes.length, 28);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(central.length + nameBytes.length, 12); end.writeUInt32LE(local.length + nameBytes.length + body.length, 16);
  return Buffer.concat([local, nameBytes, body, central, nameBytes, end]);
}

describe("resource pack migration", () => {
  it("uses the same DNS UUIDv5 and accepts min_format metadata", () => {
    expect(packUuid("python.org")).toBe("886313e1-3b8a-5372-9b90-0c9aee199e5d");
    const archive = storedZip("pack.mcmeta", Buffer.from(JSON.stringify({ pack: { min_format: [34, 42] } })));
    expect(inspectPack(archive)).toEqual({
      sha1: createHash("sha1").update(archive).digest("hex"),
      sha256: createHash("sha256").update(archive).digest("hex"),
      size: archive.length,
      pack_format: 34,
    });
  });

  it("accepts integer and singleton-array min_format and identifies invalid server paths", () => {
    expect(inspectPack(storedZip("pack.mcmeta", Buffer.from('{"pack":{"min_format":65,"max_format":1000}}'))).pack_format).toBe(65);
    expect(inspectPack(storedZip("pack.mcmeta", Buffer.from('{"pack":{"min_format":[65]}}'))).pack_format).toBe(65);
    expect(() => inspectConfiguredPack(storedZip("pack.mcmeta", Buffer.from('{"pack":{}}')), "servers/mantis.json")).toThrow("servers/mantis.json: pack.mcmeta");
  });

  it("accepts a configured signer profile name or UUID", () => {
    expect(signerProfile("OSCA")).toBe("OSCA");
    expect(signerProfile("11111111-1111-4111-8111-111111111111")).toBe("11111111-1111-4111-8111-111111111111");
    expect(() => signerProfile("profile/secret")).toThrow("UUID or name");
  });

  it("preserves snapshot wrapper data while changing only JSON config files", () => {
    const input = { revision: "fixture", files: { "servers/Lobby.json": "{\"name\":\"old\"}\n", "notes.txt": "unchanged" }, attachments: { x: 1 } };
    const source = unpackConfigs(input);
    const registry = { schema_version: 1, packs: {} };
    expect(repackConfigs(source, { "servers/Lobby.json": { name: "new" }, "resourcepacks.json": registry })).toEqual({
      revision: "fixture", files: {
        "servers/Lobby.json": "{\n  \"name\": \"new\"\n}\n", "notes.txt": "unchanged",
        "resourcepacks.json": JSON.stringify(registry, null, 2) + "\n",
      }, attachments: { x: 1 },
    });
  });

  it("rejects archives without a root pack.mcmeta", () => {
    expect(() => inspectPack(storedZip("nested/pack.mcmeta", Buffer.from("{}")))).toThrow("pack.mcmeta is missing");
  });

  it("uploads missing objects as ordered 8 MiB presigned multipart requests", async () => {
    const directory = await mkdtemp(join(tmpdir(), "pack-migration-")), file = join(directory, "pack.zip");
    const bytes = Buffer.alloc(8 * 1024 * 1024 + 1, 7);
    await writeFile(file, bytes);
    const sent = [];
    const client = { send: vi.fn(async (request) => {
      sent.push(request);
      if (request.name === "head") throw Object.assign(new Error("missing"), { name: "NotFound" });
      if (request.name === "create") return { UploadId: "upload-1" };
      return {};
    }) };
    const uploaded = [];
    vi.stubGlobal("fetch", vi.fn(async (url, init) => {
      uploaded.push({ url, size: init.body.length });
      return new Response(null, { status: 200, headers: { etag: `"part-${uploaded.length}"` } });
    }));
    try {
      await uploadPack(client, "packs", "shtechcraft/packs/GScard/a.zip", file, { size: bytes.length, sha1: "a".repeat(40) });
      expect(uploaded).toEqual([{ url: "https://oss.test/part/1", size: 8 * 1024 * 1024 }, { url: "https://oss.test/part/2", size: 1 }]);
      expect(sent.at(-1).input.MultipartUpload.Parts).toEqual([{ PartNumber: 1, ETag: "\"part-1\"" }, { PartNumber: 2, ETag: "\"part-2\"" }]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
});
