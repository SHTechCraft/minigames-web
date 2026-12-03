import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { checkUpgrades, downloadLockedJar, resolveResource, searchResources } from "../worker/resolver.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

function reply(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
}

describe("resource search", () => {
  it.each([
    ["fabric", "mod"],
    ["paper", "plugin"],
  ] as const)("keeps only exact 26.2 %s results", async (loader, projectType) => {
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.hostname !== "api.modrinth.com") return reply([]);
      const facets = JSON.parse(url.searchParams.get("facets")!);
      expect(facets).toContainEqual([`versions:26.2`]);
      expect(facets).toContainEqual([`project_type:${projectType}`]);
      return reply({ hits: [
        { project_id: "exact", slug: "exact", title: "Exact", categories: [loader], versions: ["26.2"] },
        { project_id: "wrong-version", slug: "old", title: "Old", categories: [loader], versions: ["1.21.4"] },
        { project_id: "wrong-loader", slug: "other", title: "Other", categories: ["neoforge"], versions: ["26.2"] },
        { project_id: "client-only", slug: "client-only", title: "Client only", categories: [loader], versions: ["26.2"], server_side: "unsupported" },
      ] });
    });
    globalThis.fetch = fetch as typeof globalThis.fetch;

    const result = await searchResources({ q: "proxy", loader }, {});
    expect(result.items.map((item) => item.id)).toEqual(["exact"]);
  });

  it.each([
    { loader: "velocity", gameVersion: "4.2.0" },
    { loader: "fabric", gameVersion: "26.2", adjacent: "true" },
  ] as const)("retains platform and adjacent matches without an exact Minecraft filter: $loader", async (query) => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.hostname !== "api.modrinth.com") return reply([]);
      const facets = JSON.parse(url.searchParams.get("facets")!) as string[][];
      expect(facets.flat().some((facet) => facet.startsWith("versions:"))).toBe(false);
      return reply({ hits: [{ project_id: "other-version", slug: "other", title: "Other", categories: [query.loader], versions: ["26.1"] }] });
    }) as typeof globalThis.fetch;
    const result = await searchResources({ q: "Example", ...query }, {});
    expect(result.items.map((item) => item.id)).toEqual(["other-version"]);
  });

  it("isolates an unavailable provider without forwarding authentication", async () => {
    const fetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.hostname === "api.modrinth.com") return reply({ hits: [] });
      if (url.hostname === "hangar.papermc.io") throw new Error("offline");
      return reply([]);
    });
    globalThis.fetch = fetch as typeof globalThis.fetch;

    const result = await searchResources({ q: "proxy", loader: "velocity", gameVersion: "1.21.4" }, {});
    expect(result.items).toEqual([]);
    expect(result.unavailable).toEqual(expect.arrayContaining(["curseforge", "hangar"]));
    expect(fetch.mock.calls.every(([, init]) => (init as RequestInit).redirect === "manual" && !new Headers((init as RequestInit).headers).has("cookie"))).toBe(true);
  });
});

describe("resource resolution", () => {
  it("resolves a locked Modrinth file and required dependencies", async () => {
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/project/proj")) return reply({ id: "proj", slug: "test-plugin", title: "Plugin", server_side: "required", loaders: ["paper"] });
      if (url.includes("/project/proj/version")) return reply([{ id: "v1", version_number: "2.0", files: [{ url: "https://cdn.modrinth.com/data/proj/versions/v1/plugin.jar", filename: "plugin.jar", primary: true, hashes: { sha256: "a".repeat(64) } }], dependencies: [{ dependency_type: "required", project_id: "dep" }, { dependency_type: "optional", project_id: "ignored" }] }]);
      if (url.includes("/projects?")) return reply([{ id: "dep", slug: "library", title: "Library", description: "Required", project_type: "plugin" }]);
      throw new Error(`unexpected ${url}`);
    }) as typeof globalThis.fetch;

    const result = await resolveResource({ candidate: { provider: "modrinth", id: "proj", title: "Plugin", url: "https://modrinth.com/plugin/proj" }, loader: "paper", gameVersion: "1.21.4", mode: "locked" }, {});
    expect(result.resource).toMatchObject({ target: "plugin.jar", sha256: "a".repeat(64), source: { type: "url" },
      origin: { type: "modrinth", project: "proj", version: "v1", filename: "plugin.jar" } });
    expect(result.dependencies).toHaveLength(1);
    expect(result.dependencies[0]?.id).toBe("dep");
  });

  it("uses the Lithium slug and upstream SHA-512 without downloading the JAR", async () => {
    const upstream = vi.fn(async (input) => {
      const url = new URL(String(input));
      expect(url.hostname).toBe("api.modrinth.com");
      if (url.pathname.endsWith("/project/lithium")) return reply({ id: "gvQqBUqZ", slug: "lithium", title: "Lithium", server_side: "optional", loaders: ["fabric"] });
      return reply([{ id: "Def12345", version_number: "0.25.3", files: [{ filename: "lithium.jar",
        url: "https://cdn.modrinth.com/data/gvQqBUqZ/versions/Def12345/lithium.jar", primary: true, size: 42, hashes: { sha512: "a".repeat(128) } }] }]);
    });
    globalThis.fetch = upstream as typeof globalThis.fetch;
    const result = await resolveResource({ url: "https://modrinth.com/mod/lithium", loader: "fabric", gameVersion: "26.2", mode: "locked" }, {});
    expect(result).toMatchObject({ id: "lithium", resource: { target: "lithium.jar", sha512: "a".repeat(128), size: 42,
      source: { type: "modrinth", project: "gvQqBUqZ", version: "Def12345", filename: "lithium.jar" } } });
    expect(result.resource?.sha256).toBeUndefined();
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("distinguishes unsupported loaders from missing game versions", async () => {
    globalThis.fetch = vi.fn(async (input) => String(input).endsWith("/project/sample")
      ? reply({ id: "sample", title: "Sample", server_side: "required", loaders: ["fabric"] })
      : reply([])) as typeof globalThis.fetch;
    const input = { url: "https://modrinth.com/mod/sample", gameVersion: "1.21.4", mode: "locked" } as const;
    await expect(resolveResource({ ...input, loader: "paper" }, {})).rejects.toMatchObject({ status: 422, message: "Sample 不支持 Paper" });
    await expect(resolveResource({ ...input, loader: "fabric" }, {})).rejects.toMatchObject({ status: 422, message: "Sample 没有兼容 Fabric（Minecraft 1.21.4） 的版本" });
  });

  it("reports CurseForge files whose authors block downloads", async () => {
    globalThis.fetch = vi.fn(async () => reply({ data: [{ id: 12, displayName: "Blocked 1.0", fileName: "blocked.jar", fileLength: 10, fileDate: "2026-01-01", downloadUrl: null, gameVersions: ["1.21.4"] }] })) as typeof globalThis.fetch;
    const result = await resolveResource({ candidate: { provider: "curseforge", id: "42", title: "Blocked", url: "https://www.curseforge.com/minecraft/mc-mods/blocked" }, loader: "fabric", gameVersion: "1.21.4", mode: "locked" }, { CURSEFORGE_API_KEY: "test" });
    expect(result.requiresUpload).toContain("blocks automatic downloads");
    expect(result.resource).toBeUndefined();
  });

  it("locks the GitHub JAR behind a pasted Spigot external resource, even in follow-latest mode", async () => {
    const jarUrl = "https://github.com/org/repo/releases/download/v1/external.jar";
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/v2/resources/1234")) return reply({ id: 1234, name: "External", external: true, testedVersions: ["1.21"], file: { url: jarUrl } });
      if (url.endsWith("/versions/latest")) return reply({ id: 12 });
      if (url === jarUrl) return new Response(new Uint8Array([80, 75, 3, 4]));
      throw new Error(`unexpected ${url}`);
    }) as typeof globalThis.fetch;
    const result = await resolveResource({ url: "https://www.spigotmc.org/resources/external.1234/", loader: "paper", gameVersion: "1.21.4", mode: "latest" }, {});
    expect(result).toMatchObject({ id: "1234", resource: { target: "external.jar", source: { type: "url", url: jarUrl }, size: 4 } });
    expect(result.resource?.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("probes Paper core builds without downloading a known digest", async () => {
    globalThis.fetch = vi.fn(async () => reply([{ id: 120, downloads: { "server:default": { name: "paper.jar", size: 10, checksums: { sha256: "c".repeat(64) }, url: "https://fill.papermc.io/paper.jar" } } }])) as typeof globalThis.fetch;
    const result = await resolveResource({ url: "https://papermc.io/software/paper", loader: "paper", gameVersion: "1.21.4", mode: "locked" }, {});
    expect(result.resource?.sha256).toBe("c".repeat(64));
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects redirects from an allowed JAR host to an unknown host", async () => {
    globalThis.fetch = vi.fn(async () => reply("", 302, { location: "https://127.0.0.1/private.jar" })) as typeof globalThis.fetch;
    await expect(resolveResource({ url: "https://github.com/org/repo/releases/download/v1/file.jar", loader: "paper", gameVersion: "1.21.4", mode: "locked" }, {})).rejects.toThrow("URL host is not allowed");
  });

  it("copies a verified JAR and rejects a changed upstream object", async () => {
    const folder = await mkdtemp(join(tmpdir(), "minigames-jar-test-"));
    const url = "https://cdn.modrinth.com/fixture.jar";
    const jar = new Uint8Array([80, 75, 3, 4, 17]);
    const digest = createHash("sha256").update(jar).digest("hex");
    globalThis.fetch = vi.fn(async () => new Response(jar));
    try {
      const path = join(folder, "valid.jar");
      await expect(downloadLockedJar(url, path, { sha256: digest, size: jar.length })).resolves.toEqual({ sha256: digest, size: jar.length });
      expect(await readFile(path)).toEqual(Buffer.from(jar));
      await expect(downloadLockedJar(url, join(folder, "changed.jar"), { sha256: "0".repeat(64), size: jar.length })).rejects.toThrow("digest");
      const sha512 = createHash("sha512").update(jar).digest("hex");
      await expect(downloadLockedJar(url, undefined, { sha512, size: jar.length })).resolves.toEqual({ sha256: digest, size: jar.length });
      await expect(downloadLockedJar(url, undefined, { sha512: "0".repeat(128), size: jar.length })).rejects.toThrow("digest");
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });
});

describe("upgrade checks", () => {
  it("distinguishes latest, local and pinned bundle files without writing", async () => {
    globalThis.fetch = vi.fn(async () => reply([{ id: "v", version_number: "1", files: [], dependencies: [] }])) as typeof globalThis.fetch;
    const result = await checkUpgrades({ targetVersion: "1.21.5", items: [
      { kind: "plugins", key: "latest/1.21.4", bundle: { files: [{ target: "p.jar", source: { type: "modrinth_latest", project: "p", loader: "paper", game_version: "1.21.4" } }] } },
      { kind: "plugins", key: "local/1.21.4", bundle: { files: [{ target: "a.jar", source: { type: "file", path: "depend/a.jar" } }] } },
      { kind: "plugins", key: "locked/1.21.4", bundle: { files: [{ target: "a.jar", sha256: "b".repeat(64), source: { type: "url", url: "https://cdn.modrinth.com/a.jar" } }] } },
    ] }, {});
    const latestSource = result.items[0]?.bundle?.files[0]?.source;
    expect(latestSource?.game_version).toBe("1.21.5");
    expect(result.items[0]?.key).toBe("latest/1.21.5");
    expect(result.items[1]?.reason).toContain("local files");
    expect(result.items[2]?.reason).toContain("pinned");
  });
});
