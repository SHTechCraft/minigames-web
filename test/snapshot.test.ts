import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSnapshot } from "../worker/snapshot.ts";

const sha = (digit: string) => digit.repeat(40);
const repository = { owner: "owner", name: "repo", token: "token", tree: sha("a") };
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });

beforeEach(() => vi.restoreAllMocks());

describe("fetchSnapshot", () => {
  it("reads one recursive tree and deduplicates managed blobs", async () => {
    const calls: { url: string; body?: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: String(init?.body ?? "") });
      if (url.includes("/git/trees/")) return json({ tree: [
        { path: "cores.json", mode: "100644", type: "blob", sha: sha("1"), size: 2 },
        { path: "files/copy.json", mode: "100644", type: "blob", sha: sha("1"), size: 2 },
        { path: "files/map.mca", mode: "100644", type: "blob", sha: sha("2"), size: 4 },
        { path: "files/password.secret", mode: "100644", type: "blob", sha: sha("3"), size: 6 },
        { path: "depend/large.jar", mode: "100644", type: "blob", sha: sha("4"), size: 100_000_000 },
        { path: "files/link.txt", mode: "120000", type: "blob", sha: sha("5"), size: 12 },
      ] });
      return json({ data: { repository: { b0: { oid: sha("1"), byteSize: 2, isBinary: false, text: "{}" } } } });
    }));

    await expect(fetchSnapshot(repository)).resolves.toEqual({ files: { "cores.json": "{}", "files/copy.json": "{}" }, readOnly: ["files/map.mca"] });
    expect(calls.filter(({ url }) => url.includes("/git/trees/"))).toHaveLength(1);
    const query = JSON.parse(calls.find(({ url }) => url.endsWith("/graphql"))!.body!);
    expect(Object.values(query.variables).filter((value) => value === sha("1"))).toHaveLength(1);
    expect(query.query).not.toContain("b1:object");
  });

  it("makes large and binary managed files read-only without retaining content", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      if (String(input).includes("/git/trees/")) return json({ tree: [
        { path: "files/large.txt", mode: "100644", type: "blob", sha: sha("1"), size: 512 * 1024 + 1 },
        { path: "files/binary.txt", mode: "100644", type: "blob", sha: sha("2"), size: 2 },
      ] });
      return json({ data: { repository: { b0: { oid: sha("2"), byteSize: 2, isBinary: true, text: null } } } });
    }));
    await expect(fetchSnapshot(repository)).resolves.toEqual({ files: {}, readOnly: ["files/binary.txt", "files/large.txt"] });
  });

  it("rejects an oversized tree response before parsing it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { headers: { "content-length": String(16 * 1024 * 1024 + 1) } })));
    await expect(fetchSnapshot(repository)).rejects.toThrow("payload is too large");
  });
});
