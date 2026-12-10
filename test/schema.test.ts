import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { editablePath, externalServersSchema, findArtifactKey, manifestKinds, manifestSchema, resourcePacksSchema, serverSchema, validateSnapshot } from "../shared/schema.ts";
import { parseMinecraftText, renderVariables, unknownPlaceholders } from "../shared/mc-text.ts";
import { packUuid } from "../shared/uuid.ts";

const sha256 = "a".repeat(64);
const sha1 = "b".repeat(40);

const proxyServer = {
  core: { kind: "velocity", minecraft_version: "3.4.0", java: "21" as const, jar: "velocity.jar" },
  memory: { initial_mib: 512, maximum_mib: 1024 },
  autostart: true,
  plugins: [{ id: "luckperms" }],
  files: [{ source: "Proxy", target: "." }],
  render_files: ["velocity.toml"],
};

const gameServer = {
  core: { kind: "paper", minecraft_version: "1.21.4", java: "21" as const, jar: "paper.jar" },
  memory: { initial_mib: 2048, maximum_mib: 4096 },
  idle_timeout_seconds: 300,
  gamevoting: {
    id: "bingo",
    name: "&aBingo",
    material: "MAP",
    min_players: 2,
    max_players: 16,
    permission: "minigames.bingo",
  },
  plugins: [{ id: "luckperms" }],
  mods: [{ id: "fabric-api", version: "1.21.4" }],
  world: { mode: "template" as const, id: "bingo-arena" },
  files: [{ source: "Bingo", target: "." }],
  render_files: ["server.properties", "bukkit.yml"],
  properties: {
    motd: "${SERVER_ID}",
    "resource-pack": "${RESOURCE_PACK_URL}",
    "resource-pack-sha1": "${RESOURCE_PACK_SHA1}",
  },
};

const externalServers = {
  Survival: {
    address: "survival.example.com:25565",
    minecraft_version: "1.21.4",
    gamevoting: {
      id: "survival",
      name: "Survival",
      material: "GRASS_BLOCK",
      voting: false,
    },
  },
};

const baseManifests = {
  cores: {
    schema_version: 1 as const,
    artifacts: {
      "velocity/3.4.0": { files: [{ target: "velocity.jar", source: { type: "paper" as const, project: "velocity", game_version: "3.4.0" } }] },
      "paper/1.21.4": { files: [{ target: "paper.jar", source: { type: "paper" as const, project: "paper", game_version: "1.21.4" } }] },
    },
  },
  plugins: {
    schema_version: 1 as const,
    artifacts: {
      "luckperms/common": { files: [{ target: "luckperms.jar", sha256, source: { type: "oss" as const, key: `cas/sha256/aa/${sha256}.jar` } }] },
    },
  },
  mods: {
    schema_version: 1 as const,
    artifacts: {
      "fabric-api/1.21.4": { files: [{ target: "fabric-api.jar", sha256, source: { type: "modrinth" as const, project: "P7dR8mSH", version: "abc123", filename: "fabric-api.jar" } }] },
    },
  },
  worlds: {
    schema_version: 1 as const,
    artifacts: {
      "bingo-arena": {
        archive: "bingo-arena.tar.zst",
        files: [{ target: "bingo-arena.tar.zst", sha256, source: { type: "oss" as const, key: `cas/sha256/aa/${sha256}.tar.zst` } }],
      },
    },
  },
};

const baseResourcePacks = {
  schema_version: 1 as const,
  packs: {
    Bingo: {
      uuid: "11111111-1111-4111-8111-111111111111",
      sha1,
      sha256,
      size: 1024,
      pack_format: 46,
      link_id: "bingo_pack",
      url: "https://dl.example.com/packs/bingo",
      updated_at: "2026-01-01T00:00:00Z",
    },
  },
};

function buildSnapshot(): Record<string, string> {
  return {
    "cores.json": JSON.stringify(baseManifests.cores),
    "plugins.json": JSON.stringify(baseManifests.plugins),
    "mods.json": JSON.stringify(baseManifests.mods),
    "worlds.json": JSON.stringify(baseManifests.worlds),
    "resourcepacks.json": JSON.stringify(baseResourcePacks),
    "servers/Proxy.json": JSON.stringify(proxyServer),
    "servers/Bingo.json": JSON.stringify(gameServer),
    "servers/external-servers.json": JSON.stringify(externalServers),
    "files/Proxy/velocity.toml": "bind = \"0.0.0.0:${SERVER_PORT}\"\n",
    "files/Bingo/bukkit.yml": "settings: {}\n",
  };
}

describe("schema validation", () => {
  it("accepts valid managed servers, external servers, manifests, and resource pack index", () => {
    expect(serverSchema.safeParse(proxyServer).success).toBe(true);
    expect(serverSchema.safeParse(gameServer).success).toBe(true);
    expect(externalServersSchema.safeParse(externalServers).success).toBe(true);
    for (const kind of manifestKinds) {
      expect(manifestSchema.safeParse(baseManifests[kind]), kind).toMatchObject({ success: true });
    }
    expect(resourcePacksSchema.safeParse(baseResourcePacks)).toMatchObject({ success: true });
    expect(validateSnapshot(buildSnapshot())).toEqual([]);
  });

  it("rejects unknown fields and reports broken snapshot references", () => {
    expect(serverSchema.safeParse({ ...proxyServer, typo: true }).success).toBe(false);
    const broken = buildSnapshot();
    broken["servers/Bingo.json"] = JSON.stringify({
      ...gameServer,
      plugins: [{ id: "missing-plugin" }],
      world: { mode: "template", id: "missing-world" },
    });
    expect(validateSnapshot(broken)).toEqual([
      "servers/Bingo.json: plugin missing-plugin resource not found",
      "servers/Bingo.json: world missing-world resource not found",
    ]);
  });

  it("validates templated properties that Scheduler generates before rendering", () => {
    const files = buildSnapshot();
    expect(validateSnapshot(files)).toEqual([]);
    files["servers/Bingo.json"] = JSON.stringify({
      ...gameServer,
      properties: { ...gameServer.properties, motd: "${MISSING}" },
    });
    expect(validateSnapshot(files)).toEqual(["servers/Bingo.json: properties.motd unknown template variable MISSING"]);
  });
});

describe("shared selectors and formatting", () => {
  it("selects the narrowest compatible artifact range", () => {
    const manifest = manifestSchema.parse({ schema_version: 1, artifacts: { "demo/1.20-1.21.4": { files: [{ target: "a.jar", source: { type: "file", path: "depend/a.jar" } }] }, "demo/1.21-1.22": { files: [{ target: "b.jar", source: { type: "file", path: "depend/b.jar" } }] } } });
    expect(findArtifactKey("demo", undefined, "1.21.4", manifest)).toBe("demo/1.21-1.22");
  });

  it("enforces scheduler lifecycle and editable-file safety rules", () => {
    expect(serverSchema.safeParse({ ...proxyServer, idle_timeout_seconds: 0 }).success).toBe(false);
    expect(serverSchema.safeParse({ ...proxyServer, jvm_args: ["-Dusing.aikars.flags=true"] }).success).toBe(false);
    expect(editablePath("files/Lobby/config.yml")).toBe(true);
    expect(editablePath("files/Lobby/private.key")).toBe(false);
    expect(editablePath("files/Lobby/world/region.mca")).toBe(false);
  });

  it("renders known variables and locates unknown placeholders", async () => {
    expect(renderVariables("${SERVER_ID}/${NOPE}", { SERVER_ID: "Lobby" })).toBe("Lobby/${NOPE}");
    expect(unknownPlaceholders("ok\n${NOPE}")).toEqual([{ line: 2, name: "NOPE" }]);
    expect(parseMinecraftText("&aGo &lNow")).toEqual([{ text: "Go ", style: { color: "#55ff55" } }, { text: "Now", style: { color: "#55ff55", bold: true } }]);
    expect(await packUuid("example")).toBe("7cb48787-6d91-5b9f-bc60-f30298ea5736");
  });
});

const productionFixtureRoot = process.env.MINIGAMES_CONFIG_PATH ?? resolve(import.meta.dirname, "../../minigames/shtechcraft-minigames");
const hasProductionFixtures = existsSync(resolve(productionFixtureRoot, "servers"));

describe.skipIf(!hasProductionFixtures)("production config regression", () => {
  const json = (path: string): unknown => JSON.parse(readFileSync(resolve(productionFixtureRoot, path), "utf8"));

  it("accepts all production server definitions and manifests", () => {
    const names = readdirSync(resolve(productionFixtureRoot, "servers")).filter((name) => name.endsWith(".json"));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const schema = name === "external-servers.json" ? externalServersSchema : serverSchema;
      expect(schema.safeParse(json(`servers/${name}`)), name).toMatchObject({ success: true });
    }
    for (const kind of manifestKinds) {
      expect(manifestSchema.safeParse(json(`${kind}.json`)), kind).toMatchObject({ success: true });
    }
    expect(resourcePacksSchema.safeParse(json("resourcepacks.json"))).toMatchObject({ success: true });
  });

  it("validates the complete production snapshot", () => {
    const files: Record<string, string> = {};
    for (const kind of manifestKinds) files[`${kind}.json`] = readFileSync(resolve(productionFixtureRoot, `${kind}.json`), "utf8");
    files["resourcepacks.json"] = readFileSync(resolve(productionFixtureRoot, "resourcepacks.json"), "utf8");
    for (const name of readdirSync(resolve(productionFixtureRoot, "servers")).filter((name) => name.endsWith(".json"))) {
      files[`servers/${name}`] = readFileSync(resolve(productionFixtureRoot, "servers", name), "utf8");
    }
    const readOnly = readdirSync(resolve(productionFixtureRoot, "files")).map((name) => `files/${name}`);
    expect(validateSnapshot(files, readOnly)).toEqual([]);
  });
});
