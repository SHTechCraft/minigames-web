import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { preparePackArchive } from "../src/assets/packArchive";

const metadata = (pack: unknown = { pack_format: 34, supported_formats: { min_inclusive: 32, max_inclusive: 42 } }) => strToU8(JSON.stringify({ pack }));

describe("preparePackArchive", () => {
  it("strips one enclosing directory", () => {
    const result = preparePackArchive(zipSync({ "download/pack.mcmeta": metadata(), "download/assets/demo/a.txt": strToU8("a") }));
    expect(Object.keys(unzipSync(result.bytes)).sort()).toEqual(["assets/demo/a.txt", "pack.mcmeta"]);
    expect(result.packFormat).toBe(34);
  });

  it("accepts modern supported format metadata", () => {
    expect(preparePackArchive(zipSync({ "pack.mcmeta": metadata({ pack_format: 50, supported_formats: [45, 57] }) })).metadata.pack.supported_formats).toEqual([45, 57]);
  });

  it("rejects missing or invalid metadata", () => {
    expect(() => preparePackArchive(zipSync({ "assets/a": strToU8("x") }))).toThrow("pack.mcmeta");
    expect(() => preparePackArchive(zipSync({ "pack.mcmeta": strToU8("{") }))).toThrow("JSON");
    expect(() => preparePackArchive(zipSync({ "pack.mcmeta": metadata({ pack_format: 0 }) }))).toThrow("pack_format");
  });

  it("rejects traversal entries", () => {
    const archive = zipSync({ "pack.mcmeta": metadata(), "../escape.txt": strToU8("x") });
    expect(() => preparePackArchive(archive)).toThrow("不安全路径");
  });
});
