import { expect, it } from "vitest";
import { recoverResourceOrigins } from "../ops/release/recover-resource-origins.mjs";

it("recovers only matching import paths without changing the delivered object", () => {
  const empty = { schema_version: 1, artifacts: {} };
  const current = { "cores.json": empty, "plugins.json": empty, "worlds.json": empty };
  const source = { type: "modrinth_latest", project: "fabric-api", game_version: "26.2", loader: "fabric" };
  const cached = (id, path) => ({ files: [{ target: "api.jar", source: { type: "file", path: path ?? `depend/snapshot/mods/${id}/26.2/api.jar` }, sha256: "a".repeat(64), size: 17 }] });
  const original = (sha256) => ({ files: [{ target: "api.jar", source, ...(sha256 ? { sha256 } : {}) }] });
  const approved = { ...current, "mods.json": { ...empty, artifacts: {
    "match/26.2": cached("match"), "changed/26.2": cached("changed"), "new/26.2": cached("new", "depend/built-after-import.jar"),
  } } };
  const initial = { ...current, "mods.json": { ...empty, artifacts: {
    "match/26.2": original(), "changed/26.2": original("b".repeat(64)), "new/26.2": original(),
  } } };
  const changes = recoverResourceOrigins(approved, initial);
  const recovered = JSON.parse(changes["mods.json"]).artifacts;
  expect(recovered["match/26.2"].files[0]).toEqual({ ...approved["mods.json"].artifacts["match/26.2"].files[0], origin: source });
  expect(recovered["changed/26.2"]).toEqual(approved["mods.json"].artifacts["changed/26.2"]);
  expect(recovered["new/26.2"]).toEqual(approved["mods.json"].artifacts["new/26.2"]);
});
