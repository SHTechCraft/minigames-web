import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchSnapshot } = vi.hoisted(() => ({ fetchSnapshot: vi.fn() }));
vi.mock("../worker/snapshot.ts", () => ({ fetchSnapshot }));
vi.mock("../shared/schema.ts", () => ({
  editablePath: (path: string) => path === "cores.json" || path.startsWith("files/"),
  validateSnapshot: () => [],
}));
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
import { openChange, rollbackChange } from "../worker/github.ts";
const repository = { owner: "owner", name: "repo", token: "token", branch: "trunk", revision: "a".repeat(40), tree: "tree-old" };

beforeEach(() => {
  vi.restoreAllMocks();
  fetchSnapshot.mockReset().mockResolvedValue({ files: { "cores.json": "{}", "files/old.txt": "old" }, readOnly: [] });
});

describe("openChange", () => {
  it("creates one base tree and commit before moving the console branch", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/graphql")) return json({ data: { repository: { viewerPermission: "ADMIN", defaultBranchRef: { name: "trunk", target: { oid: repository.revision, tree: { oid: repository.tree } } } } } });
      if (url.endsWith("/git/refs") && init?.method === "POST") return json({});
      if (url.endsWith("/git/trees")) return json({ sha: "tree-new" });
      if (url.endsWith("/git/commits")) return json({ sha: "commit-new" });
      if (url.includes("/git/refs/heads/") && init?.method === "PATCH") return json({ object: { sha: "commit-new" } });
      if (url.endsWith("/pulls")) return json({ number: 42 });
      throw new Error(`Unexpected request ${url}`);
    }));
    await expect(openChange(repository, { revision: repository.revision, title: "Edit files", changes: { "cores.json": "{\"ok\":true}", "files/old.txt": null } })).resolves.toBe(42);
    const tree = calls.find((call) => call.url.endsWith("/git/trees"));
    expect(JSON.parse(String(tree?.init?.body))).toEqual({ base_tree: "tree-old", tree: [
      { path: "cores.json", mode: "100644", type: "blob", content: "{\"ok\":true}" },
      { path: "files/old.txt", mode: "100644", type: "blob", sha: null },
    ] });
    expect(calls.map((call) => call.url.split("/repos/owner/repo")[1] ?? "/graphql")).toEqual(["/graphql", "/git/refs", "/git/trees", "/git/commits", "/graphql", expect.stringMatching(/^\/git\/refs\/heads\/console%2F/), "/pulls"]);
  });
});

describe("rollbackChange", () => {
  it("loads historical snapshots from each commit's verified tree", async () => {
    const merged = "b".repeat(40), parent = "c".repeat(40);
    const snapshotRepos: { revision: string; tree: string; paths?: Set<string> }[] = [];
    fetchSnapshot.mockImplementation(async (repo) => {
      snapshotRepos.push(repo);
      return { files: { "cores.json": repo.tree === "tree-parent" ? "{\"old\":true}" : "{}" }, readOnly: [] };
    });
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/graphql")) return json({ data: { repository: { viewerPermission: "ADMIN", defaultBranchRef: { name: "trunk", target: { oid: repository.revision, tree: { oid: repository.tree } } } } } });
      if (url.endsWith("/pulls/7")) return json({ number: 7, title: "change", state: "closed", merged: true, merge_commit_sha: merged, head: { sha: "head", ref: "console/change", repo: { full_name: "owner/repo" } }, base: { ref: "trunk" }, updated_at: "", html_url: "", user: { login: "user" } });
      if (url.endsWith(`/git/commits/${merged}`)) return json({ tree: { sha: "tree-merged" }, parents: [{ sha: parent }] });
      if (url.endsWith(`/git/commits/${parent}`)) return json({ tree: { sha: "tree-parent" } });
      if (url.endsWith("/pulls/7/files?per_page=100")) return json([{ filename: "cores.json" }]);
      if (url.endsWith("/git/refs") && init?.method === "POST") return json({});
      if (url.endsWith("/git/trees")) return json({ sha: "tree-new" });
      if (url.endsWith("/git/commits") && init?.method === "POST") return json({ sha: "commit-new" });
      if (url.includes("/git/refs/heads/") && init?.method === "PATCH") return json({ object: { sha: "commit-new" } });
      if (url.endsWith("/pulls") && init?.method === "POST") return json({ number: 8 });
      throw new Error(`Unexpected request ${url}`);
    }));
    await expect(rollbackChange(repository, 7, { revision: repository.revision })).resolves.toBe(8);
    expect(snapshotRepos.slice(0, 3)).toEqual([
      expect.objectContaining({ tree: "tree-parent", paths: new Set(["cores.json"]) }),
      expect.objectContaining({ tree: "tree-merged", paths: new Set(["cores.json"]) }),
      expect.objectContaining({ tree: repository.tree }),
    ]);
  });
});
