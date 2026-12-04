import { describe, expect, it } from "vitest";
import { mergeFileContent } from "../shared/merge.ts";

describe("three-way merge engine", () => {
  it("merges non-overlapping text changes automatically", () => {
    const base = "line1\nline2\nline3\nline4\n";
    const current = "line1-a\nline2\nline3\nline4\n";
    const incoming = "line1\nline2\nline3\nline4-b\n";
    const result = mergeFileContent("files/Lobby/test.yml", base, current, incoming);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.content).toBe("line1-a\nline2\nline3\nline4-b\n");
    }
  });

  it("merges disjoint JSON key updates cleanly", () => {
    const base = JSON.stringify({ memory: { initial_mib: 1024, maximum_mib: 2048 }, nogui: true }, null, 2) + "\n";
    const current = JSON.stringify({ memory: { initial_mib: 2048, maximum_mib: 2048 }, nogui: true }, null, 2) + "\n";
    const incoming = JSON.stringify({ memory: { initial_mib: 1024, maximum_mib: 4096 }, nogui: true }, null, 2) + "\n";
    const result = mergeFileContent("servers/Bingo.json", base, current, incoming);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(JSON.parse(result.content!)).toEqual({
        memory: { initial_mib: 2048, maximum_mib: 4096 },
        nogui: true,
      });
    }
  });

  it("surfaces conflict markers when both sides edit the same lines differently", () => {
    const base = "port=25565\nmotd=hello\n";
    const current = "port=25566\nmotd=hello\n";
    const incoming = "port=25567\nmotd=hello\n";
    const result = mergeFileContent("files/Lobby/server.properties", base, current, incoming);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.conflict.merged).toContain("<<<<<<<");
      expect(result.conflict.merged).toContain("port=25566");
      expect(result.conflict.merged).toContain("port=25567");
    }
  });

  it("reports conflict when one side deletes and the other modifies", () => {
    const result = mergeFileContent("files/Lobby/a.yml", "a: 1\n", null, "a: 2\n");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.conflict.current).toBeNull();
      expect(result.conflict.incoming).toBe("a: 2\n");
    }
  });
});
