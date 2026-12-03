import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { recoverDirectModrinth } from "../ops/release/recover-direct-modrinth.mjs";

const revision = "11111111-1111-4111-8111-111111111111";
const bytes = new TextEncoder().encode("public mod jar");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const source = { type: "file", path: "depend/snapshot/mods/alias/1.2/alias.jar" };
const file = { target: "alias.jar", sha256, size: bytes.byteLength, source };
const manifest = (entry: object) => ({ schema_version: 1, artifacts: { "alias/1.2": { files: [entry] } } });
const approved = { "mods.json": manifest(file) };
const origins = {
  revision,
  changes: { "mods.json": JSON.stringify(manifest({ ...file, origin: { type: "modrinth_latest", project: "alias-slug", game_version: "1.2", loader: "fabric" } })) },
};
const url = "https://cdn.modrinth.com/data/Abc12345/versions/Def12345/upstream.jar";

function modrinthFetch(download = bytes, candidateUrl = url) {
  return vi.fn(async (input: string | URL) => String(input).startsWith("https://api.modrinth.com/")
    ? Response.json([{ id: "Def12345", project_id: "Abc12345", files: [{ filename: "upstream.jar", size: bytes.byteLength, hashes: { sha256 }, url: candidateUrl }] }])
    : new Response(download, { headers: { "content-length": String(download.byteLength) } }));
}

describe("recoverDirectModrinth", () => {
  it("pins canonical IDs only after downloading and hashing the compatible public file", async () => {
    const fetcher = modrinthFetch();
    const result = await recoverDirectModrinth(approved, origins, fetcher);
    const changed = JSON.parse(result.draft.changes["mods.json"]);

    expect(changed.artifacts["alias/1.2"].files[0]).toEqual({
      target: "alias.jar", sha256, size: bytes.byteLength,
      source: { type: "modrinth", project: "Abc12345", version: "Def12345", filename: "upstream.jar" },
    });
    expect(result.counts).toEqual({ eligible: 1, mapped: 1, unmapped: 0 });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("retains the alias unchanged when bytes differ or the candidate URL is not the standard CDN path", async () => {
    for (const fetcher of [modrinthFetch(new TextEncoder().encode("wrong payload")), modrinthFetch(bytes, "https://example.test/upstream.jar")]) {
      const result = await recoverDirectModrinth(approved, origins, fetcher);
      expect(JSON.parse(result.draft.changes["mods.json"]).artifacts["alias/1.2"].files[0]).toEqual({
        ...file, origin: JSON.parse(origins.changes["mods.json"]).artifacts["alias/1.2"].files[0].origin,
      });
      expect(result.counts).toEqual({ eligible: 1, mapped: 0, unmapped: 1 });
    }
  });
});
