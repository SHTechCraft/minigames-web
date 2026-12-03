import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { privateJarId } from "../src/assets/private-jar.ts";

const digest = "a".repeat(64);

describe("privateJarId", () => {
  it("prefers canonical Fabric and plugin metadata IDs", () => {
    expect(privateJarId(zipSync({ "fabric.mod.json": strToU8('{"id":"fabric_api"}') }), "renamed.jar", digest)).toBe("fabric_api");
    expect(privateJarId(zipSync({ "paper-plugin.yml": strToU8("name: PaperPlugin\n") }), "renamed.jar", digest)).toBe("PaperPlugin");
    expect(privateJarId(zipSync({ "plugin.yml": strToU8("name: 'LegacyPlugin'\n") }), "renamed.jar", digest)).toBe("LegacyPlugin");
  });

  it("uses a valid filename and digest fallback for missing or invalid metadata", () => {
    expect(privateJarId(undefined, "My private plugin.jar", digest)).toBe(`My-private-plugin-${digest.slice(0, 16)}`);
    expect(privateJarId(zipSync({ "fabric.mod.json": strToU8('{"id":"invalid id"}') }), "plugin.jar", "b".repeat(64))).toBe(`plugin-${"b".repeat(16)}`);
  });
});
