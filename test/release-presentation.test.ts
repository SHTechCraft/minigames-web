import { describe, expect, it } from "vitest";
import { findRegisteredPack, packReferenceKey, readPackReference } from "../shared/resource-pack-references.ts";
import { nextReleaseVersion } from "../shared/release-version.ts";
import type { ResourcePack } from "../shared/schema.ts";

describe("release presentation", () => {
  it("increments the selected component and resets lower version components", () => {
    expect(nextReleaseVersion("1.2.9", "patch")).toBe("1.2.10");
    expect(nextReleaseVersion("1.2.9", "minor")).toBe("1.3.0");
    expect(nextReleaseVersion("1.2.9", "major")).toBe("2.0.0");
    expect(nextReleaseVersion(null, "patch")).toBe("1.0.0");
  });

  it("shows legacy link data without inventing a registration", () => {
    const properties = { "resource-pack": " https\\://files.example/legacy.zip#ignored ", "resource-pack-sha1": "A".repeat(40) };
    const ref = readPackReference(properties);
    expect(ref).toEqual({ url: "https://files.example/legacy.zip", sha1: "a".repeat(40) });
    const registered: Record<string, ResourcePack> = { lobby: {
      ...ref!, sha1: ref!.sha1!, sha256: "b".repeat(64), pack_format: 12, size: 50,
      uuid: "22222222-2222-4222-8222-222222222222", link_id: "fixture", updated_at: "2026-12-03T00:00:00Z",
    } };
    expect(findRegisteredPack({}, ref!)).toBeUndefined();
    expect(findRegisteredPack(registered, ref!)).toBe("lobby");
    const unknown = readPackReference({ ...properties, "resource-pack-sha1": "unknown" });
    expect(unknown?.sha1).toBe(null);
    expect(packReferenceKey(unknown!)).not.toBe(packReferenceKey(ref!));
    expect(readPackReference({ "resource-pack": "https://user:password@files.example/legacy.zip" })).toBeUndefined();
  });
});
