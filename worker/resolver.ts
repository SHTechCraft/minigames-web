import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { defaultMinecraftVersion, type ResourceFile as ManifestResource } from "../shared/schema.ts";

const providerSchema = z.enum(["modrinth", "curseforge", "spigot", "hangar"]);
const loaderSchema = z.enum(["paper", "fabric", "velocity"]);
export const candidateSchema = z.object({
  provider: providerSchema,
  id: z.string().min(1).max(200),
  title: z.string().min(1).max(300),
  url: z.string().url(),
  description: z.string().max(2_000).optional(),
}).strict();
export type Candidate = z.infer<typeof candidateSchema>;

export const searchSchema = z.object({
  q: z.string().trim().min(1).max(200),
  loader: loaderSchema,
  gameVersion: z.string().min(1).max(40).default(defaultMinecraftVersion),
  adjacent: z.union([z.boolean(), z.stringbool()]).optional(),
}).strict();
export type SearchInput = z.input<typeof searchSchema>;
export type SearchResult = { items: Candidate[]; unavailable: string[] };

export const resolveSchema = z.object({
  candidate: candidateSchema.optional(),
  url: z.string().url().optional(),
  loader: loaderSchema,
  gameVersion: z.string().min(1).max(40),
  mode: z.enum(["latest", "locked"]),
  adjacent: z.boolean().optional(),
}).strict().refine((value) => Number(value.candidate !== undefined) + Number(value.url !== undefined) === 1, "provide exactly one of candidate or url");
export type ResolveInput = z.infer<typeof resolveSchema>;

const resourceFileSchema = z.object({
  target: z.string().min(1),
  sha256: z.string().optional(),
  sha512: z.string().optional(),
  size: z.number().nonnegative().optional(),
  source: z.record(z.string(), z.unknown()),
}).passthrough();
const bundleSchema = z.object({ files: z.array(resourceFileSchema).min(1), archive: z.string().optional() }).passthrough();
const upgradeItemSchema = z.object({
  kind: z.enum(["cores", "plugins", "mods"]),
  key: z.string().min(1).max(300),
  bundle: bundleSchema,
}).strict();
export const upgradeSchema = z.object({
  targetVersion: z.string().min(1).max(40),
  items: z.array(upgradeItemSchema).max(40),
}).strict();
export type UpgradeInput = z.infer<typeof upgradeSchema>;
export type UpgradeResult = { items: Array<{ kind: "cores" | "plugins" | "mods"; key: string; bundle?: z.infer<typeof bundleSchema>; reason?: string }> };

export type ResourceFile = {
  target: string;
  sha256?: string;
  sha512?: string;
  size?: number;
  source: Record<string, unknown>;
  origin?: ManifestResource["origin"];
};
export type Resolution = { id?: string; resource?: ResourceFile; dependencies: Candidate[]; requiresUpload?: string; version?: string };
export interface ResolverEnv { CURSEFORGE_API_KEY?: string }

const API_BYTES = 2 * 1024 * 1024;
const JAR_BYTES = 128 * 1024 * 1024;
const TIMEOUT_MS = 8_000;
const JAR_TIMEOUT_MS = 30_000;
const apiHosts: Record<string, true> = { "api.modrinth.com": true, "api.curseforge.com": true, "api.spiget.org": true, "hangar.papermc.io": true, "api.papermc.io": true, "fill.papermc.io": true, "meta.fabricmc.net": true, "api.github.com": true };
const jarHosts: Record<string, true> = {
  "cdn.modrinth.com": true,
  "api.spiget.org": true,
  "cdn.spiget.org": true,
  "hangar.papermc.io": true,
  "github.com": true,
  "objects.githubusercontent.com": true,
  "github-releases.githubusercontent.com": true,
  "api.papermc.io": true,
  "maven.fabricmc.net": true,
  "fill.papermc.io": true,
  "fill-data.papermc.io": true,
  "meta.fabricmc.net": true,
  "mediafilez.forgecdn.net": true,
  "edge.forgecdn.net": true,
};

function permitted(host: string, allowed: Record<string, true>): boolean {
  const name = host.toLowerCase();
  if (Object.hasOwn(allowed, name)) return true;
  return allowed === jarHosts && name.endsWith(".githubusercontent.com");
}
function checkedUrl(raw: string, allowed: Record<string, true>): URL {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.port || url.username || url.password || !permitted(url.hostname, allowed)) throw new Error("URL host is not allowed");
  return url;
}

async function request(url: string | URL, allowed: Record<string, true>, headers: RequestInit["headers"] = {}, hops = 0, signal = AbortSignal.timeout(TIMEOUT_MS)): Promise<Response> {
  const target = checkedUrl(String(url), allowed);
  const response = await fetch(target, { headers, redirect: "manual", signal });
  if (response.status >= 300 && response.status < 400) {
    if (hops >= 4) throw new Error("too many redirects");
    const location = response.headers.get("location");
    if (!location) throw new Error("redirect without location");
    await response.body?.cancel();
    return request(new URL(location, target), allowed, {}, hops + 1, signal);
  }
  if (!response.ok) throw new Error(`upstream returned ${response.status}`);
  return response;
}

async function json<T>(url: string | URL, headers: RequestInit["headers"] = {}): Promise<T> {
  const response = await request(url, apiHosts, headers);
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > API_BYTES) throw new Error("upstream response too large");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("upstream response has no body");
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    size += result.value.byteLength;
    if (size > API_BYTES) { await reader.cancel(); throw new Error("upstream response too large"); }
    text += decoder.decode(result.value, { stream: true });
  }
  return JSON.parse(text + decoder.decode()) as T;
}

async function hashJar(url: string): Promise<{ sha256: string; size: number }> {
  const response = await request(url, jarHosts, {}, 0, AbortSignal.timeout(JAR_TIMEOUT_MS));
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > JAR_BYTES) throw new Error("JAR is too large");
  const hasher = sha256.create();
  const reader = response.body?.getReader();
  if (!reader) throw new Error("download has no body");
  let size = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    size += result.value.byteLength;
    if (size > JAR_BYTES) { await reader.cancel(); throw new Error("JAR is too large"); }
    hasher.update(result.value);
  }
  return { sha256: Array.from(hasher.digest(), (byte) => byte.toString(16).padStart(2, "0")).join(""), size };
}
export async function downloadLockedJar(url: string, path: string | undefined, expected: { sha256?: string; sha512?: string | null; size?: number }) {
  if (!expected.sha256 && !expected.sha512) throw new Error("JAR digest is required");
  const response = await request(url, jarHosts, {}, 0, AbortSignal.timeout(JAR_TIMEOUT_MS));
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > JAR_BYTES || !response.body) {
    await response.body?.cancel();
    throw new Error("JAR exceeds the download limit or has no body");
  }
  const hasher = sha256.create();
  const hasher512 = expected.sha512 ? sha512.create() : undefined;
  let size = 0;
  async function* verified(chunks: AsyncIterable<Uint8Array>) {
    let signature = new Uint8Array();
    for await (const chunk of chunks) {
      if (signature.length < 4) {
        signature = new Uint8Array([...signature, ...chunk.subarray(0, 4 - signature.length)]);
        if (signature.length === 4 && (signature[0] !== 0x50 || signature[1] !== 0x4b || signature[2] !== 3 || signature[3] !== 4)) throw new Error("Not a JAR archive");
      }
      size += chunk.length;
      if (size > JAR_BYTES || (expected.size !== undefined && size > expected.size)) throw new Error("JAR exceeds expected size");
      hasher.update(chunk);
      hasher512?.update(chunk);
      yield chunk;
    }
    if (signature.length !== 4 || (expected.size !== undefined && size !== expected.size)) throw new Error("JAR size mismatch");
  }
  if (path) await pipeline(response.body, verified, createWriteStream(path, { flags: "wx", mode: 0o600 }));
  else for await (const _ of verified(response.body)) { /* Hash without writing to disk. */ }
  const digest = Buffer.from(hasher.digest()).toString("hex");
  if ((expected.sha256 && digest !== expected.sha256)
      || (hasher512 && Buffer.from(hasher512.digest()).toString("hex") !== expected.sha512)) throw new Error("JAR digest mismatch");
  return { sha256: digest, size };
}


function jarName(url: string, fallback: string): string {
  const name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  return name.toLowerCase().endsWith(".jar") ? name : `${fallback.replace(/[^A-Za-z0-9._-]/g, "-")}.jar`;
}
function lockedResource(url: string, target: string, digest: string): ResourceFile {
  return { target, sha256: digest, source: { type: "url", url } };
}

export async function searchResources(query: SearchInput, env: ResolverEnv): Promise<SearchResult> {
  const input = searchSchema.parse(query);
  const items: Candidate[] = [];
  const unavailable: string[] = [];
  const loaderFacets = modrinthLoaders(input.loader).map((loader) => `categories:${loader}`);
  // A Velocity build number is not a Minecraft version in Modrinth.
  const exact = input.loader !== "velocity" && !input.adjacent;
  const facets = [loaderFacets, [input.loader === "fabric" ? "project_type:mod" : "project_type:plugin"]];
  if (exact) facets.push([`versions:${input.gameVersion}`]);
  const jobs: Array<[string, () => Promise<Candidate[]>]> = [
    ["modrinth", async () => {
      const data = await json<{ hits: Array<{ project_id: string; slug: string; title: string; description?: string; categories?: string[]; versions?: string[]; server_side?: string }> }>(`https://api.modrinth.com/v2/search?query=${encodeURIComponent(input.q)}&limit=20&facets=${encodeURIComponent(JSON.stringify(facets))}`);
      return data.hits
        .filter((hit) => hit.server_side !== "unsupported" && hit.categories?.some((category) => loaderFacets.includes(`categories:${category}`)) && (!exact || hit.versions?.includes(input.gameVersion)))
        .map((hit) => ({ provider: "modrinth", id: hit.project_id, title: hit.title, url: `https://modrinth.com/${input.loader === "fabric" ? "mod" : "plugin"}/${hit.slug}`, description: hit.description }));
    }],
    ["hangar", async () => {
      if (input.loader === "fabric") return [];
      const data = await json<{ result?: Array<{ namespace?: { owner: string; slug: string }; name?: string; description?: string; id?: string }> }>(`https://hangar.papermc.io/api/v1/projects?query=${encodeURIComponent(input.q)}&limit=20&platform=${input.loader === "velocity" ? "VELOCITY" : "PAPER"}&version=${encodeURIComponent(input.gameVersion)}`);
      return (data.result ?? []).map((hit) => ({ provider: "hangar", id: hit.id ?? `${hit.namespace?.owner}/${hit.namespace?.slug}`, title: hit.name ?? hit.namespace?.slug ?? "Hangar project", url: `https://hangar.papermc.io/${hit.namespace?.owner}/${hit.namespace?.slug}`, description: hit.description }));
    }],
    ["spigot", async () => {
      if (input.loader !== "paper") return [];
      const data = await json<Array<{ id: number; name: string; tag?: string }>>(`https://api.spiget.org/v2/search/resources/${encodeURIComponent(input.q)}?size=20&sort=-downloads`);
      return data.map((hit) => ({ provider: "spigot", id: String(hit.id), title: hit.name, url: `https://www.spigotmc.org/resources/${hit.id}/`, description: hit.tag }));
    }],
  ];
  const curseforgeKey = env.CURSEFORGE_API_KEY;
  if (curseforgeKey) jobs.push(["curseforge", async () => {
    const modLoaderType = input.loader === "fabric" ? 4 : input.loader === "paper" ? 5 : undefined;
    if (!modLoaderType) return [];
    const data = await json<{ data: Array<{ id: number; name: string; slug: string; summary?: string; links?: { websiteUrl?: string } }> }>(`https://api.curseforge.com/v1/mods/search?gameId=432&searchFilter=${encodeURIComponent(input.q)}&gameVersion=${encodeURIComponent(input.gameVersion)}&modLoaderType=${modLoaderType}&pageSize=20`, { "x-api-key": curseforgeKey });
    return data.data.map((hit) => ({ provider: "curseforge", id: String(hit.id), title: hit.name, url: hit.links?.websiteUrl ?? `https://www.curseforge.com/minecraft/mc-mods/${hit.slug}`, description: hit.summary }));
  }]); else unavailable.push("curseforge");
  const settled = await Promise.allSettled(jobs.map(([, run]) => run()));
  settled.forEach((result, index) => result.status === "fulfilled" ? items.push(...result.value) : unavailable.push(jobs[index]![0]));
  return { items, unavailable: [...new Set(unavailable)] };
}

type ModrinthVersion = { id: string; version_number: string; files: Array<{ url: string; filename: string; size?: number; primary?: boolean; hashes: { sha256?: string; sha512?: string } }>; dependencies?: Array<{ dependency_type: string; project_id?: string }> };
const modrinthLoaders = (loader: string) => loader === "paper" ? ["paper", "spigot", "bukkit"] : [loader];
async function modrinthVersions(id: string, loader: string, version: string): Promise<ModrinthVersion[]> {
  const loaders = modrinthLoaders(loader);
  const gameVersions = loader === "velocity" ? "" : `&game_versions=${encodeURIComponent(JSON.stringify([version]))}`;
  return json(`https://api.modrinth.com/v2/project/${encodeURIComponent(id)}/version?loaders=${encodeURIComponent(JSON.stringify(loaders))}${gameVersions}`);
}
async function dependencyCandidates(version: ModrinthVersion): Promise<Candidate[]> {
  const ids = [...new Set((version.dependencies ?? []).filter((dep) => dep.dependency_type === "required" && dep.project_id).map((dep) => dep.project_id!))];
  if (!ids.length) return [];
  const projects = await json<Array<{ id: string; slug: string; title: string; description?: string; project_type: string }>>(`https://api.modrinth.com/v2/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`);
  return projects.map((project) => ({ provider: "modrinth", id: project.id, title: project.title, url: `https://modrinth.com/${project.project_type}/${project.slug}`, description: project.description }));
}

export async function resolveResource(raw: ResolveInput, env: ResolverEnv): Promise<Resolution> {
  const input = resolveSchema.parse(raw);
  if (input.url) {
    const pasted = await candidateFromUrl(input.url, input.loader, env);
    if (pasted) return { id: pasted.id, ...await resolveResource({ ...input, url: undefined, candidate: pasted }, env) };
    return resolveDirect({ ...input, url: input.url });
  }
  const candidate = input.candidate!;
  if (candidate.provider === "modrinth") {
    const project = await json<{ id: string; slug: string; title: string; server_side: string; loaders: string[] }>(`https://api.modrinth.com/v2/project/${encodeURIComponent(candidate.id)}`);
    const platform = input.loader === "paper" ? "Paper" : input.loader === "fabric" ? "Fabric" : "Velocity";
    const target = input.loader === "velocity" ? `Velocity ${input.gameVersion}` : `${platform}（Minecraft ${input.gameVersion}）`;
    if (project.server_side === "unsupported") {
      throw new HTTPException(422, { message: `${project.title} 不支持服务端，不能安装到 ${target}` });
    }
    if (!modrinthLoaders(input.loader).some((loader) => project.loaders.includes(loader))) {
      throw new HTTPException(422, { message: `${project.title} 不支持 ${platform}` });
    }
    let versions = await modrinthVersions(candidate.id, input.loader, input.gameVersion);
    if (!versions.length && input.adjacent && input.mode === "locked" && input.loader !== "velocity") {
      const requested = numericVersion(input.gameVersion);
      const gameVersions = await json<Array<{ version: string; version_type: string }>>("https://api.modrinth.com/v2/tag/game_version");
      const adjacent = gameVersions.filter((entry) => entry.version_type === "release" && numericVersion(entry.version)[0] === requested[0] && entry.version !== input.gameVersion)
        .sort((a, b) => versionDistance(numericVersion(a.version), requested) - versionDistance(numericVersion(b.version), requested)).slice(0, 4);
      for (const entry of adjacent) {
        versions = await modrinthVersions(project.id, input.loader, entry.version);
        if (versions.length) break;
      }
    }
    const version = versions[0];
    if (!version) throw new HTTPException(422, { message: `${project.title} 没有兼容 ${target} 的版本` });
    const file = version.files.find((entry) => entry.primary && entry.filename.endsWith(".jar")) ?? version.files.find((entry) => entry.filename.endsWith(".jar"));
    if (!file) throw new HTTPException(422, { message: `${project.title} 的匹配版本没有可用的 JAR` });
    const dependencies = await dependencyCandidates(version);
    if (input.mode === "latest") return { id: project.slug, resource: { target: file.filename, source: { type: "modrinth_latest", project: project.id, game_version: input.gameVersion, loader: input.loader } }, dependencies, version: version.version_number };
    const { sha256: digest, sha512: upstreamDigest } = file.hashes;
    if (!digest && !upstreamDigest) throw new Error("Modrinth file has no trusted digest");
    const origin = { type: "modrinth" as const, project: project.id, version: version.id, filename: file.filename };
    return { id: project.slug, resource: { target: file.filename, sha256: digest,
      source: input.loader === "fabric" ? origin : { type: "url", url: file.url },
      sha512: upstreamDigest, size: file.size, origin }, dependencies, version: version.version_number };
  }
  if (candidate.provider === "curseforge") {
    if (!env.CURSEFORGE_API_KEY) throw new Error("CurseForge is not configured");
    const modLoaderType = input.loader === "fabric" ? 4 : input.loader === "paper" ? 5 : undefined;
    if (!modLoaderType) throw new Error("CurseForge does not support Velocity filtering");
    const data = await json<{ data: Array<{ id: number; displayName: string; fileName: string; fileLength: number; fileDate: string; downloadUrl: string | null; gameVersions: string[] }> }>(`https://api.curseforge.com/v1/mods/${encodeURIComponent(candidate.id)}/files?gameVersion=${encodeURIComponent(input.gameVersion)}&modLoaderType=${modLoaderType}&pageSize=50`, { "x-api-key": env.CURSEFORGE_API_KEY });
    const file = data.data.filter((entry) => entry.gameVersions.includes(input.gameVersion)).sort((a, b) => b.fileDate.localeCompare(a.fileDate))[0];
    if (!file) throw new Error("no compatible CurseForge file");
    if (!file.downloadUrl) return { dependencies: [], requiresUpload: `CurseForge blocks automatic downloads for ${file.displayName}`, version: String(file.id) };
    if (input.mode === "latest") return { resource: { target: file.fileName, source: { type: "curseforge_latest", project_id: Number(candidate.id), game_version: input.gameVersion, loader_type: modLoaderType } }, dependencies: [], version: String(file.id) };
    const hashed = await hashJar(file.downloadUrl);
    return { resource: { ...lockedResource(file.downloadUrl, file.fileName, hashed.sha256), size: hashed.size,
      origin: { type: "curseforge", project_id: Number(candidate.id), file_id: file.id } }, dependencies: [], version: String(file.id) };
  }
  if (candidate.provider === "spigot") {
    const details = await json<{ premium?: boolean; external?: boolean; file?: { url?: string }; testedVersions?: string[] }>(`https://api.spiget.org/v2/resources/${encodeURIComponent(candidate.id)}`);
    if (details.premium) return { dependencies: [], requiresUpload: `${candidate.title} is a premium Spigot resource` };
    const family = input.gameVersion.split(".").slice(0, 2).join(".");
    if (!details.testedVersions?.some((version) => version === input.gameVersion || version === family)) throw new Error("Spigot resource is not compatible");
    const latest = await json<{ id: number }>(`https://api.spiget.org/v2/resources/${encodeURIComponent(candidate.id)}/versions/latest`);
    if (input.mode === "latest" && !details.external) return { resource: { target: `${candidate.title.replace(/[^A-Za-z0-9._-]/g, "-")}.jar`, source: { type: "spigot_latest", resource_id: Number(candidate.id), game_version: input.gameVersion } }, dependencies: [], version: String(latest.id) };
    let url = `https://api.spiget.org/v2/resources/${encodeURIComponent(candidate.id)}/versions/${latest.id}/download`;
    if (details.external) {
      const github = details.file?.url ? await githubReleaseJar(details.file.url) : undefined;
      if (!github) return { dependencies: [], requiresUpload: `${candidate.title} uses an unsupported external download` };
      url = github;
    }
    const hashed = await hashJar(url);
    return { resource: { ...lockedResource(url, jarName(url, candidate.title), hashed.sha256), size: hashed.size,
      origin: { type: "spigot", resource_id: Number(candidate.id), version_id: latest.id } }, dependencies: [], version: String(latest.id) };
  }
  const versions = await json<{ result?: Array<{ name: string; id: string }> }>(`https://hangar.papermc.io/api/v1/projects/${encodeURIComponent(candidate.id)}/versions?limit=20&platform=${input.loader === "velocity" ? "VELOCITY" : "PAPER"}&platformVersion=${encodeURIComponent(input.gameVersion)}`);
  const version = versions.result?.[0];
  if (!version) throw new Error("no compatible Hangar version");
  const platform = input.loader === "velocity" ? "VELOCITY" : "PAPER";
  const url = `https://hangar.papermc.io/api/v1/projects/${encodeURIComponent(candidate.id)}/versions/${encodeURIComponent(version.id)}/${platform}/download`;
  const hashed = await hashJar(url);
  return { resource: { ...lockedResource(url, `${candidate.title}-${version.name}.jar`, hashed.sha256), size: hashed.size,
    origin: { type: "hangar", project: candidate.id, version: version.name } }, dependencies: [], version: version.name };
}

function numericVersion(value: string): number[] {
  return value.split(".").map((part) => Number.parseInt(part, 10)).filter(Number.isFinite);
}
function versionDistance(left: number[], right: number[]): number {
  return Math.abs((left[1] ?? 0) - (right[1] ?? 0)) * 1_000 + Math.abs((left[2] ?? 0) - (right[2] ?? 0));
}

async function candidateFromUrl(raw: string, loader: ResolveInput["loader"], env: ResolverEnv): Promise<Candidate | undefined> {
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password) throw new Error("URL host is not allowed");
  const parts = url.pathname.split("/").filter(Boolean);
  if (url.hostname === "modrinth.com" && parts.length >= 2) {
    const id = decodeURIComponent(parts[1]);
    return { provider: "modrinth", id, title: id, url: raw };
  }
  if ((url.hostname === "www.curseforge.com" || url.hostname === "curseforge.com") && parts[0] === "minecraft" && parts.length >= 3) {
    if (!env.CURSEFORGE_API_KEY) throw new Error("CurseForge is not configured");
    const slug = parts[2]!;
    const modLoaderType = loader === "fabric" ? 4 : loader === "paper" ? 5 : undefined;
    if (!modLoaderType) throw new Error("CurseForge does not support Velocity filtering");
    const result = await json<{ data: Array<{ id: number; name: string; slug: string; summary?: string; links?: { websiteUrl?: string } }> }>(`https://api.curseforge.com/v1/mods/search?gameId=432&slug=${encodeURIComponent(slug)}&modLoaderType=${modLoaderType}&pageSize=50`, { "x-api-key": env.CURSEFORGE_API_KEY });
    const project = result.data.find((entry) => entry.slug === slug);
    if (!project) throw new Error("CurseForge project not found");
    return { provider: "curseforge", id: String(project.id), title: project.name, url: project.links?.websiteUrl ?? raw, description: project.summary };
  }
  if ((url.hostname === "www.spigotmc.org" || url.hostname === "spigotmc.org") && parts[0] === "resources") {
    const id = parts[1]?.match(/(?:^|\.)(\d+)$/)?.[1];
    if (!id) throw new Error("Spigot resource URL is invalid");
    const project = await json<{ id: number; name: string; tag?: string }>(`https://api.spiget.org/v2/resources/${id}`);
    return { provider: "spigot", id: String(project.id), title: project.name, url: raw, description: project.tag };
  }
  if (url.hostname === "hangar.papermc.io" && parts.length >= 2) {
    const project = await json<{ id: string; name: string; description?: string; namespace?: { owner: string; slug: string } }>(`https://hangar.papermc.io/api/v1/projects/${encodeURIComponent(parts[0]!)}/${encodeURIComponent(parts[1]!)}`);
    return { provider: "hangar", id: project.id, title: project.name, url: raw, description: project.description };
  }
  return undefined;
}

async function githubReleaseJar(raw: string): Promise<string | undefined> {
  if (isGithubJar(raw)) return raw;
  let url: URL;
  try { url = new URL(raw); } catch { return undefined; }
  if (url.protocol !== "https:" || url.hostname !== "github.com") return undefined;
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return undefined;
  const tag = parts[2] === "releases" && parts[3] === "tag" ? `/tags/${encodeURIComponent(parts[4] ?? "")}` : "/latest";
  const release = await json<{ assets: Array<{ browser_download_url: string; name: string }> }>(`https://api.github.com/repos/${encodeURIComponent(parts[0]!)}/${encodeURIComponent(parts[1]!)}/releases${tag}`);
  return release.assets.find((asset) => asset.name.toLowerCase().endsWith(".jar"))?.browser_download_url;
}

function isGithubJar(raw: string): boolean {
  try { const url = checkedUrl(raw, jarHosts); return (url.hostname === "github.com" || url.hostname.endsWith(".githubusercontent.com")) && url.pathname.toLowerCase().endsWith(".jar"); } catch { return false; }
}
async function resolveDirect(input: ResolveInput & { url: string }): Promise<Resolution> {
  const supplied = new URL(input.url);
  if (supplied.protocol !== "https:" || supplied.username || supplied.password) throw new Error("URL host is not allowed");
  if ((supplied.hostname === "papermc.io" || supplied.hostname === "www.papermc.io") && (input.loader === "paper" || input.loader === "velocity")) {
    const project = input.loader;
    if (input.mode === "latest") return { resource: { target: `${project}.jar`, source: { type: "paper", project, game_version: input.gameVersion } }, dependencies: [] };
    const builds = await json<Array<{ id: number; downloads: { "server:default": { name: string; size: number; checksums: { sha256: string }; url: string } } }>>(`https://fill.papermc.io/v3/projects/${project}/versions/${encodeURIComponent(input.gameVersion)}/builds`);
    const build = builds.sort((a, b) => b.id - a.id)[0];
    if (!build) throw new Error(`no ${project} build`);
    const file = build.downloads["server:default"];
    return { resource: { ...lockedResource(file.url, file.name, file.checksums.sha256), size: file.size }, dependencies: [], version: `${input.gameVersion}-${build.id}` };
  }
  if ((supplied.hostname === "fabricmc.net" || supplied.hostname === "www.fabricmc.net") && input.loader === "fabric") {
    const loaders = await json<Array<{ loader: { version: string; stable: boolean }; installer: { version: string; stable: boolean } }>>(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(input.gameVersion)}`);
    const release = loaders.find((entry) => entry.loader.stable && entry.installer.stable) ?? loaders[0];
    if (!release) throw new Error("no compatible Fabric loader");
    if (input.mode === "latest") return { resource: { target: "fabric-server-launch.jar", source: { type: "fabric", game_version: input.gameVersion } }, dependencies: [], version: release.loader.version };
    const url = `https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(input.gameVersion)}/${encodeURIComponent(release.loader.version)}/${encodeURIComponent(release.installer.version)}/server/jar`;
    const hashed = await hashJar(url);
    return { resource: { ...lockedResource(url, `fabric-server-${input.gameVersion}.jar`, hashed.sha256), size: hashed.size }, dependencies: [], version: release.loader.version };
  }
  const direct = supplied.hostname === "github.com" ? await githubReleaseJar(supplied.href) : supplied.href;
  if (!direct) throw new Error("no GitHub release JAR");
  const url = checkedUrl(direct, jarHosts).toString();
  if (!url.toLowerCase().includes(".jar")) throw new Error("only known-provider JAR URLs are accepted");
  const hashed = await hashJar(url);
  return { resource: { ...lockedResource(url, jarName(url, `${input.loader}-${input.gameVersion}`), hashed.sha256), size: hashed.size }, dependencies: [] };
}

async function probeUpgradeFile(file: z.infer<typeof resourceFileSchema>, targetVersion: string, env: ResolverEnv): Promise<z.infer<typeof resourceFileSchema>> {
  const source = file.source;
  if (source.type === "modrinth_latest" && typeof source.project === "string" && typeof source.loader === "string") {
    if (!(await modrinthVersions(source.project, source.loader, targetVersion)).length) throw new Error("no compatible Modrinth version");
    return { ...file, source: { ...source, game_version: targetVersion } };
  }
  if (source.type === "curseforge_latest" && typeof source.project_id === "number" && typeof source.loader_type === "number") {
    if (!env.CURSEFORGE_API_KEY) throw new Error("CurseForge is not configured");
    const data = await json<{ data: Array<{ downloadUrl: string | null; gameVersions: string[] }> }>(`https://api.curseforge.com/v1/mods/${source.project_id}/files?gameVersion=${encodeURIComponent(targetVersion)}&modLoaderType=${source.loader_type}&pageSize=50`, { "x-api-key": env.CURSEFORGE_API_KEY });
    const compatible = data.data.find((entry) => entry.gameVersions.includes(targetVersion));
    if (!compatible) throw new Error("no compatible CurseForge version");
    if (!compatible.downloadUrl) throw new Error("CurseForge blocks automatic downloads");
    return { ...file, source: { ...source, game_version: targetVersion } };
  }
  if (source.type === "spigot_latest" && typeof source.resource_id === "number") {
    const details = await json<{ premium?: boolean; testedVersions?: string[] }>(`https://api.spiget.org/v2/resources/${source.resource_id}`);
    if (details.premium) throw new Error("premium Spigot resource");
    const family = targetVersion.split(".").slice(0, 2).join(".");
    if (!details.testedVersions?.some((version) => version === targetVersion || version === family)) throw new Error("no compatible Spigot version");
    return { ...file, source: { ...source, game_version: targetVersion } };
  }
  if (source.type === "paper" && typeof source.project === "string") {
    const builds = await json<unknown[]>(`https://fill.papermc.io/v3/projects/${encodeURIComponent(source.project)}/versions/${encodeURIComponent(targetVersion)}/builds`);
    if (!builds.length) throw new Error("no compatible PaperMC build");
    return { ...file, source: { ...source, game_version: targetVersion } };
  }
  if (source.type === "fabric") {
    const loaders = await json<unknown[]>(`https://meta.fabricmc.net/v2/versions/loader/${encodeURIComponent(targetVersion)}`);
    if (!loaders.length) throw new Error("no compatible Fabric loader");
    return { ...file, source: { ...source, game_version: targetVersion } };
  }
  throw new Error(source.type === "file" ? "local files cannot be checked" : "pinned files are not upgraded automatically");
}

export async function checkUpgrades(raw: UpgradeInput, env: ResolverEnv): Promise<UpgradeResult> {
  const input = upgradeSchema.parse(raw);
  const items = await Promise.all(input.items.map(async (item) => {
    const slash = item.key.lastIndexOf("/");
    const id = slash < 0 ? item.key : item.key.slice(0, slash);
    const key = `${id}/${input.targetVersion}`;
    try {
      const files = await Promise.all(item.bundle.files.map((file) => probeUpgradeFile(file, input.targetVersion, env)));
      return { kind: item.kind, key, bundle: { ...item.bundle, files } };
    } catch (error) {
      return { kind: item.kind, key, reason: error instanceof Error ? error.message : "provider unavailable" };
    }
  }));
  return { items };
}
