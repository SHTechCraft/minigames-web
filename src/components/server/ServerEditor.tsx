import { useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { GameVoting, Manifest, ResourceFile, ResourcePack, ResourcePacks, ServerDefinition } from "../../../shared/schema.ts";
import { editablePath, findArtifactKey, version as versionSchema } from "../../../shared/schema.ts";
import { unknownPlaceholders } from "../../../shared/mc-text.ts";
import { findRegisteredPack, readPackReference } from "../../../shared/resource-pack-references.ts";
import { jsonFile, jsonText, type Draft } from "../../store/draft.ts";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Checkbox,
  Collapsible,
  Dialog,
  EmptyState,
  Field,
  Input,
  NumberInput,
  ReadOnlyContext,
  Select,
  Switch,
  SwitchRow,
  Tabs,
  Textarea,
  cn,
  formatBytes,
} from "../ui/index.tsx";
import { ChevronRightIcon, FileCodeIcon, FolderIcon, FolderOpenIcon, LoaderIcon, PackageIcon, PencilIcon, PlusIcon, SearchIcon, TrashIcon } from "../ui/icons.tsx";
import PackDropzone from "../PackDropzone.tsx";
import ResourceResolverDialog from "../ResourceResolverDialog.tsx";
import WorldDropzone from "../WorldDropzone.tsx";
import GameVotingPreview from "./GameVotingPreview.tsx";
import { stateLabels } from "../../runtime.ts";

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
const lines = (value?: string[]) => (value ?? []).join("\n");
const fromLines = (value: string) => (value ? value.split("\n") : []);
const highFrequency = ["gamemode", "difficulty", "pvp", "max-players", "view-distance", "simulation-distance", "allow-flight", "enable-command-block"];

const coreKindOptions = [
  { value: "paper", label: "paper" },
  { value: "fabric", label: "fabric" },
  { value: "velocity", label: "velocity" },
];
const javaOptions = [
  { value: "21", label: "Java 21" },
  { value: "25", label: "Java 25" },
];
const worldModeOptions = [
  { value: "generated", label: "自动生成" },
  { value: "template", label: "地图模板" },
  { value: "persistent", label: "持久世界" },
];
const soloModeOptions = [
  { value: "shared", label: "共享世界" },
  { value: "player_world", label: "玩家独立存档" },
];
const soloStartupOptions = [
  { value: "on_demand", label: "按需启动" },
  { value: "always", label: "常驻运行" },
];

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
        {activeTab === "runtime" && <Runtime definition={definition} update={update} switchCore={switchCore} />}
        {activeTab === "components" && (
          <Components draft={draft} definition={definition} onResolve={readOnly ? undefined : setResolver} update={update} />
        )}
        {activeTab === "world" && <World id={id} definition={definition} draft={draft} save={save} readOnly={readOnly} />}
        {activeTab === "lobby" && <Lobby id={id} game={definition.gamevoting} update={update} />}
        {activeTab === "files" && <Files id={id} definition={definition} draft={draft} save={save} canEdit={!readOnly} />}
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

function Runtime({
  definition,
  update,
  switchCore,
}: {
  definition: ServerDefinition;
  update: (fn: (next: ServerDefinition) => void) => void;
  switchCore: (kind: "paper" | "fabric" | "velocity", version: string) => void;
}) {
  const hiddenProperties = Object.fromEntries(Object.entries(definition.properties ?? {}).filter(([key]) => key === "server-ip" || key === "server-port"));
  const editableProperties = Object.fromEntries(
    Object.entries(definition.properties ?? {}).filter(([key]) => !Object.hasOwn(hiddenProperties, key) && !highFrequency.includes(key)),
  );
  const setNumber = (field: "initial_mib" | "maximum_mib", value: string) =>
    update((next) => {
      if (value !== "") next.memory[field] = Number(value);
    });

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Card>
        <CardHeader title="核心与内存" />
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="核心">
            <Select
              className="font-mono"
              value={definition.core.kind}
              options={coreKindOptions}
              onValueChange={(value) => switchCore(value as "paper" | "fabric" | "velocity", definition.core.minecraft_version)}
            />
          </Field>
          <Field label={definition.core.kind === "velocity" ? "Velocity 版本" : "Minecraft 版本"}>
            <Input
              className="font-mono"
              key={definition.core.minecraft_version}
              defaultValue={definition.core.minecraft_version}
              onBlur={(event) => {
                const value = event.currentTarget.value.trim();
                if (versionSchema.safeParse(value).success) switchCore(definition.core.kind as "paper" | "fabric" | "velocity", value);
                else event.currentTarget.value = definition.core.minecraft_version;
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </Field>
          <Field label="Java">
            <Select
              className="font-mono"
              value={definition.core.java}
              options={javaOptions}
              onValueChange={(value) =>
                update((n) => {
                  n.core.java = value as "21" | "25";
                })
              }
            />
          </Field>
          <Field label="核心文件">
            <Input
              className="font-mono"
              placeholder="自动"
              value={definition.core.jar ?? ""}
              onChange={(e) =>
                update((n) => {
                  n.core.jar = e.target.value || null;
                })
              }
            />
          </Field>
          <Field label="初始内存" hint="MiB">
            <NumberInput min={1} step={256} value={definition.memory.initial_mib} onChange={(value) => setNumber("initial_mib", value)} />
          </Field>
          <Field label="最大内存" hint="MiB">
            <NumberInput
              min={definition.memory.initial_mib}
              step={256}
              value={definition.memory.maximum_mib}
              onChange={(value) => setNumber("maximum_mib", value)}
            />
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader title="生命周期" />
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="重启延迟" hint="秒">
            <NumberInput
              min={0}
              value={definition.restart_delay_seconds ?? 5}
              onChange={(value) =>
                update((n) => {
                  n.restart_delay_seconds = Number(value || 0);
                })
              }
            />
          </Field>
          <Field label="空服关闭" hint="秒">
            <NumberInput
              min={1}
              step={60}
              placeholder="禁用"
              value={definition.idle_timeout_seconds ?? ""}
              onChange={(value) =>
                update((n) => {
                  n.idle_timeout_seconds = value === "" ? null : Number(value);
                })
              }
            />
          </Field>
          <Field label="启动超时" hint="秒">
            <NumberInput
              min={1}
              step={30}
              value={definition.startup_timeout_seconds ?? 180}
              onChange={(value) =>
                update((n) => {
                  n.startup_timeout_seconds = Number(value || 1);
                })
              }
            />
          </Field>
          <Field label="每日重启" hint="时 0–23">
            <NumberInput
              min={0}
              max={23}
              placeholder="关闭"
              value={definition.daily_restart?.hour ?? ""}
              onChange={(value) =>
                update((n) => {
                  n.daily_restart = value === "" ? null : { ...n.daily_restart, hour: Number(value) };
                })
              }
            />
          </Field>
          {definition.daily_restart && (
            <>
              <Field label="每日重启" hint="分 0–59">
                <NumberInput
                  min={0}
                  max={59}
                  value={definition.daily_restart.minute ?? 0}
                  onChange={(value) =>
                    update((n) => {
                      n.daily_restart!.minute = Number(value || 0);
                    })
                  }
                />
              </Field>
              <Field label="等待空服" hint="秒">
                <NumberInput
                  min={1}
                  step={30}
                  value={definition.daily_restart.empty_grace_seconds ?? 300}
                  onChange={(value) =>
                    update((n) => {
                      n.daily_restart!.empty_grace_seconds = Number(value || 1);
                    })
                  }
                />
              </Field>
            </>
          )}
          <SwitchRow
            label="自动启动"
            checked={definition.autostart ?? false}
            onCheckedChange={(checked) =>
              update((n) => {
                n.autostart = checked;
              })
            }
          />
          <SwitchRow
            label="无图形界面"
            checked={definition.nogui ?? true}
            onCheckedChange={(checked) =>
              update((n) => {
                n.nogui = checked;
              })
            }
          />
        </div>
      </Card>

      {definition.core.kind !== "velocity" && (
        <Card>
          <CardHeader title="server.properties" />
          <div className="grid gap-3.5 sm:grid-cols-2">
            {highFrequency.map((key) => (
              <Field key={key} label={<code className="text-[11px]">{key}</code>}>
                <Input
                  className="font-mono"
                  placeholder="默认"
                  value={definition.properties?.[key] ?? ""}
                  onChange={(event) =>
                    update((next) => {
                      const properties = (next.properties ??= {});
                      if (event.target.value === "") delete properties[key];
                      else properties[key] = event.target.value;
                    })
                  }
                />
              </Field>
            ))}
          </div>
          <div className="mt-4 border-t border-border pt-3">
            <Collapsible title="其他" meta={`${Object.keys(editableProperties).length}`}>
              <KeyValues
                values={editableProperties}
                protectedKeys={["server-port", "server-ip", ...highFrequency]}
                onChange={(values) =>
                  update((next) => {
                    next.properties = {
                      ...hiddenProperties,
                      ...Object.fromEntries(Object.entries(definition.properties ?? {}).filter(([key]) => highFrequency.includes(key))),
                      ...values,
                    };
                  })
                }
              />
            </Collapsible>
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title="环境与 JVM" />
        <div className="grid gap-4">
          <div className="space-y-2">
            <span className="text-xs font-medium text-foreground/90">环境变量</span>
            {!Object.keys(definition.environment ?? {}).length && <p className="text-xs text-muted-foreground">无</p>}
            <KeyValues
              values={definition.environment ?? {}}
              onChange={(values) =>
                update((next) => {
                  next.environment = values;
                })
              }
            />
          </div>
          <Field label="JVM 参数" hint="每行一个">
            <Textarea
              className="font-mono text-xs"
              rows={5}
              value={lines(definition.jvm_args)}
              onChange={(e) =>
                update((n) => {
                  n.jvm_args = fromLines(e.target.value);
                })
              }
            />
          </Field>
          <Field label="服务端参数" hint="每行一个">
            <Textarea
              className="font-mono text-xs"
              rows={3}
              value={lines(definition.server_args)}
              onChange={(e) =>
                update((n) => {
                  n.server_args = fromLines(e.target.value);
                })
              }
            />
          </Field>
        </div>
      </Card>
    </div>
  );
}

function KeyValues({
  values,
  onChange,
  protectedKeys = [],
}: {
  values: Record<string, string>;
  onChange: (v: Record<string, string>) => void;
  protectedKeys?: string[];
}) {
  const readOnly = useContext(ReadOnlyContext);
  const [key, setKey] = useState("");
  const entries = Object.entries(values);
  const name = key.trim();
  const canAdd = !!name && !protectedKeys.includes(name) && !Object.hasOwn(values, name);
  return (
    <div className="grid gap-2">
      {entries.map(([entryName, value]) => (
        <div className={cn("grid items-center gap-2", readOnly ? "grid-cols-2" : "grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]")} key={entryName}>
          <code className="truncate rounded-md bg-secondary px-2.5 py-2 text-xs text-foreground" title={entryName}>
            {entryName}
          </code>
          <Input aria-label={entryName} className="font-mono text-xs" value={value} onChange={(e) => onChange({ ...values, [entryName]: e.target.value })} />
          {!readOnly && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={`移除 ${entryName}`}
              onClick={() => {
                const next = { ...values };
                delete next[entryName];
                onChange(next);
              }}
            >
              <TrashIcon className="size-3.5" />
            </Button>
          )}
        </div>
      ))}
      {!readOnly && (
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canAdd) return;
            onChange({ ...values, [name]: "" });
            setKey("");
          }}
        >
          <Input aria-label="新键名" placeholder="键名" className="font-mono text-xs" value={key} onChange={(event) => setKey(event.target.value)} />
          <Button type="submit" variant="outline" size="md" disabled={!canAdd} aria-label="新增">
            <PlusIcon className="size-3.5" />
          </Button>
        </form>
      )}
    </div>
  );
}

function Components({
  draft,
  definition,
  update,
  onResolve,
}: {
  draft: Draft;
  definition: ServerDefinition;
  update: (fn: (next: ServerDefinition) => void) => void;
  onResolve?: (kind: "plugins" | "mods") => void;
}) {
  const kind = definition.core.kind === "fabric" ? "mods" : "plugins";
  const entries = definition[kind] ?? [];
  const manifest = jsonFile<Manifest>(draft.files, `${kind}.json`);
  const label = kind === "mods" ? "模组" : "插件";
  const [pickingLibrary, setPickingLibrary] = useState(false);

  const existingIds = new Set(entries.map((entry) => entry.id));
  const libraryCandidates = useMemo(() => {
    const artifacts = manifest?.artifacts ?? {};
    const grouped = new Map<string, string[]>();
    for (const key of Object.keys(artifacts)) {
      const slash = key.indexOf("/");
      if (slash <= 0) continue;
      const artifactId = key.slice(0, slash);
      const artifactVer = key.slice(slash + 1);
      if (existingIds.has(artifactId)) continue;
      const list = grouped.get(artifactId) ?? [];
      list.push(artifactVer);
      grouped.set(artifactId, list);
    }
    return [...grouped.entries()]
      .map(([artifactId, versions]) => ({
        id: artifactId,
        versions: versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true })),
        exactMatch: versions.includes(definition.core.minecraft_version),
      }))
      .sort((a, b) => Number(b.exactMatch) - Number(a.exactMatch) || a.id.localeCompare(b.id));
  }, [definition.core.minecraft_version, existingIds, manifest]);

  return (
    <Card className="min-w-0">
      <CardHeader
        title={label}
        action={
          onResolve && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => setPickingLibrary(true)}>
                <PackageIcon className="size-3.5" />
                <span>从资源库引入</span>
              </Button>
              <Button variant="solid" size="sm" onClick={() => onResolve(kind)}>
                <PlusIcon className="size-3.5" />
                <span>添加</span>
              </Button>
            </div>
          )
        }
      />
      {entries.length ? (
        <div className="overflow-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/60 text-muted-foreground">
                <th className="px-3.5 py-2.5 font-medium">ID</th>
                <th className="px-3.5 py-2.5 font-medium">版本</th>
                <th className="px-3.5 py-2.5 font-medium">来源</th>
                <th className="px-3.5 py-2.5 font-medium">文件</th>
                {onResolve && <th className="w-px px-3.5 py-2.5" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {entries.map((entry, index) => {
                const key = findArtifactKey(entry.id, entry.version, definition.core.minecraft_version, manifest);
                const files = key ? manifest?.artifacts[key]?.files ?? [] : [];
                return (
                  <tr key={`${entry.id}-${index}`} className="transition-colors hover:bg-accent/40">
                    <td className="px-3.5 py-2.5 font-mono font-medium text-foreground">{entry.id}</td>
                    <td className="px-3.5 py-2.5 font-mono text-muted-foreground">
                      {key ? key.split("/")[1] : <Badge tone="danger">资源库缺失</Badge>}
                    </td>
                    <td className="px-3.5 py-2.5 font-mono text-muted-foreground">{files.map((file) => (file.origin?.type ?? (file.source.type === "file" ? "发布快照" : file.source.type)).replace(/_latest$/, "")).join(" · ") || "—"}</td>
                    <td className="break-all px-3.5 py-2.5 font-mono text-muted-foreground">{files.map((file) => file.target).join(" · ") || "—"}</td>
                    {onResolve && (
                      <td className="px-2 py-1.5 text-right">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`移除 ${entry.id}`}
                          title="移除"
                          onClick={() =>
                            update((next) => {
                              next[kind]?.splice(index, 1);
                            })
                          }
                        >
                          <TrashIcon className="size-3.5" />
                        </Button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState icon={<PackageIcon className="size-5" />} title={`暂无${label}`} />
      )}
      {pickingLibrary && onResolve && (
        <LibraryArtifactPickerDialog
          label={label}
          mcVersion={definition.core.minecraft_version}
          candidates={libraryCandidates}
          onPick={(picked) => {
            update((next) => {
              const target = (next[kind] ??= []);
              for (const item of picked) {
                if (!target.some((e) => e.id === item.id)) {
                  target.push(item.version ? { id: item.id, version: item.version } : { id: item.id });
                }
              }
            });
            setPickingLibrary(false);
          }}
          onClose={() => setPickingLibrary(false)}
        />
      )}
    </Card>
  );
}

function LibraryArtifactPickerDialog({
  label,
  mcVersion,
  candidates,
  onPick,
  onClose,
}: {
  label: string;
  mcVersion: string;
  candidates: { id: string; versions: string[]; exactMatch: boolean }[];
  onPick: (items: { id: string; version?: string }[]) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Record<string, string>>({});
  const filtered = candidates.filter((item) => item.id.toLowerCase().includes(query.trim().toLowerCase()));
  const selectedCount = Object.keys(selected).length;

  return (
    <Dialog title={`从资源库引入${label}`} description={`当前子服版本：${mcVersion}`} size="md" onClose={onClose}>
      <div className="grid gap-4">
        <Input
          aria-label={`搜索资源库${label}`}
          placeholder={`搜索${label}名称…`}
          value={query}
          icon={<SearchIcon className="size-3.5" />}
          onClear={() => setQuery("")}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="max-h-80 divide-y divide-border overflow-auto rounded-lg border border-border">
          {filtered.length > 0 ? (
            filtered.map((item) => {
              const checked = Object.hasOwn(selected, item.id);
              const chosenVersion = selected[item.id] ?? (item.exactMatch ? mcVersion : item.versions[0] ?? "");
              return (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Checkbox
                      aria-label={`选择 ${item.id}`}
                      checked={checked}
                      onCheckedChange={(value) => {
                        setSelected((prev) => {
                          const next = { ...prev };
                          if (value) next[item.id] = chosenVersion;
                          else delete next[item.id];
                          return next;
                        });
                      }}
                    />
                    <div className="min-w-0">
                      <div className="truncate font-mono text-xs font-medium text-foreground">{item.id}</div>
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {item.exactMatch && <Badge tone="positive">匹配 {mcVersion}</Badge>}
                        <span className="font-mono text-[10px] text-muted-foreground">{item.versions.join(" / ")}</span>
                      </div>
                    </div>
                  </div>
                  {checked && item.versions.length > 1 && (
                    <div className="w-28">
                      <Select
                        aria-label={`${item.id} 版本`}
                        className="h-7 font-mono text-xs"
                        value={chosenVersion}
                        options={item.versions.map((v) => ({ value: v, label: v }))}
                        onValueChange={(v) => setSelected((prev) => ({ ...prev, [item.id]: v }))}
                      />
                    </div>
                  )}
                </div>
              );
            })
          ) : (
            <p className="px-4 py-6 text-center text-xs text-muted-foreground">
              {candidates.length === 0 ? `资源库中所有${label}均已引入` : `没有匹配的${label}`}
            </p>
          )}
        </div>
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="solid"
            disabled={selectedCount === 0}
            onClick={() =>
              onPick(
                Object.entries(selected).map(([id, ver]) => ({
                  id,
                  version: ver === mcVersion ? undefined : ver,
                })),
              )
            }
          >
            引入已选（{selectedCount}）
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function World({
  id,
  definition,
  draft,
  save,
  readOnly,
}: {
  id: string;
  definition: ServerDefinition;
  draft: Draft;
  save: (n: ServerDefinition, extra?: Record<string, string | null>) => void;
  readOnly: boolean;
}) {
  const packs: ResourcePacks = jsonFile(draft.files, "resourcepacks.json") ?? { schema_version: 1, packs: {} };
  const worlds: Manifest = jsonFile(draft.files, "worlds.json") ?? { schema_version: 1, artifacts: {} };
  const world = definition.world;
  const worldId = world && world.mode !== "generated" ? world.id : id;
  const defaultPaths = [...new Set([definition.properties?.["level-name"] ?? "world", "world_nether", "world_the_end"])];
  const packReference = readPackReference(definition.properties);
  const packId = packReference && findRegisteredPack(packs.packs, packReference);
  const unregistered = !!packReference && !packId;
  const bound = !!packReference;

  function bind(pack?: ResourcePack, change?: Record<string, string>) {
    const properties = { ...definition.properties };
    if (pack) {
      Object.assign(properties, {
        "resource-pack": pack.url,
        "resource-pack-sha1": pack.sha1,
        "resource-pack-id": pack.uuid,
        "require-resource-pack": definition.properties?.["require-resource-pack"] ?? "true",
      });
    } else {
      for (const key of ["resource-pack", "resource-pack-sha1", "resource-pack-id", "require-resource-pack", "resource-pack-prompt"]) delete properties[key];
    }
    save({ ...definition, properties }, change);
  }
  const setProperty = (key: string, value: string) => {
    const properties = { ...definition.properties };
    if (value === "") delete properties[key];
    else properties[key] = value;
    save({ ...definition, properties });
  };

  const worldTemplateOptions = useMemo(() => {
    const keys = Object.keys(worlds.artifacts).sort();
    const list = world?.mode === "template" && !worlds.artifacts[world.id] ? [world.id, ...keys] : keys;
    return list.map((key) => ({ value: key, label: key }));
  }, [worlds.artifacts, world]);

  const packOptions = useMemo(() => {
    return [
      ...(unregistered ? [{ value: "__existing", label: "外部链接（未登记）" }] : []),
      { value: "", label: "无" },
      ...Object.keys(packs.packs).sort().map((key) => ({ value: key, label: key })),
    ];
  }, [packs.packs, unregistered]);

  const template = world?.mode === "template" ? worlds.artifacts[world.id] : undefined;
  const pack = packId ? packs.packs[packId] : undefined;

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Card className="grid content-start gap-4">
        <CardHeader title="世界" className="mb-0" />
        <Field label="模式">
          <Select
            value={world?.mode ?? "generated"}
            options={worldModeOptions}
            onValueChange={(mode) => {
              save({
                ...definition,
                world:
                  mode === "template"
                    ? { mode, id: worlds.artifacts[worldId] ? worldId : Object.keys(worlds.artifacts)[0] ?? id }
                    : mode === "persistent"
                      ? { mode, id: worldId, paths: defaultPaths }
                      : { mode: "generated" },
              });
            }}
          />
        </Field>
        {world?.mode === "template" && (
          <>
            <Field label="模板">
              <Select
                className="font-mono"
                value={world.id}
                options={worldTemplateOptions}
                onValueChange={(nextId) => save({ ...definition, world: { mode: "template", id: nextId } })}
              />
            </Field>
            {template ? (
              template.files.map((file) => (
                <p className="font-mono text-xs break-all text-muted-foreground" key={file.target}>
                  {file.target} · {formatBytes(file.size)}
                </p>
              ))
            ) : (
              <Alert tone="danger">资源库中没有模板 {world.id}，请上传</Alert>
            )}
          </>
        )}
        {world?.mode === "persistent" && (
          <>
            <Field label="存档 ID">
              <Input
                className="font-mono"
                value={world.id}
                onChange={(event) => save({ ...definition, world: { ...world, id: event.target.value } })}
              />
            </Field>
            <Field label="维度目录" hint="每行一个">
              <Textarea
                className="font-mono text-xs"
                rows={4}
                value={lines(world.paths ?? defaultPaths)}
                onChange={(event) => save({ ...definition, world: { ...world, paths: fromLines(event.target.value) } })}
              />
            </Field>
          </>
        )}
        {!readOnly && world?.mode !== "persistent" && (
          <WorldDropzone
            onUpload={(file: ResourceFile) => {
              worlds.artifacts[worldId] = { files: [file], archive: file.target };
              save({ ...definition, world: { mode: "template", id: worldId } }, { "worlds.json": jsonText(worlds) });
            }}
          />
        )}
      </Card>

      <Card className="grid content-start gap-4">
        <CardHeader title="材质包" className="mb-0" />
        <Field label="材质包">
          <Select
            className="font-mono"
            value={unregistered ? "__existing" : packId ?? ""}
            options={packOptions}
            onValueChange={(nextKey) => {
              if (nextKey !== "__existing") bind(nextKey ? packs.packs[nextKey] : undefined);
            }}
          />
        </Field>
        {pack && (
          <p className="font-mono text-xs break-all text-muted-foreground">
            <span title={pack.sha1}>SHA-1 {pack.sha1.slice(0, 12)}</span> · {formatBytes(pack.size)}
          </p>
        )}
        {bound && (
          <>
            <SwitchRow
              label="强制使用"
              description="拒绝下载的玩家无法进入"
              checked={definition.properties?.["require-resource-pack"] === "true"}
              onCheckedChange={(checked) => setProperty("require-resource-pack", String(checked))}
            />
            <Field label="提示文本">
              <Input
                placeholder="可选"
                value={definition.properties?.["resource-pack-prompt"] ?? ""}
                onChange={(event) => setProperty("resource-pack-prompt", event.target.value)}
              />
            </Field>
          </>
        )}
        {!readOnly && (
          <PackDropzone
            packId={id}
            previous={packs.packs[id]}
            onUpload={(next) => {
              packs.packs[id] = next;
              bind(next, { "resourcepacks.json": jsonText(packs) });
            }}
          />
        )}
      </Card>
    </div>
  );
}

function Lobby({
  id,
  game,
  update,
}: {
  id: string;
  game?: GameVoting | null;
  update: (fn: (next: ServerDefinition) => void) => void;
}) {
  const enabledSwitch = (
    <SwitchRow
      label="在大厅菜单中显示"
      checked={!!game}
      onCheckedChange={(checked) =>
        update((next) => {
          next.gamevoting = checked ? { id: id.toLowerCase(), name: id, material: "PAPER" } : null;
        })
      }
    />
  );

  if (!game) return <Card>{enabledSwitch}</Card>;

  const set = <K extends keyof GameVoting>(key: K, value: GameVoting[K]) =>
    update((next) => {
      if (next.gamevoting) next.gamevoting[key] = value;
    });

  const numbers = [
    ["order", "排序", 0],
    ["custom_model_data", "CustomModelData", 0],
    ["min_players", "最少人数", 1],
    ["max_players", "最多人数", 50],
  ] as const;
  const playerWorld = game.solo_mode === "player_world";
  const permanentRetention = game.solo_retention_days === 0;

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_340px]">
      <Card className="grid gap-4">
        {enabledSwitch}
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="游戏 ID">
            <Input className="font-mono" value={game.id} onChange={(event) => set("id", event.target.value)} />
          </Field>
          <Field label="名称">
            <Input value={game.name} onChange={(event) => set("name", event.target.value)} />
          </Field>
          <Field label="图标物品">
            <Input className="font-mono" value={game.material} onChange={(event) => set("material", event.target.value.toUpperCase())} />
          </Field>
          {numbers.slice(0, 2).map(([key, label, initial]) => (
            <Field key={key} label={label}>
              <NumberInput min={0} value={game[key] ?? initial} onChange={(value) => set(key, Number(value || initial))} />
            </Field>
          ))}
          {(["min_version", "max_version"] as const).map((key) => (
            <Field key={key} label={key === "min_version" ? "最低客户端版本" : "最高客户端版本"}>
              <Input className="font-mono" placeholder="不限" value={game[key] ?? ""} onChange={(event) => set(key, event.target.value || null)} />
            </Field>
          ))}
          {numbers.slice(2).map(([key, label, initial]) => (
            <Field key={key} label={label}>
              <NumberInput min={1} value={game[key] ?? initial} onChange={(value) => set(key, Number(value || initial))} />
            </Field>
          ))}
          <Field label="进入权限（LuckPerms）" hint="可选，留空不限制" className="sm:col-span-2">
            <Input
              className="font-mono"
              placeholder="例如 shtechcraft.game.bingo"
              value={game.permission ?? ""}
              onChange={(event) => {
                const trimmed = event.target.value.trim();
                update((next) => {
                  const target = next.gamevoting;
                  if (!target) return;
                  if (trimmed) target.permission = trimmed;
                  else delete target.permission;
                });
              }}
            />
          </Field>
          <SwitchRow
            label="参与投票"
            checked={game.voting ?? !game.solo}
            disabled={playerWorld}
            onCheckedChange={(checked) => set("voting", checked)}
          />
          <SwitchRow
            label="单人模式"
            checked={game.solo ?? false}
            onCheckedChange={(checked) =>
              update((next) => {
                const target = next.gamevoting;
                if (!target) return;
                target.solo = checked;
                if (!checked) {
                  delete target.solo_mode;
                  delete target.solo_startup;
                  delete target.solo_max_players;
                  delete target.solo_retention_days;
                }
              })
            }
          />
          {game.solo && (
            <>
              <Field label="存档">
                <Select
                  value={game.solo_mode ?? "shared"}
                  options={soloModeOptions}
                  onValueChange={(value) =>
                    update((next) => {
                      const target = next.gamevoting;
                      if (!target) return;
                      target.solo_mode = value as GameVoting["solo_mode"];
                      if (value === "player_world") {
                        target.voting = false;
                        target.solo_startup = "on_demand";
                      }
                    })
                  }
                />
              </Field>
              <Field label="启动">
                <Select
                  value={game.solo_startup ?? "on_demand"}
                  options={playerWorld ? soloStartupOptions.filter((item) => item.value === "on_demand") : soloStartupOptions}
                  onValueChange={(value) => set("solo_startup", value as GameVoting["solo_startup"])}
                />
              </Field>
              <Field label="单局人数上限">
                <NumberInput
                  min={1}
                  value={game.solo_max_players ?? 1}
                  onChange={(value) => set("solo_max_players", Number(value || 1))}
                />
              </Field>
              <Field label="存档保留时长">
                <div className="flex items-center gap-2">
                  <Select
                    value={permanentRetention ? "permanent" : "days"}
                    options={[
                      { value: "days", label: "按天保留" },
                      { value: "permanent", label: "永久保留" },
                    ]}
                    onValueChange={(value) =>
                      set("solo_retention_days", value === "permanent" ? 0 : (game.solo_retention_days && game.solo_retention_days > 0 ? game.solo_retention_days : 10))
                    }
                  />
                  {!permanentRetention && (
                    <NumberInput
                      min={1}
                      className="w-24 shrink-0"
                      aria-label="存档保留天数"
                      value={game.solo_retention_days ?? 10}
                      onChange={(value) => set("solo_retention_days", Math.max(1, Number(value || 10)))}
                    />
                  )}
                </div>
              </Field>
            </>
          )}
        </div>
        <Field label="命令别名" hint="每行一个">
          <Textarea className="font-mono text-xs" rows={2} value={lines(game.aliases)} onChange={(event) => set("aliases", fromLines(event.target.value))} />
        </Field>
        <Field label="介绍" hint="支持 &amp; 颜色代码">
          <Textarea rows={3} value={lines(game.description)} onChange={(event) => set("description", fromLines(event.target.value))} />
        </Field>
        <Field label="规则" hint="每行一条">
          <Textarea rows={3} value={lines(game.rules)} onChange={(event) => set("rules", fromLines(event.target.value))} />
        </Field>
      </Card>

      <div className="xl:sticky xl:top-20">
        <GameVotingPreview game={game} />
      </div>
    </div>
  );
}

function Files({
  id,
  definition,
  draft,
  save,
  canEdit,
}: {
  id: string;
  definition: ServerDefinition;
  draft: Draft;
  save: (n: ServerDefinition, extra?: Record<string, string | null>) => void;
  canEdit: boolean;
}) {
  const paths = useMemo(() => {
    const all = [...new Set([...Object.keys(draft.snapshot.attachments), ...Object.keys(draft.files)])].filter(
      (path) => draft.changes[path] !== null,
    );
    return (definition.files ?? []).map((layer) => {
      const prefix = `files/${layer.source}`;
      const target = layer.target && layer.target !== "." ? layer.target + "/" : "";
      return {
        layer,
        entries: all
          .filter((path) => path === prefix || path.startsWith(prefix + "/"))
          .sort()
          .map((path) => {
            const relative = path === prefix ? path.split("/").at(-1)! : path.slice(prefix.length + 1);
            return { path, relative, target: target + relative };
          }),
      };
    });
  }, [draft.changes, draft.files, draft.snapshot.attachments, definition.files]);

  const [selected, setSelected] = useState("");
  const [layer, setLayer] = useState(definition.files?.[0]?.source ?? id);
  const [name, setName] = useState("");
  const [search, setSearch] = useState("");
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameTarget, setRenameTarget] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState("");

  const allEntries = useMemo(() => paths.flatMap((group) => group.entries.map((e) => ({ ...e, layerSource: group.layer.source, layerTarget: group.layer.target }))), [paths]);
  const entry = allEntries.find((file) => file.path === selected);
  const included = !!entry && (definition.render_files ?? []).includes(entry.target);
  const textFile = !!entry && (draft.snapshot.attachments[entry.path]?.editable ?? Object.hasOwn(draft.files, entry.path));
  const newPath = `files/${layer}/${name.trim().replace(/^\/+/, "")}`;
  const duplicate = Object.hasOwn(draft.files, newPath) || (!!draft.snapshot.attachments[newPath] && draft.changes[newPath] !== null);
  const canAdd = canEdit && !!name.trim() && editablePath(newPath) && !duplicate;

  const layerOptions = paths.length ? paths.map(({ layer: item }) => ({ value: item.source, label: item.source })) : [{ value: id, label: id }];

  function addFile() {
    if (!canAdd) return;
    const files = definition.files ?? [];
    if (files.length) draft.patch({ [newPath]: "" });
    else save({ ...definition, files: [{ source: layer, target: "." }] }, { [newPath]: "" });
    setSelected(newPath);
    setName("");
  }

  async function commitRename() {
    if (!entry || !textFile || renameBusy) return;
    const cleaned = renameTarget.trim().replace(/^\/+/, "");
    const nextPath = `files/${entry.layerSource}/${cleaned}`;
    if (!cleaned || !editablePath(nextPath)) {
      setRenameError("路径格式不合法或不可编辑");
      return;
    }
    if (nextPath === entry.path) {
      setRenaming(false);
      return;
    }
    const exists = Object.hasOwn(draft.files, nextPath) || (!!draft.snapshot.attachments[nextPath] && draft.changes[nextPath] !== null);
    if (exists) {
      setRenameError("目标路径已存在同名文件");
      return;
    }
    setRenameBusy(true);
    setRenameError("");
    try {
      const content = Object.hasOwn(draft.files, entry.path)
        ? draft.files[entry.path]
        : (await draft.baseText(entry.path)) ?? "";
      const prefix = entry.layerTarget && entry.layerTarget !== "." ? `${entry.layerTarget}/` : "";
      const nextTarget = prefix + cleaned;
      const nextRenderFiles = (definition.render_files ?? []).map((item) => (item === entry.target ? nextTarget : item));
      save({ ...definition, render_files: nextRenderFiles }, { [nextPath]: content, [entry.path]: null });
      setSelected(nextPath);
      setRenaming(false);
    } catch (cause) {
      setRenameError(cause instanceof Error ? cause.message : "重命名失败");
    } finally {
      setRenameBusy(false);
    }
  }

  const needle = search.trim().toLowerCase();

  type TreeNode = {
    name: string;
    fullDir: string;
    dirs: Map<string, TreeNode>;
    files: { path: string; relative: string; target: string; fileName: string }[];
  };

  function buildTree(layerSource: string, entries: { path: string; relative: string; target: string }[]): TreeNode {
    const root: TreeNode = { name: `${layerSource}/`, fullDir: `root:${layerSource}`, dirs: new Map(), files: [] };
    for (const file of entries) {
      if (needle && !file.relative.toLowerCase().includes(needle) && !file.target.toLowerCase().includes(needle)) continue;
      const parts = file.relative.split("/");
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const segment = parts[i]!;
        const key = `${node.fullDir}/${segment}`;
        let child = node.dirs.get(segment);
        if (!child) {
          child = { name: segment, fullDir: key, dirs: new Map(), files: [] };
          node.dirs.set(segment, child);
        }
        node = child;
      }
      node.files.push({ ...file, fileName: parts[parts.length - 1] ?? file.relative });
    }
    return root;
  }

  function renderTreeNode(node: TreeNode, depth: number): ReactNode {
    const isExpanded = needle ? true : (expandedDirs[node.fullDir] ?? depth < 2);
    const subDirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    const subFiles = [...node.files].sort((a, b) => a.fileName.localeCompare(b.fileName));
    if (subDirs.length === 0 && subFiles.length === 0 && depth > 0) return null;

    return (
      <div key={node.fullDir} className="space-y-0.5">
        <button
          type="button"
          onClick={() => setExpandedDirs((prev) => ({ ...prev, [node.fullDir]: !isExpanded }))}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
          className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left font-mono text-xs text-foreground/85 transition-colors hover:bg-accent"
        >
          <ChevronRightIcon className={cn("size-3 shrink-0 text-muted-foreground transition-transform", isExpanded && "rotate-90")} />
          {isExpanded ? <FolderOpenIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate font-medium">{node.name}</span>
        </button>
        {isExpanded && (
          <div className="space-y-0.5">
            {subDirs.map((child) => renderTreeNode(child, depth + 1))}
            {subFiles.map((file) => {
              const active = file.path === selected;
              const changed = Object.hasOwn(draft.changes, file.path);
              return (
                <button
                  type="button"
                  key={file.path}
                  aria-current={active ? "true" : undefined}
                  title={file.target}
                  style={{ paddingLeft: `${(depth + 1) * 12 + 10}px` }}
                  onClick={() => {
                    setSelected(file.path);
                    setConfirm(false);
                    setRenaming(false);
                    setRenameError("");
                  }}
                  className={cn(
                    "flex w-full items-center gap-1.5 rounded-md border py-1.5 pr-2 text-left font-mono text-xs transition-colors",
                    active
                      ? "border-selected-border bg-selected font-medium text-selected-foreground"
                      : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <FileCodeIcon className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{file.fileName}</span>
                  {changed && <span className="shrink-0 text-[10px]">●</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-5 xl:grid-cols-[320px_minmax(0,1fr)]">
      <Card className="flex min-w-0 flex-col gap-3 p-3">
        <Input
          aria-label="搜索文件"
          placeholder="搜索路径或文件名…"
          value={search}
          icon={<SearchIcon className="size-3.5" />}
          onClear={() => setSearch("")}
          onChange={(event) => setSearch(event.target.value)}
          className="h-8 text-xs"
        />

        <div className="max-h-[28rem] space-y-1 overflow-auto">
          {paths.length > 0 ? (
            paths.map(({ layer: group, entries }, index) => {
              const tree = buildTree(group.source, entries);
              return <div key={`${group.source}-${index}`}>{renderTreeNode(tree, 0)}</div>;
            })
          ) : (
            <p className="px-2 py-3 text-xs text-muted-foreground">无文件</p>
          )}
        </div>

        {canEdit && (
          <form
            className="grid gap-2 border-t border-border pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              addFile();
            }}
          >
            {layerOptions.length > 1 && (
              <Select aria-label="配置层" className="font-mono text-xs" value={layer} options={layerOptions} onValueChange={setLayer} />
            )}
            <div className="flex gap-2">
              <Input
                aria-label="新文件路径"
                className="font-mono text-xs"
                placeholder={`${layerOptions.length > 1 ? "" : layer + "/"}plugins/config.yml`}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <Button type="submit" variant="outline" size="md" disabled={!canAdd} aria-label="新增文件" title={duplicate ? "文件已存在" : "新增文件"}>
                <PlusIcon className="size-3.5" />
              </Button>
            </div>
          </form>
        )}
      </Card>

      <Card className="min-w-0">
        {entry ? (
          <>
            <header className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
              {renaming ? (
                <form
                  className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void commitRename();
                  }}
                >
                  <Input
                    autoFocus
                    aria-label="新路径"
                    className="h-8 min-w-48 flex-1 font-mono text-xs"
                    value={renameTarget}
                    onChange={(event) => setRenameTarget(event.target.value)}
                    disabled={renameBusy}
                  />
                  <Button type="submit" size="xs" variant="solid" disabled={renameBusy}>
                    {renameBusy ? "保存中…" : "确认修改"}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={renameBusy}
                    onClick={() => {
                      setRenaming(false);
                      setRenameError("");
                    }}
                  >
                    取消
                  </Button>
                </form>
              ) : (
                <code className="min-w-0 break-all text-xs font-medium text-foreground">{entry.target}</code>
              )}

              {canEdit && textFile && !renaming && (
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground"
                    title="开启后，服务器启动时会自动替换该文件中的 ${变量} 占位符（如数据库连接信息、密钥等）"
                  >
                    <Switch
                      checked={included}
                      onCheckedChange={(checked) => {
                        const list = definition.render_files ?? [];
                        save({
                          ...definition,
                          render_files: checked ? [...list, entry.target] : list.filter((item) => item !== entry.target),
                        });
                      }}
                    />
                    <span>变量渲染</span>
                  </label>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="修改路径或文件名"
                    title="修改路径或文件名"
                    onClick={() => {
                      setRenameTarget(entry.relative);
                      setRenameError("");
                      setRenaming(true);
                      setConfirm(false);
                    }}
                  >
                    <PencilIcon className="size-3.5" />
                  </Button>
                  {confirm ? (
                    <>
                      <Button variant="ghost" size="xs" onClick={() => setConfirm(false)}>
                        取消
                      </Button>
                      <Button
                        variant="destructive"
                        size="xs"
                        onClick={() => {
                          save(
                            { ...definition, render_files: definition.render_files?.filter((item) => item !== entry.target) },
                            { [entry.path]: null },
                          );
                          setSelected("");
                          setConfirm(false);
                        }}
                      >
                        确认删除
                      </Button>
                    </>
                  ) : (
                    <Button variant="ghost" size="icon" aria-label="删除文件" title="删除文件" onClick={() => setConfirm(true)}>
                      <TrashIcon className="size-3.5" />
                    </Button>
                  )}
                </div>
              )}
            </header>
            {renameError && <Alert tone="danger" className="mb-3">{renameError}</Alert>}
            {textFile ? (
              <SelectedFile key={entry.path} draft={draft} path={entry.path} rendered={included} canEdit={canEdit} />
            ) : (
              <Alert tone="neutral">二进制或过大的文件无法在线查看</Alert>
            )}
          </>
        ) : (
          <EmptyState icon={<FileCodeIcon className="size-5" />} title="选择一个文件" />
        )}
      </Card>
    </div>
  );
}

function SelectedFile({ draft, path, rendered, canEdit }: { draft: Draft; path: string; rendered: boolean; canEdit: boolean }) {
  const changed = draft.changes[path];
  const immediate = typeof changed === "string" ? changed : draft.snapshot.files[path];
  const [text, setText] = useState<string | undefined>(immediate);
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    // 已有草稿内容时也预取基准，用于判断改动是否已还原。
    if (!draft.snapshot.attachments[path] && immediate !== undefined) return;
    const controller = new AbortController();
    setError("");
    void draft
      .baseText(path, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted && immediate === undefined) setText(value);
      })
      .catch((cause) => {
        if (!controller.signal.aborted && immediate === undefined) setError(cause instanceof Error ? cause.message : "请求失败");
      });
    return () => controller.abort();
    // 仅在切换文件或重试时重新加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, generation]);

  if (text === undefined) {
    return error ? (
      <div className="grid justify-items-start gap-2">
        <Alert tone="danger">{error}</Alert>
        <Button variant="outline" size="sm" onClick={() => setGeneration((value) => value + 1)}>
          重试
        </Button>
      </div>
    ) : (
      <div role="status" className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
        <LoaderIcon className="size-3.5" />
      </div>
    );
  }
  return (
    <CodeEditor
      path={path}
      text={text}
      rendered={rendered}
      readOnly={!canEdit}
      onChange={(value) => {
        setText(value);
        draft.patch({ [path]: value });
      }}
    />
  );
}

function CodeEditor({
  text,
  rendered,
  path,
  onChange,
  readOnly = false,
}: {
  text: string;
  rendered: boolean;
  path: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
}) {
  const preview = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const warnings = rendered ? unknownPlaceholders(text) : [];
  const rows = text.split("\n");
  const flagged = new Set(warnings.map((warning) => warning.line));

  return (
    <>
      <div className="flex h-[26rem] min-w-0 overflow-hidden rounded-lg border border-border bg-surface font-mono text-xs leading-[22px]">
        <div
          ref={gutter}
          aria-hidden="true"
          className="w-11 shrink-0 overflow-hidden border-r border-border bg-muted/40 px-2 py-2.5 text-right text-[11px] leading-[22px] tabular-nums text-muted-foreground select-none"
        >
          {rows.map((_, index) => (
            <div className={flagged.has(index + 1) ? "font-bold text-foreground underline" : undefined} key={index}>
              {index + 1}
            </div>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <pre ref={preview} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden p-2.5 whitespace-pre">
            {rows.map((line, index) => (
              <span className="block min-h-[22px]" key={index}>
                {line
                  .split(/(#[^\n]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\$\{[^}]+\}|\b(?:true|false|null)\b|\b\d+(?:\.\d+)?\b)/g)
                  .map((token, position) => {
                    const style = token.startsWith("#")
                      ? "italic text-muted-foreground/75"
                      : token.startsWith("${")
                        ? "rounded-xs bg-foreground/10 font-semibold text-foreground"
                        : token.startsWith('"') || token.startsWith("'")
                          ? "text-foreground/80"
                          : /^(true|false|null)$/.test(token)
                            ? "font-semibold text-foreground"
                            : /^\d/.test(token)
                              ? "font-medium text-foreground"
                              : undefined;
                    return (
                      <span className={style} key={position}>
                        {token}
                      </span>
                    );
                  })}
              </span>
            ))}
          </pre>
          <textarea
            aria-label={path}
            className="absolute inset-0 h-full w-full resize-none overflow-auto bg-transparent p-2.5 text-transparent caret-foreground focus:outline-none"
            spellCheck={false}
            wrap="off"
            value={text}
            readOnly={readOnly}
            onScroll={(event) => {
              const { scrollTop, scrollLeft } = event.currentTarget;
              if (preview.current) {
                preview.current.scrollTop = scrollTop;
                preview.current.scrollLeft = scrollLeft;
              }
              if (gutter.current) gutter.current.scrollTop = scrollTop;
            }}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
      </div>
      {warnings.length > 0 && (
        <div className="mt-3 grid gap-2">
          {warnings.map((warning, index) => (
            <Alert tone="danger" key={index}>
              第 <code>{warning.line}</code> 行：未知模板变量 <code>{warning.name}</code>
            </Alert>
          ))}
        </div>
      )}
    </>
  );
}
