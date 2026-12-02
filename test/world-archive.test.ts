import { gunzipSync, strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { prepareWorldDirectory, prepareWorldFile } from "../src/assets/worldArchive";

describe("prepareWorldFile", () => {
  it("normalizes a wrapped ZIP to world/level.dat TAR.GZ", async () => {
    const input = new File([zipSync({ "download/level.dat": strToU8("level"), "download/region/r.0.0.mca": strToU8("region") }) as Uint8Array<ArrayBuffer>], "world.zip");
    const output = gunzipSync(new Uint8Array(await (await prepareWorldFile(input)).arrayBuffer()));
    expect(new TextDecoder().decode(output.subarray(0, 100)).replace(/\0.*$/, "")).toBe("world/level.dat");
  });

  it("keeps only the wrapped world and strips volatile player files", async () => {
    const input = new File([zipSync({
      "wrapper/world/level.dat": strToU8("level"), "wrapper/world/region/r.mca": strToU8("region"),
      "wrapper/world/playerdata/a.dat": strToU8("private"), "wrapper/world/session.lock": strToU8("lock"),
      "wrapper/world_nether/level.dat": strToU8("nether"),
    }) as Uint8Array<ArrayBuffer>], "world.zip");
    const output = gunzipSync(new Uint8Array(await (await prepareWorldFile(input)).arrayBuffer()));
    const text = new TextDecoder().decode(output);
    expect(text).toContain("world/region/r.mca");
    expect(text).not.toContain("playerdata");
    expect(text).not.toContain("world_nether");
  });

  it("rejects traversal and archives without level.dat", async () => {
    const traversal = new File([zipSync({ "../level.dat": strToU8("x") }) as Uint8Array<ArrayBuffer>], "world.zip");
    await expect(prepareWorldFile(traversal)).rejects.toThrow("不安全路径");
    const missing = new File([zipSync({ "world/readme.txt": strToU8("x") }) as Uint8Array<ArrayBuffer>], "world.zip");
    await expect(prepareWorldFile(missing)).rejects.toThrow("level.dat");
  });

  it("rejects an oversized directory before reading files", async () => {
    const large = { size: 1024 * 1024 * 1024 + 1, name: "level.dat", arrayBuffer: () => { throw new Error("must not read oversized file"); } } as File;
    await expect(prepareWorldDirectory([large])).rejects.toThrow("世界目录不能超过 1 GiB");
  });
});
