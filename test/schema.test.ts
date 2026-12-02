import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { editablePath, externalServersSchema, findArtifactKey, manifestKinds, manifestSchema, resourcePacksSchema, serverSchema, validateSnapshot } from "../shared/schema.ts";
import { parseMinecraftText, renderVariables, unknownPlaceholders } from "../shared/mc-text.ts";
import { packUuid } from "../shared/uuid.ts";

const fixtureRoot = process.env.MINIGAMES_CONFIG_PATH ?? resolve(import.meta.dirname, "../../minigames/shtechcraft-minigames");
const json = (path: string): unknown => JSON.parse(readFileSync(resolve(fixtureRoot, path), "utf8"));

describe("production-compatible schemas", () => {
  it("accepts all managed and external server definitions", () => {
    const names = readdirSync(resolve(fixtureRoot, "servers")).filter((name) => name.endsWith(".json"));
    expect(names).toHaveLength(36);
    for (const name of names) {
      const schema = name === "external-servers.json" ? externalServersSchema : serverSchema;
      expect(schema.safeParse(json(`servers/${name}`)), name).toMatchObject({ success: true });
    }
  });

  it("accepts every manifest and resource pack index", () => {
    for (const kind of manifestKinds) expect(manifestSchema.safeParse(json(`${kind}.json`)), kind).toMatchObject({ success: true });
    expect(resourcePacksSchema.safeParse(json("resourcepacks.json"))).toMatchObject({ success: true });
  });

  it("rejects unknown fields and reports broken snapshot references", () => {
    expect(serverSchema.safeParse({ ...(json("servers/Proxy.json") as object), typo: true }).success).toBe(false);
    const files: Record<string, string> = {};
    for (const kind of manifestKinds) files[`${kind}.json`] = readFileSync(resolve(fixtureRoot, `${kind}.json`), "utf8");
    files["resourcepacks.json"] = readFileSync(resolve(fixtureRoot, "resourcepacks.json"), "utf8");
    for (const name of readdirSync(resolve(fixtureRoot, "servers")).filter((name) => name.endsWith(".json"))) files[`servers/${name}`] = readFileSync(resolve(fixtureRoot, "servers", name), "utf8");
    const readOnly = readdirSync(resolve(fixtureRoot, "files")).map((name) => `files/${name}`);
    expect(validateSnapshot(files, readOnly)).toEqual([]);
  });

  it("validates templated properties that Scheduler generates before rendering", () => {
    const files: Record<string, string> = Object.fromEntries(manifestKinds.map((kind) => [`${kind}.json`, readFileSync(resolve(fixtureRoot, `${kind}.json`), "utf8")]));
    const server = serverSchema.parse(json("servers/GScard.json"));
    files["servers/GScard.json"] = JSON.stringify(server);
    const layer = server.files![0]!.source;
    files[`files/${layer}/bukkit.yml`] = "settings: {}";
    const readOnly = (server.files ?? []).map(({ source }) => `files/${source}/README.md`)
      .concat((server.render_files ?? []).filter((path) => path !== "server.properties").map((path) => `files/${layer}/${path}`));
    expect(validateSnapshot(files, readOnly)).toEqual([]);
    files["servers/GScard.json"] = JSON.stringify({ ...server, properties: { ...server.properties, motd: "${MISSING}" } });
    expect(validateSnapshot(files, readOnly)).toEqual(["servers/GScard.json: properties.motd unknown template variable MISSING"]);
  });
});

describe("shared selectors and formatting", () => {
  it("selects the narrowest compatible artifact range", () => {
    const manifest = manifestSchema.parse({ schema_version: 1, artifacts: { "demo/1.20-1.21.4": { files: [{ target: "a.jar", source: { type: "file", path: "depend/a.jar" } }] }, "demo/1.21-1.22": { files: [{ target: "b.jar", source: { type: "file", path: "depend/b.jar" } }] } } });
    expect(findArtifactKey("demo", undefined, "1.21.4", manifest)).toBe("demo/1.21-1.22");
  });

  it("enforces scheduler lifecycle and editable-file safety rules", () => {
    const proxy = json("servers/Proxy.json") as Record<string, unknown>;
    expect(serverSchema.safeParse({ ...proxy, idle_timeout_seconds: 0 }).success).toBe(false);
    expect(serverSchema.safeParse({ ...proxy, jvm_args: ["-Dusing.aikars.flags=true"] }).success).toBe(false);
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
