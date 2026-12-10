import { useState } from "react";
import type { ReactNode } from "react";
import type { Manifest, ResourceFile, ServerDefinition } from "../../../shared/schema.ts";
import { version as versionSchema } from "../../../shared/schema.ts";
import { jsonFile, jsonText, type Draft } from "../../store/draft.ts";
import { Badge, ReadOnlyContext, Tabs } from "../ui/index.tsx";
import ResourceResolverDialog from "../ResourceResolverDialog.tsx";
import { stateLabels } from "../../runtime.ts";
import ComponentsTab from "./ComponentsTab.tsx";
import FilesTab from "./FilesTab.tsx";
import LobbyTab from "./LobbyTab.tsx";
import RuntimeTab from "./RuntimeTab.tsx";
import WorldTab from "./WorldTab.tsx";

type Props = {
  id: string;
  definition: ServerDefinition;
  draft: Draft;
  actions: ReactNode;
  readOnly?: boolean;
  runtime?: { state?: string; stale: boolean };
};

type Tab = "runtime" | "components" | "world" | "lobby" | "files";
const copy = <T,>(value: T): T => structuredClone(value);

export default function ServerEditor({ id, definition, draft, actions, readOnly = false, runtime }: Props) {
  const [tab, setTab] = useState<Tab>("runtime");
  const [resolver, setResolver] = useState<"plugins" | "mods" | null>(null);

  const save = (next: ServerDefinition, extra: Record<string, string | null> = {}) =>
    draft.patch({ [`servers/${id}.json`]: jsonText(next), ...extra });
  const update = (mutate: (next: ServerDefinition) => void) => {
    const next = copy(definition);
    mutate(next);
    save(next);
  };

  const switchCore = (kind: "paper" | "fabric" | "velocity", version: string) => {
    const next = copy(definition);
    if (!versionSchema.safeParse(version).success || (kind === next.core.kind && version === next.core.minecraft_version)) return;
    const cores: Manifest = jsonFile<Manifest>(draft.files, "cores.json") ?? { schema_version: 1, artifacts: {} };
    const key = `${kind}/${version}`;
    const existing = cores.artifacts[key];
    const target =
      existing?.files.find((file) => !file.target.includes("/") && file.target.endsWith(".jar"))?.target ??
      (kind === "fabric" ? "fabric-server-launch.jar" : `${kind}.jar`);
    next.core = { kind, minecraft_version: version, java: next.core.java, jar: target };
    if (existing) {
      save(next);
      return;
    }
    cores.artifacts[key] = {
      files: [{ target, source: kind === "fabric" ? { type: "fabric", game_version: version } : { type: "paper", project: kind, game_version: version } }],
    };
    save(next, { "cores.json": jsonText(cores) });
  };

  const loader = definition.core.kind === "velocity" ? "velocity" : definition.core.kind === "fabric" ? "fabric" : "paper";
  const componentKind = definition.core.kind === "fabric" ? "mods" : "plugins";
  const componentCount = (definition[componentKind] ?? []).length;
  const proxy = definition.core.kind === "velocity";
  const fixedServer = id === "Proxy" || id === "Lobby";

  const tabs: { value: Tab; label: string; count?: number }[] = [
    { value: "runtime", label: "运行" },
    { value: "components", label: componentKind === "mods" ? "模组" : "插件", count: componentCount },
    ...(proxy ? [] : [{ value: "world" as const, label: "世界" }]),
    ...(fixedServer || proxy ? [] : [{ value: "lobby" as const, label: "大厅菜单" }]),
    { value: "files", label: "文件" },
  ];
  const activeTab = tabs.some((item) => item.value === tab) ? tab : "runtime";

  const addResolved = (kind: "plugins" | "mods", items: { id: string; resource: ResourceFile }[]) => {
    const path = `${kind}.json`;
    const manifest: Manifest = jsonFile<Manifest>(draft.files, path) ?? { schema_version: 1, artifacts: {} };
    const next = copy(definition);
    for (const item of items) {
      const version = definition.core.minecraft_version;
      const key = `${item.id}/${version}`;
      const bundle = manifest.artifacts[key];
      const existingFile = bundle?.files.length === 1 ? bundle.files[0] : undefined;
      const previous = existingFile?.origin ?? existingFile?.source;
      const incoming = item.resource.origin ?? item.resource.source;
      const sameFile = existingFile && ((item.resource.sha256 && existingFile.sha256 === item.resource.sha256)
        || (item.resource.sha512 && existingFile.sha512 === item.resource.sha512)
        || (previous?.type === "modrinth" && incoming.type === "modrinth"
          && previous.project === incoming.project && previous.version === incoming.version && previous.filename === incoming.filename
          && !(item.resource.sha256 && existingFile.sha256 && item.resource.sha256 !== existingFile.sha256)
          && !(item.resource.sha512 && existingFile.sha512 && item.resource.sha512 !== existingFile.sha512)));
      if (bundle && !sameFile) {
        throw new Error(`资源 ${key} 已存在，未覆盖`);
      }
      manifest.artifacts[key] ??= { files: [item.resource] };
      const list = (next[kind] ??= []);
      const existing = list.find((entry) => entry.id === item.id);
      if (existing) existing.version = version;
      else list.push({ id: item.id, version });
    }
    save(next, { [path]: jsonText(manifest) });
    setResolver(null);
  };

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="font-mono text-xl font-semibold tracking-tight">{id}</h2>
          <Badge tone="neutral" className="font-mono">
            {definition.core.kind} {definition.core.minecraft_version} · Java {definition.core.java}
          </Badge>
          {runtime?.state && (
            <Badge tone={runtime.stale ? "warning" : runtime.state === "ready" ? "positive" : "neutral"}>
              {runtime.stale && "数据已过期 · "}
              {stateLabels[runtime.state] ?? runtime.state}
            </Badge>
          )}
          {readOnly && <Badge tone="warning">只读</Badge>}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">{actions}</div>
      </header>

      <Tabs<Tab> value={activeTab} onChange={setTab} options={tabs} />

      <ReadOnlyContext.Provider value={readOnly}>
        {activeTab === "runtime" && <RuntimeTab definition={definition} update={update} switchCore={switchCore} />}
        {activeTab === "components" && (
          <ComponentsTab draft={draft} definition={definition} onResolve={readOnly ? undefined : setResolver} update={update} />
        )}
        {activeTab === "world" && <WorldTab id={id} definition={definition} draft={draft} save={save} readOnly={readOnly} />}
        {activeTab === "lobby" && <LobbyTab id={id} game={definition.gamevoting} update={update} />}
        {activeTab === "files" && <FilesTab id={id} definition={definition} draft={draft} save={save} canEdit={!readOnly} />}
      </ReadOnlyContext.Provider>
      {resolver && !readOnly && (
        <ResourceResolverDialog
          loader={loader}
          gameVersion={definition.core.minecraft_version}
          onAdd={(items) => addResolved(resolver, items)}
          onClose={() => setResolver(null)}
        />
      )}
    </div>
  );
}
