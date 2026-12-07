import { z } from "zod";
import { unknownPlaceholders } from "./mc-text.ts";

export const defaultMinecraftVersion = "26.2";
export const serverId = z.string().regex(/^[A-Za-z0-9_-]+$/);
export const version = z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9_.+-]+$/);
export const safePath = z.string().refine((path) => path.length > 0 && !path.startsWith("/") && !path.includes("\\") && path.split("/").every((part) => part !== "" && part !== "." && part !== ".."), "unsafe relative path");
const optionalPath = z.string().refine((path) => path === "" || path === "." || safePath.safeParse(path).success, "unsafe relative path");
const uint = z.number().int().nonnegative();
const positive = z.number().int().positive();
const nullableOptional = <T extends z.ZodTypeAny>(schema: T) => schema.nullable().optional();

const gameVotingSchema = z.object({
  order: uint.max(2_147_483_647).optional(), id: serverId, name: z.string().trim().min(1), description: z.array(z.string()).optional(), rules: z.array(z.string()).optional(), aliases: z.array(serverId).optional(),
  material: z.string().regex(/^[A-Z0-9_]+$/), custom_model_data: uint.max(2_147_483_647).optional(), version: nullableOptional(version), min_version: nullableOptional(version), max_version: nullableOptional(version),
  min_players: positive.max(2_147_483_647).optional(), max_players: positive.max(2_147_483_647).optional(), solo: z.boolean().optional(), voting: nullableOptional(z.boolean()), solo_mode: z.enum(["shared", "player_world"]).optional(),
  solo_startup: z.enum(["always", "on_demand"]).optional(), solo_max_players: positive.max(2_147_483_647).optional(), solo_retention_days: uint.max(2_147_483_647).optional(),
  permission: nullableOptional(z.string().trim().min(1).max(128).regex(/^[^\s\p{Cc}]+$/u, "invalid permission node")),
}).strict().superRefine((game, context) => {
  const min = game.min_players ?? 1, max = game.max_players ?? 50, soloMax = game.solo_max_players ?? 1;
  if (max < min) context.addIssue({ code: "custom", message: "max_players must be at least min_players" });
  if (game.solo && (soloMax > max || (game.solo_mode === "player_world" && (soloMax < min || soloMax > 2)))) context.addIssue({ code: "custom", message: "solo_max_players is outside the allowed range" });
  if (game.solo_mode === "player_world" && (game.voting ?? !game.solo)) context.addIssue({ code: "custom", message: "player_world cannot enable voting" });
});

const artifactSchema = z.object({ id: serverId, version: nullableOptional(version), config: nullableOptional(serverId), config_target: nullableOptional(safePath) }).strict();
const modSchema = z.object({ id: serverId, version: nullableOptional(version), config: nullableOptional(serverId), config_target: z.enum(["config", "mods", "mod"]).optional(), config_path: nullableOptional(safePath) }).strict();
const worldSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("generated") }).strict(),
  z.object({ mode: z.literal("template"), id: serverId }).strict(),
  z.object({ mode: z.literal("persistent"), id: serverId, paths: z.array(safePath).min(1).optional() }).strict(),
]);

export const serverSchema = z.object({
  core: z.object({ kind: serverId, minecraft_version: version, loader_version: nullableOptional(version), java: z.enum(["21", "25"]), jar: nullableOptional(safePath) }).strict(),
  memory: z.object({ initial_mib: positive, maximum_mib: positive }).strict(),
  autostart: z.boolean().optional(), restart_delay_seconds: uint.optional(),
  daily_restart: nullableOptional(z.object({ hour: uint.max(23), minute: uint.max(59).optional(), empty_grace_seconds: positive.optional() }).strict()),
  idle_timeout_seconds: nullableOptional(positive), operator_players: z.boolean().optional(), gamevoting: nullableOptional(gameVotingSchema),
  plugins: z.array(artifactSchema).optional(), mods: z.array(modSchema).optional(), world: worldSchema.optional(),
  files: z.array(z.object({ source: safePath, target: optionalPath.optional() }).strict()).optional(), render_files: z.array(safePath).optional(),
  properties: z.record(z.string(), z.string()).optional(), environment: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).optional(),
  jvm_args: z.array(z.string()).optional(), server_args: z.array(z.string()).optional(), nogui: z.boolean().optional(), startup_timeout_seconds: positive.optional(),
}).strict().superRefine((server, context) => {
  if (server.memory.maximum_mib < server.memory.initial_mib) context.addIssue({ code: "custom", message: "maximum_mib must be at least initial_mib" });
  if ((server.jvm_args ?? []).some((argument) => argument.startsWith("-Dusing.aikars.flags=") || argument.startsWith("-Daikars.new.flags="))) context.addIssue({ code: "custom", message: "Aikar JVM marker options are not allowed" });
  const game = server.gamevoting;
  if (game?.solo_mode === "player_world" && (!game.solo || (game.solo_startup ?? "on_demand") !== "on_demand" || server.autostart || server.properties?.["level-name"] && server.properties["level-name"] !== "world" || server.world?.mode === "persistent")) context.addIssue({ code: "custom", message: "invalid player_world server configuration" });
  if (server.world?.mode === "persistent") {
    const paths = server.world.paths ?? ["world", "world_nether", "world_the_end"], normalized = paths.map((path) => path.toLowerCase());
    if (new Set(normalized).size !== normalized.length || normalized.some((path, index) => normalized.some((other, otherIndex) => index !== otherIndex && path.startsWith(`${other}/`)))) context.addIssue({ code: "custom", message: "persistent world paths must be unique and non-overlapping" });
    if (!paths.includes(server.properties?.["level-name"] ?? "world")) context.addIssue({ code: "custom", message: "persistent world paths must include level-name" });
  }
});

const externalServerSchema = z.object({ address: z.string().regex(/^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\]):[1-9][0-9]{0,4}$/), minecraft_version: version, gamevoting: gameVotingSchema }).strict();
export const externalServersSchema = z.record(serverId, externalServerSchema);

const sourceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("spigot_latest"), resource_id: uint, game_version: version }).strict(),
  z.object({ type: z.literal("curseforge_latest"), project_id: uint, game_version: version, loader_type: uint }).strict(),
  z.object({ type: z.literal("modrinth_latest"), project: z.string().min(1), game_version: version, loader: z.string().min(1) }).strict(),
  z.object({ type: z.literal("paper"), project: z.string().min(1), game_version: version }).strict(),
  z.object({ type: z.literal("fabric"), game_version: version }).strict(),
  z.object({ type: z.literal("file"), path: safePath.refine((path) => path.startsWith("depend/"), "file source must be in depend/") }).strict(),
  z.object({ type: z.literal("url"), url: z.string().url().refine((url) => url.startsWith("https://") && !new URL(url).username && !new URL(url).password, "resource URL must be credential-free HTTPS") }).strict(),
  z.object({ type: z.literal("oss"), key: safePath }).strict(),
  z.object({ type: z.literal("modrinth"), project: z.string().min(1), version: z.string().min(1), filename: z.string().min(1) }).strict(),
  z.object({ type: z.literal("curseforge"), project_id: uint, file_id: uint }).strict(),
  z.object({ type: z.literal("spigot"), resource_id: uint, version_id: uint }).strict(),
]);
const resourceOriginSchema = z.union([sourceSchema, z.strictObject({ type: z.literal("hangar"), project: z.string().min(1), version: z.string().min(1).max(300) })]);
const latestSources = ["spigot_latest", "curseforge_latest", "modrinth_latest", "paper", "fabric"];
export const resourceFileSchema = z.object({ target: safePath, sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(), sha512: nullableOptional(z.string().regex(/^[0-9a-f]{128}$/)), size: uint.optional(), source: sourceSchema, origin: resourceOriginSchema.optional() }).strict().superRefine((file, context) => {
  const upstreamModrinth = file.source.type === "modrinth" || (file.source.type === "url" && file.origin?.type === "modrinth" && file.source.url.startsWith("https://cdn.modrinth.com/"));
  if (!latestSources.includes(file.source.type) && file.source.type !== "file" && !file.sha256 && !(upstreamModrinth && file.sha512)) {
    context.addIssue({ code: "custom", message: "fixed resource requires SHA-256 or an upstream Modrinth SHA-512" });
  }
  if (file.source.type === "oss" && file.sha256) {
    const key = file.source.key, digest = file.sha256;
    if (!["jar", "tar.zst", "tar.gz"].some((extension) => key === `cas/sha256/${digest.slice(0, 2)}/${digest}.${extension}`)) context.addIssue({ code: "custom", message: "OSS key does not match its SHA-256" });
  }
});
const bundleSchema = z.object({ files: z.array(resourceFileSchema).min(1), archive: nullableOptional(safePath) }).strict().superRefine((bundle, context) => {
  const targets = bundle.files.map((file) => file.target.toLowerCase());
  if (new Set(targets).size !== targets.length) context.addIssue({ code: "custom", message: "duplicate resource target" });
  if (bundle.archive && !bundle.files.some((file) => file.target === bundle.archive)) context.addIssue({ code: "custom", message: "archive is not declared in files" });
});
export const manifestSchema = z.object({ schema_version: z.literal(1), artifacts: z.record(safePath, bundleSchema) }).strict();
export const resourcePackSchema = z.object({ uuid: z.string().uuid(), sha1: z.string().regex(/^[0-9a-f]{40}$/), sha256: z.string().regex(/^[0-9a-f]{64}$/), size: positive, pack_format: positive, link_id: serverId, url: z.string().url().refine((url) => url.startsWith("https://") && !new URL(url).username && !new URL(url).password, "pack URL must be credential-free HTTPS"), updated_at: z.string().datetime({ offset: true }) }).strict();
export const resourcePacksSchema = z.object({ schema_version: z.literal(1), packs: z.record(serverId, resourcePackSchema) }).strict();
export const manifestKinds = ["plugins", "mods", "cores", "worlds"] as const;

export type ServerDefinition = z.infer<typeof serverSchema>;
export type ResourceFile = z.infer<typeof resourceFileSchema>;
export type Bundle = z.infer<typeof bundleSchema>;
export type Manifest = z.infer<typeof manifestSchema>;
export type GameVoting = z.infer<typeof gameVotingSchema>;
export type ResourcePack = z.infer<typeof resourcePackSchema>;
export type ResourcePacks = z.infer<typeof resourcePacksSchema>;
export type ManifestKind = typeof manifestKinds[number];

export function editablePath(path: string): boolean {
  if (manifestKinds.some((kind) => path === `${kind}.json`) || path === "resourcepacks.json" || /^servers\/[A-Za-z0-9_-]+\.json$/.test(path)) return true;
  if (!path.startsWith("files/") || !safePath.safeParse(path).success || /(?:^|\/)(?:secret|secrets|private|credentials?|id_rsa)(?:[./_-]|$)/i.test(path)) return false;
  return /\.(?:txt|json|json5|ya?ml|toml|properties|conf|cfg|ini|xml|md|sh)$/i.test(path);
}

function parseJson(path: string, value: string, errors: string[]): unknown {
  try { return JSON.parse(value); } catch (error) { errors.push(`${path}: ${error instanceof Error ? error.message : "invalid JSON"}`); return undefined; }
}

export function validateSnapshot(files: Record<string, string>, readOnly: string[] = []): string[] {
  const errors: string[] = [];
  const manifests = {} as Partial<Record<ManifestKind, Manifest>>;
  for (const kind of manifestKinds) {
    const path = `${kind}.json`, raw = files[path];
    if (raw === undefined) { errors.push(`${path}: missing`); continue; }
    const result = manifestSchema.safeParse(parseJson(path, raw, errors));
    if (!result.success) errors.push(`${path}: ${result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`); else manifests[kind] = result.data;
  }
  const worlds = manifests.worlds;
  if (worlds) for (const [id, bundle] of Object.entries(worlds.artifacts)) if (!bundle.archive) errors.push(`worlds.json: ${id} requires an archive`);
  if (files["resourcepacks.json"] !== undefined) {
    const result = resourcePacksSchema.safeParse(parseJson("resourcepacks.json", files["resourcepacks.json"], errors));
    if (!result.success) errors.push(`resourcepacks.json: ${result.error.issues.map((issue) => issue.message).join("; ")}`);
  }
  const allPaths = [...Object.keys(files), ...readOnly];
  const inherited = new Set(readOnly);
  for (const [path, raw] of Object.entries(files)) {
    const match = /^servers\/([A-Za-z0-9_-]+)\.json$/.exec(path);
    if (!match) continue;
    const parsed = parseJson(path, raw, errors);
    if (match[1] === "external-servers") {
      const result = externalServersSchema.safeParse(parsed); if (!result.success) errors.push(`${path}: ${result.error.issues.map((issue) => issue.message).join("; ")}`);
      continue;
    }
    const result = serverSchema.safeParse(parsed);
    if (!result.success) { errors.push(`${path}: ${result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")}`); continue; }
    const server = result.data;
    if (!findCoreKey(server, manifests.cores)) errors.push(`${path}: core resource not found`);
    for (const item of server.plugins ?? []) if (!findArtifactKey(item.id, item.version ?? undefined, server.core.minecraft_version, manifests.plugins)) errors.push(`${path}: plugin ${item.id} resource not found`);
    for (const item of server.mods ?? []) if (!findArtifactKey(item.id, item.version ?? undefined, server.core.minecraft_version, manifests.mods)) errors.push(`${path}: mod ${item.id} resource not found`);
    if (server.world?.mode === "template" && !manifests.worlds?.artifacts[server.world.id]) errors.push(`${path}: world ${server.world.id} resource not found`);
    for (const layer of server.files ?? []) if (!allPaths.some((file) => file === `files/${layer.source}` || file.startsWith(`files/${layer.source}/`))) errors.push(`${path}: file layer ${layer.source} not found`);
    for (const renderPath of server.render_files ?? []) {
      const candidates = (server.files ?? []).flatMap((layer) => {
        const target = !layer.target || layer.target === "." ? "" : `${layer.target}/`;
        return renderPath.startsWith(target) ? [`files/${layer.source}/${renderPath.slice(target.length)}`] : [];
      });
      const existing = candidates.findLast((candidate) => Object.hasOwn(files, candidate) || inherited.has(candidate));
      const generated = renderPath === "server.properties" || renderPath === "eula.txt";
      if (!generated && !existing && candidates.some((candidate) => allPaths.some((entry) => entry.startsWith(candidate.slice(0, candidate.lastIndexOf("/") + 1))))) errors.push(`${path}: render file ${renderPath} not found in file layers`);
      if (existing && files[existing]) for (const placeholder of unknownPlaceholders(files[existing])) errors.push(`${path}: ${renderPath}:${placeholder.line} unknown template variable ${placeholder.name}`);
      if (renderPath === "server.properties") for (const [key, value] of Object.entries(server.properties ?? {})) {
        for (const placeholder of unknownPlaceholders(value)) errors.push(`${path}: properties.${key} unknown template variable ${placeholder.name}`);
      }
    }
  }
  return errors;
}

export function findCoreKey(definition: ServerDefinition, manifest?: Manifest): string | undefined {
  if (!manifest) return undefined;
  const root = definition.core.kind, candidates = definition.core.loader_version ? [`${definition.core.minecraft_version}-${definition.core.loader_version}`, definition.core.minecraft_version, definition.core.loader_version, "common"] : [definition.core.minecraft_version, "common"];
  return candidates.map((candidate) => `${root}/${candidate}`).find((key) => manifest.artifacts[key] !== undefined);
}

const numericVersion = (value: string): number[] | undefined => { const parts = value.split("."); return parts.length >= 2 && parts.length <= 3 && parts.every((part) => /^\d+$/.test(part)) ? parts.map(Number) : undefined; };
const compare = (left: number[], right: number[]) => { for (let i = 0; i < Math.max(left.length, right.length); i++) { const difference = (left[i] ?? 0) - (right[i] ?? 0); if (difference) return difference; } return 0; };
export function findArtifactKey(id: string, explicit: string | null | undefined, minecraftVersion: string, manifest?: Manifest): string | undefined {
  if (!manifest) return undefined;
  if (explicit) return manifest.artifacts[`${id}/${explicit}`] ? `${id}/${explicit}` : undefined;
  const exact = `${id}/${minecraftVersion}`; if (manifest.artifacts[exact]) return exact;
  const current = numericVersion(minecraftVersion), ranges: { key: string; lower: number[]; upper: number[] }[] = [];
  if (current) for (const key of Object.keys(manifest.artifacts)) { const name = key.startsWith(`${id}/`) ? key.slice(id.length + 1) : "", [low, high, extra] = name.split("-"); const lower = numericVersion(low ?? ""), upper = numericVersion(high ?? ""); if (!extra && lower && upper && compare(lower, current) <= 0 && compare(current, upper) <= 0) ranges.push({ key, lower, upper }); }
  ranges.sort((a, b) => compare(b.lower, a.lower) || compare(a.upper, b.upper) || a.key.localeCompare(b.key));
  return ranges[0]?.key ?? (manifest.artifacts[`${id}/common`] ? `${id}/common` : undefined);
}
