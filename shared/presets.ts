import { findArtifactKey, type Manifest, type ServerDefinition } from "./schema.ts";

export type ServerPreset = Pick<ServerDefinition, "files" | "render_files" | "plugins" | "mods">;

const shared = {
  paper: { source: "shared-achievement-paper", render: "plugins/AchievementHook/config.yml" },
  fabric: { source: "shared-achievement-fabric", render: "config/achievement-hook.json" },
} as const;

export function sharedServerPreset(kind: "paper" | "fabric", minecraftVersion: string, manifest: Manifest): ServerPreset {
  const componentIds = ["scheduler-bridge", "luckperms", "achievement-hook"];
  const components = componentIds.flatMap((id) => {
    const key = findArtifactKey(id, undefined, minecraftVersion, manifest);
    return key ? [{ id, version: key.slice(id.length + 1) }] : [];
  });
  const layer = shared[kind];
  return {
    files: [{ source: layer.source, target: "." }],
    render_files: [layer.render],
    plugins: kind === "paper" ? components : [],
    mods: kind === "fabric" ? components : [],
  };
}

export const paperSharedPreset: ServerPreset = { files: [{ source: shared.paper.source, target: "." }], render_files: [shared.paper.render], plugins: [], mods: [] };
export const fabricSharedPreset: ServerPreset = { files: [{ source: shared.fabric.source, target: "." }], render_files: [shared.fabric.render], plugins: [], mods: [] };
export const proxyPreset: ServerPreset = { files: [{ source: "Proxy", target: "." }], render_files: ["plugins/luckperms/config.yml", "velocity.toml"], plugins: [], mods: [] };
export const serverPresets = { paper: paperSharedPreset, fabric: fabricSharedPreset, velocity: proxyPreset } as const;
