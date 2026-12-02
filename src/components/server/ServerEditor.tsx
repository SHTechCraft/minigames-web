import { useEffect, useMemo, useRef, useState } from "react";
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
  Collapsible,
  EmptyState,
  Field,
  Input,
  NumberInput,
  Select,
  Switch,
  SwitchRow,
  Tabs,
  Textarea,
  cn,
} from "../ui/index.tsx";
import { FileCodeIcon, FolderIcon, PackageIcon, PlusIcon, TrashIcon } from "../ui/icons.tsx";
import PackDropzone from "../PackDropzone.tsx";
import ResourceResolverDialog from "../ResourceResolverDialog.tsx";
import WorldDropzone from "../WorldDropzone.tsx";
import GameVotingPreview from "./GameVotingPreview.tsx";

type Props = { id: string; definition: ServerDefinition; draft: Draft; actions: ReactNode; readOnly?: boolean };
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

export default function ServerEditor({ id, definition, draft, actions, readOnly = false }: Props) {
  const [tab, setTab] = useState<Tab>(readOnly ? "files" : "runtime");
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

  const addResolved = (kind: "plugins" | "mods", items: { id: string; resource: ResourceFile }[]) => {
    const path = `${kind}.json`;
    const manifest: Manifest = jsonFile<Manifest>(draft.files, path) ?? { schema_version: 1, artifacts: {} };
    const next = copy(definition);
    for (const item of items) {
      const version = definition.core.minecraft_version;
      manifest.artifacts[`${item.id}/${version}`] = { files: [item.resource] };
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
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-mono text-xl font-semibold tracking-tight">{id}</h2>
          <Badge tone="neutral" className="font-mono">
            {definition.core.kind} · {definition.core.minecraft_version}
          </Badge>
          <Badge tone="neutral" className="font-mono">
            Java {definition.core.java}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </header>

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        options={readOnly ? [{ value: "files", label: "配置文件" }] : [
          { value: "runtime", label: "运行参数" },
          { value: "components", label: componentKind === "mods" ? "模组" : "插件", count: componentCount },
          { value: "world", label: "世界与材质包" },
          ...(id === "Proxy" || id === "Lobby" ? [] : [{ value: "lobby", label: "大厅菜单" } as const]),
          { value: "files", label: "配置文件" },
        ]}
      />

      {!readOnly && tab === "runtime" && <Runtime definition={definition} update={update} switchCore={switchCore} />}
      {!readOnly && tab === "components" && <Components draft={draft} definition={definition} onResolve={setResolver} update={update} />}
      {!readOnly && tab === "world" && <World id={id} definition={definition} draft={draft} save={save} />}
      {!readOnly && tab === "lobby" && <Lobby id={id} game={definition.gamevoting} update={update} />}
      {tab === "files" && <Files id={id} definition={definition} draft={draft} save={save} canEdit={!readOnly} />}
      {resolver && (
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
        <CardHeader title="核心与内存" description="服务端发行版、Java 运行时与堆内存分配" />
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="核心类型">
            <Select
              className="font-mono"
              value={definition.core.kind}
              options={coreKindOptions}
              onValueChange={(value) => switchCore(value as "paper" | "fabric" | "velocity", definition.core.minecraft_version)}
            />
          </Field>
          <Field label="Minecraft 版本">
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
          <Field label="Java 运行时">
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
        <CardHeader title="生命周期" description="调度器启停策略、超时阈值与每日重启计划" />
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
          <Field label="空服自动关闭" hint="秒 · 留空禁用">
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
          <Field label="每日重启（时）" hint="0–23 · 留空关闭">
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
              <Field label="每日重启（分）" hint="0–59">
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
              <Field label="空服宽限" hint="秒">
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
          <CardHeader title="游戏参数" description="高频 server.properties 配置项" />
          <div className="grid gap-3.5 sm:grid-cols-2">
            {highFrequency.map((key) => (
              <Field key={key} label={<code className="text-[11px]">{key}</code>}>
                <Input
                  className="font-mono"
                  value={definition.properties?.[key] ?? ""}
                  onChange={(event) =>
                    update((next) => {
                      (next.properties ??= {})[key] = event.target.value;
                    })
                  }
                />
              </Field>
            ))}
          </div>
          <div className="mt-4 border-t border-border pt-3">
            <Collapsible title="其他 properties" meta={`${Object.keys(editableProperties).length} 项`}>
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
        <CardHeader title="环境与 JVM" description="环境变量、JVM 启动标志与服务端附加参数" />
        <div className="grid gap-4">
          <div className="space-y-2">
            <span className="text-xs font-medium text-foreground/90">环境变量</span>
            <KeyValues
              values={definition.environment ?? {}}
              onChange={(values) =>
                update((next) => {
                  next.environment = values;
                })
              }
            />
          </div>
          <Field label="JVM 参数" hint="每行一项">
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
          <Field label="服务端参数" hint="每行一项">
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
  const [key, setKey] = useState("");
  const entries = Object.entries(values);
  return (
    <div className="grid gap-2">
      {entries.map(([name, value]) => (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-2" key={name}>
          <code className="truncate rounded-md bg-secondary px-2.5 py-2 text-xs text-foreground" title={name}>
            {name}
          </code>
          <Input aria-label={name} className="font-mono text-xs" value={value} onChange={(e) => onChange({ ...values, [name]: e.target.value })} />
          <Button
            variant="ghost"
            size="icon"
            aria-label={`移除 ${name}`}
            onClick={() => {
              const next = { ...values };
              delete next[name];
              onChange(next);
            }}
          >
            <TrashIcon className="size-3.5" />
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <Input aria-label="新键" placeholder="新增键名…" className="font-mono text-xs" value={key} onChange={(event) => setKey(event.target.value)} />
        <Button
          variant="outline"
          size="md"
          disabled={!key.trim() || protectedKeys.includes(key.trim()) || Object.hasOwn(values, key.trim())}
          onClick={() => {
            onChange({ ...values, [key.trim()]: "" });
            setKey("");
          }}
        >
          <PlusIcon className="size-3.5" />
          <span>新增</span>
        </Button>
      </div>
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
  onResolve: (kind: "plugins" | "mods") => void;
}) {
  const kind = definition.core.kind === "fabric" ? "mods" : "plugins";
  const entries = definition[kind] ?? [];
  const manifest = jsonFile<Manifest>(draft.files, `${kind}.json`);
  const label = kind === "mods" ? "模组" : "插件";

  return (
    <Card className="min-w-0">
      <CardHeader
        title={label}
        description={`当前共配置 ${entries.length} 个${label}，解析版本匹配 Minecraft ${definition.core.minecraft_version}`}
        action={
          <Button variant="solid" size="sm" onClick={() => onResolve(kind)}>
            <PlusIcon className="size-3.5" />
            <span>添加组件</span>
          </Button>
        }
      />
      {entries.length ? (
        <div className="overflow-auto rounded-lg border border-border">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/60 text-muted-foreground">
                <th className="px-3.5 py-2.5 font-medium">ID</th>
                <th className="px-3.5 py-2.5 font-medium">兼容版本</th>
                <th className="px-3.5 py-2.5 font-medium">来源</th>
                <th className="px-3.5 py-2.5 font-medium">目标文件</th>
                <th className="px-3.5 py-2.5 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {entries.map((entry, index) => {
                const key = findArtifactKey(entry.id, entry.version, definition.core.minecraft_version, manifest);
                const files = key ? manifest?.artifacts[key]?.files ?? [] : [];
                return (
                  <tr key={`${entry.id}-${index}`} className="transition-colors hover:bg-accent/40">
                    <td className="px-3.5 py-2.5 font-mono font-medium text-foreground">{entry.id}</td>
                    <td className="px-3.5 py-2.5 font-mono text-muted-foreground">{key?.split("/")[1] ?? "—"}</td>
                    <td className="px-3.5 py-2.5 font-mono text-muted-foreground">{files.map((file) => file.source.type).join(" · ") || "—"}</td>
                    <td className="break-all px-3.5 py-2.5 font-mono text-muted-foreground">{files.map((file) => file.target).join(" · ") || "—"}</td>
                    <td className="px-3.5 py-2.5 text-right">
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          update((next) => {
                            next[kind]?.splice(index, 1);
                          })
                        }
                      >
                        移除
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          icon={<PackageIcon className="size-5" />}
          title={`暂无${label}`}
          description={`点击右上角“添加组件”从 Modrinth / Hangar / CurseForge 解析或上传私有 JAR。`}
        />
      )}
    </Card>
  );
}

function World({
  id,
  definition,
  draft,
  save,
}: {
  id: string;
  definition: ServerDefinition;
  draft: Draft;
  save: (n: ServerDefinition, extra?: Record<string, string | null>) => void;
}) {
  const packs: ResourcePacks = jsonFile(draft.files, "resourcepacks.json") ?? { schema_version: 1, packs: {} };
  const worlds: Manifest = jsonFile(draft.files, "worlds.json") ?? { schema_version: 1, artifacts: {} };
  const world = definition.world;
  const worldId = world && world.mode !== "generated" ? world.id : id;
  const defaultPaths = [...new Set([definition.properties?.["level-name"] ?? "world", "world_nether", "world_the_end"])];
  const packReference = readPackReference(definition.properties);
  const packId = packReference && findRegisteredPack(packs.packs, packReference);
  const unregistered = !!packReference && !packId;

  function bind(pack?: ResourcePack, change?: Record<string, string>) {
    save(
      {
        ...definition,
        properties: {
          ...definition.properties,
          "resource-pack": pack?.url ?? "",
          "resource-pack-sha1": pack?.sha1 ?? "",
          "resource-pack-id": pack?.uuid ?? "",
          "require-resource-pack": pack ? definition.properties?.["require-resource-pack"] ?? "true" : "false",
          "resource-pack-prompt": pack ? definition.properties?.["resource-pack-prompt"] ?? "" : "",
        },
      },
      change,
    );
  }
  const properties = (key: string, value: string) => save({ ...definition, properties: { ...definition.properties, [key]: value } });

  const worldTemplateOptions = useMemo(() => {
    const keys = Object.keys(worlds.artifacts).sort();
    const list = world?.mode === "template" && !worlds.artifacts[world.id] ? [world.id, ...keys] : keys;
    return list.map((key) => ({ value: key, label: key }));
  }, [worlds.artifacts, world]);

  const packOptions = useMemo(() => {
    return [
      ...(unregistered ? [{ value: "__existing", label: "现有外部链接" }] : []),
      { value: "", label: "未绑定" },
      ...Object.keys(packs.packs).sort().map((key) => ({ value: key, label: key })),
    ];
  }, [packs.packs, unregistered]);

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Card className="grid content-start gap-4">
        <CardHeader title="世界配置" description="选择自动生成、模板回滚或持久化存档模式" className="mb-0" />
        <Field label="世界模式">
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
            <Field label="地图模板">
              <Select
                className="font-mono"
                value={world.id}
                options={worldTemplateOptions}
                onValueChange={(nextId) => save({ ...definition, world: { mode: "template", id: nextId } })}
              />
            </Field>
            {worlds.artifacts[world.id]?.files.map((file) => (
              <div className="rounded-lg border border-border bg-surface px-3 py-2 font-mono text-xs text-muted-foreground break-all" key={file.target}>
                {file.target} · {file.size ?? "—"} B · {file.sha256?.slice(0, 12) ?? "—"}
              </div>
            ))}
          </>
        )}
        {world?.mode === "persistent" ? (
          <>
            <Field label="存档 ID">
              <Input
                className="font-mono"
                value={world.id}
                onChange={(event) => save({ ...definition, world: { ...world, id: event.target.value } })}
              />
            </Field>
            <Field label="维度路径" hint="每行一个目录">
              <Textarea
                className="font-mono text-xs"
                rows={4}
                value={lines(world.paths ?? defaultPaths)}
                onChange={(event) => save({ ...definition, world: { ...world, paths: fromLines(event.target.value) } })}
              />
            </Field>
          </>
        ) : (
          <WorldDropzone
            onUpload={(file: ResourceFile) => {
              worlds.artifacts[worldId] = { files: [file], archive: file.target };
              save({ ...definition, world: { mode: "template", id: worldId } }, { "worlds.json": jsonText(worlds) });
            }}
          />
        )}
      </Card>

      <Card className="grid content-start gap-4">
        <CardHeader title="材质包" description="绑定资源库材质包或直接上传新 ZIP 自动生成永久链接" className="mb-0" />
        <Field label="绑定材质包">
          <Select
            className="font-mono"
            value={unregistered ? "__existing" : packId ?? ""}
            options={packOptions}
            onValueChange={(nextKey) => {
              if (nextKey !== "__existing") bind(packs.packs[nextKey]);
            }}
          />
        </Field>
        {packId && (
          <div className="rounded-lg border border-border bg-surface px-3 py-2 font-mono text-xs text-muted-foreground break-all">
            SHA-1 {packs.packs[packId].sha1} · {packs.packs[packId].size} B
          </div>
        )}
        <SwitchRow
          label="强制下载材质包"
          description="玩家拒绝下载时将无法进入该子服"
          checked={definition.properties?.["require-resource-pack"] === "true"}
          onCheckedChange={(checked) => properties("require-resource-pack", String(checked))}
        />
        <Field label="下载提示文本">
          <Input
            placeholder="可选，进入子服时向玩家显示的提示"
            value={definition.properties?.["resource-pack-prompt"] ?? ""}
            onChange={(event) => properties("resource-pack-prompt", event.target.value)}
          />
        </Field>
        <PackDropzone
          packId={id}
          previous={packs.packs[id]}
          onUpload={(pack) => {
            packs.packs[id] = pack;
            bind(pack, { "resourcepacks.json": jsonText(packs) });
          }}
        />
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
      label="启用大厅菜单"
      description="在大厅 GameVoting 选单中展示此小游戏"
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
    ["custom_model_data", "自定义模型", 0],
    ["min_players", "最少人数", 1],
    ["max_players", "最多人数", 50],
    ["solo_max_players", "单人人数上限", 1],
    ["solo_retention_days", "存档保留（天）", 30],
  ] as const;

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
      <Card className="grid gap-4">
        {enabledSwitch}
        <div className="grid gap-3.5 sm:grid-cols-2">
          <Field label="游戏 ID">
            <Input className="font-mono" value={game.id} onChange={(event) => set("id", event.target.value)} />
          </Field>
          <Field label="展示名称">
            <Input value={game.name} onChange={(event) => set("name", event.target.value)} />
          </Field>
          <Field label="图标物品">
            <Input className="font-mono" value={game.material} onChange={(event) => set("material", event.target.value.toUpperCase())} />
          </Field>
          {(["min_version", "max_version"] as const).map((key) => (
            <Field key={key} label={key === "min_version" ? "最低兼容版本" : "最高兼容版本"}>
              <Input className="font-mono" placeholder="不限" value={game[key] ?? ""} onChange={(event) => set(key, event.target.value || null)} />
            </Field>
          ))}
          {numbers.map(([key, label, initial]) => (
            <Field key={key} label={label}>
              <NumberInput
                min={initial === 0 ? 0 : 1}
                value={game[key] ?? initial}
                onChange={(value) => set(key, Number(value || initial))}
              />
            </Field>
          ))}
          <SwitchRow label="参与投票" checked={game.voting ?? !game.solo} onCheckedChange={(checked) => set("voting", checked)} />
          <SwitchRow label="单人模式" checked={game.solo ?? false} onCheckedChange={(checked) => set("solo", checked)} />
          <Field label="单人存档模式">
            <Select
              value={game.solo_mode ?? "shared"}
              options={soloModeOptions}
              onValueChange={(value) => set("solo_mode", value as GameVoting["solo_mode"])}
            />
          </Field>
          <Field label="单人启动策略">
            <Select
              value={game.solo_startup ?? "on_demand"}
              options={soloStartupOptions}
              onValueChange={(value) => set("solo_startup", value as GameVoting["solo_startup"])}
            />
          </Field>
        </div>
        <Field label="命令别名" hint="每行一个">
          <Textarea className="font-mono text-xs" rows={2} value={lines(game.aliases)} onChange={(event) => set("aliases", fromLines(event.target.value))} />
        </Field>
        <Field label="游戏介绍" hint="支持 Minecraft 颜色代码">
          <Textarea rows={3} value={lines(game.description)} onChange={(event) => set("description", fromLines(event.target.value))} />
        </Field>
        <Field label="规则说明" hint="每行一条">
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
    const all = [...new Set([...Object.keys(draft.snapshot.attachments), ...Object.keys(draft.files)])]
      .filter((path) => draft.changes[path] !== null);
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
  const [confirm, setConfirm] = useState(false);
  const [loadedPath, setLoadedPath] = useState("");

  const entry = paths.flatMap((group) => group.entries).find((file) => file.path === selected);
  const included = !!entry && (definition.render_files ?? []).includes(entry.target);
  const textFile = !!entry && (draft.snapshot.attachments[entry.path]?.editable ?? Object.hasOwn(draft.files, entry.path));
  const newPath = `files/${layer}/${name.trim()}`;
  const canAdd = canEdit && name.trim() && editablePath(newPath) && !Object.hasOwn(draft.files, newPath) && !draft.snapshot.attachments[newPath];

  const layerOptions = paths.length ? paths.map(({ layer: item }) => ({ value: item.source, label: item.source })) : [{ value: id, label: id }];

  return (
    <div className="grid min-w-0 gap-5 xl:grid-cols-[264px_minmax(0,1fr)]">
      <Card className="flex min-w-0 flex-col gap-4">
        <CardHeader title="文件树" description="配置层与覆盖文件" className="mb-0" />
        <div className="max-h-96 space-y-2 overflow-auto">
          {paths.length > 0 ? (
            paths.map(({ layer: group, entries }, index) => (
              <Collapsible
                key={index}
                defaultOpen={index === 0}
                title={
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                    <FolderIcon className="size-3.5 text-muted-foreground" />
                    <span>{group.source}/</span>
                  </span>
                }
                meta={`${entries.length}`}
              >
                <div className="space-y-0.5 pl-2">
                  {entries.map((file) => {
                    const active = file.path === selected;
                    return (
                      <button
                        type="button"
                        key={file.path}
                        aria-current={active ? "true" : undefined}
                        onClick={() => {
                          setSelected(file.path);
                          setLoadedPath(!draft.snapshot.attachments[file.path] && typeof draft.changes[file.path] === "string" ? file.path : "");
                          setConfirm(false);
                        }}
                        className={cn(
                          "flex w-full items-center gap-1.5 rounded-md px-2.5 py-1.5 text-left font-mono text-xs break-all transition-colors",
                          active ? "bg-primary text-primary-foreground font-medium" : "text-muted-foreground hover:bg-accent hover:text-foreground",
                        )}
                      >
                        <FileCodeIcon className="size-3.5 shrink-0" />
                        <span className="truncate">{file.relative}</span>
                      </button>
                    );
                  })}
                </div>
              </Collapsible>
            ))
          ) : (
            <p className="text-xs text-muted-foreground">暂无配置层文件</p>
          )}
        </div>

        {canEdit && (
          <div className="grid gap-2.5 border-t border-border pt-4">
            <Field label="目标配置层">
              <Select className="font-mono text-xs" value={layer} options={layerOptions} onValueChange={setLayer} />
            </Field>
            <Field label="新增文件路径">
              <Input className="font-mono text-xs" placeholder="plugins/config.yml" value={name} onChange={(event) => setName(event.target.value)} />
            </Field>
            <Button
              variant="outline"
              size="sm"
              disabled={!canAdd}
              onClick={() => {
                const files = definition.files ?? [];
                if (files.length) draft.patch({ [newPath]: "" });
                else save({ ...definition, files: [{ source: layer, target: "." }] }, { [newPath]: "" });
                setSelected(newPath);
                setName("");
              }}
            >
              <PlusIcon className="size-3.5" />
              <span>新增文件</span>
            </Button>
          </div>
        )}
      </Card>

      <Card className="min-w-0">
        {entry ? (
          <>
            <header className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
              <div className="flex min-w-0 items-center gap-2">
                <FileCodeIcon className="size-4 shrink-0 text-muted-foreground" />
                <code className="break-all text-xs font-medium text-foreground">{entry.target}</code>
              </div>
              {canEdit && textFile && loadedPath === entry.path && (
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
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
                    <span>渲染模板变量</span>
                  </label>
                  <Button variant="outline" size="xs" onClick={() => setConfirm(!confirm)}>
                    {confirm ? "取消" : "删除"}
                  </Button>
                  {confirm && (
                    <Button
                      variant="destructive"
                      size="xs"
                      onClick={() => {
                        save({ ...definition, render_files: definition.render_files?.filter((item) => item !== entry.target) }, { [entry.path]: null });
                        setSelected("");
                        setConfirm(false);
                      }}
                    >
                      确认删除
                    </Button>
                  )}
                </div>
              )}
            </header>
            {textFile ? (
              <SelectedFile
                key={entry.path}
                draft={draft}
                path={entry.path}
                rendered={included}
                canEdit={canEdit}
                onLoaded={setLoadedPath}
              />
            ) : (
              <Alert tone="neutral">此文件为只读二进制或受保护配置，无法在线打开。</Alert>
            )}
          </>
        ) : (
          <EmptyState icon={<FileCodeIcon className="size-5" />} title="未选择文件" description="从左侧文件树中选择一个配置文件以查看或编辑内容。" />
        )}
      </Card>
    </div>
  );
}

function SelectedFile({
  draft,
  path,
  rendered,
  canEdit,
  onLoaded,
}: {
  draft: Draft;
  path: string;
  rendered: boolean;
  canEdit: boolean;
  onLoaded: (path: string) => void;
}) {
  const changed = draft.changes[path];
  const immediate = typeof changed === "string" ? changed : draft.snapshot.files[path];
  const [text, setText] = useState<string | undefined>(immediate);
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);
  const latest = useRef(immediate ?? "");
  const needsBase = !!draft.snapshot.attachments[path];
  const [baseLoaded, setBaseLoaded] = useState(!needsBase);
  const loadingBase = useRef(false);

  useEffect(() => {
    if (immediate !== undefined) {
      if (!needsBase) onLoaded(path);
      return;
    }
    const controller = new AbortController();
    setError("");
    void draft.baseText(path, controller.signal).then((value) => {
      if (!controller.signal.aborted) {
        setText(value);
        setBaseLoaded(true);
        onLoaded(path);
      }
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "请求失败");
    });
    return () => controller.abort();
  }, [draft, generation, immediate, needsBase, onLoaded, path]);

  const current = text;
  if (current === undefined) {
    return (
      <div className="grid justify-items-start gap-2">
        {error && <Alert tone="danger">{error}</Alert>}
        <Button variant="outline" size="sm" disabled={!error} onClick={() => setGeneration((value) => value + 1)}>
          {error ? "重试" : "加载中…"}
        </Button>
      </div>
    );
  }
  return (
    <CodeEditor
      path={path}
      text={current}
      rendered={rendered}
      readOnly={!canEdit}
      onChange={(value) => {
        setText(value);
        latest.current = value;
        if (baseLoaded) {
          draft.patch({ [path]: value });
          return;
        }
        if (loadingBase.current) return;
        loadingBase.current = true;
        void draft.baseText(path).then(() => {
          setBaseLoaded(true);
          onLoaded(path);
          draft.patch({ [path]: latest.current });
        }).catch((cause) => {
          loadingBase.current = false;
          setError(cause instanceof Error ? cause.message : "请求失败");
        });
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
