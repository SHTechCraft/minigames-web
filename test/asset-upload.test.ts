import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadBlob } from "../src/assets/upload";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

describe("uploadBlob", () => {
  it("skips PUT when the object already exists", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ exists: true, objectKey: "cas/key" }), { headers: { "Content-Type": "application/json" } })) as typeof fetch;
    await uploadBlob(new Blob(["x"]), { profileName: "cas", objectKey: "cas/key" }, "application/octet-stream");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("sends bytes straight to the presigned storage endpoint", async () => {
    globalThis.fetch = vi.fn(async (input) => String(input).startsWith("/api/")
      ? new Response(JSON.stringify({ exists: false, objectKey: "cas/key", uploadUrl: "https://uploads.example/object" }), { headers: { "Content-Type": "application/json" } })
      : new Response(null, { status: 200 })) as typeof fetch;
    await uploadBlob(new Blob(["x"]), { profileName: "cas", objectKey: "cas/key" }, "application/octet-stream");
    expect(globalThis.fetch).toHaveBeenLastCalledWith("https://uploads.example/object", expect.objectContaining({ method: "PUT" }));
  });

  const partSize = 16 * 1024 ** 2;
  const file = { size: partSize * 9 + 10, slice: (start: number, end: number) => new Blob([`${start}:${end}`]) } as Blob;
  const target = { profileName: "cas", objectKey: "cas/key" } as const;

  it("signs the next batch only when needed and completes with original ETags", async () => {
    const batches: number[][] = [];
    const uploaded: number[] = [];
    let completed: unknown;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (!String(url).startsWith("/api/")) {
        const part = Number(new URL(String(url)).pathname.slice(1));
        uploaded.push(part);
        return new Response(null, { headers: { ETag: `"Part-${part}"` } });
      }
      const body = JSON.parse(String(init?.body));
      if (body.action === "init") return Response.json({ exists: false, uploadId: "oss-upload-id", partSize });
      if (body.action === "sign-parts") {
        expect(uploaded.length).toBe(batches.flat().length);
        batches.push(body.partNumbers);
        return Response.json({ parts: body.partNumbers.map((partNumber: number) => ({ partNumber, uploadUrl: `https://oss.example/${partNumber}` })) });
      }
      if (body.action !== "complete") throw new Error(`unexpected ${body.action}`);
      completed = body.parts;
      return Response.json({ ok: true });
    });
    const progress = vi.fn();
    await uploadBlob(file, target, "application/gzip", progress);
    expect(batches).toEqual([[1, 2, 3, 4, 5, 6, 7, 8], [9, 10]]);
    expect(completed).toEqual(uploaded.map((partNumber) => ({ partNumber, etag: `"Part-${partNumber}"` })));
    expect(progress).toHaveBeenLastCalledWith(file.size);
  });

  it("aborts an incomplete upload if CORS does not expose the ETag", async () => {
    const actions: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      if (!String(url).startsWith("/api/")) return new Response(null, { status: 200 });
      const body = JSON.parse(String(init?.body));
      actions.push(body.action);
      if (body.action === "init") return Response.json({ exists: false, uploadId: "oss-upload-id", partSize });
      if (body.action === "sign-parts") return Response.json({ parts: [{ partNumber: 1, uploadUrl: "https://oss.example/1" }] });
      return Response.json({ ok: true });
    });
    await expect(uploadBlob(file, target, "application/gzip")).rejects.toThrow("ETag");
    expect(actions).toEqual(["init", "sign-parts", "abort"]);
  });
});
