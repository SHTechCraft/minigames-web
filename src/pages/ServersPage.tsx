import { useMemo, useState } from "react";
import type { Manifest, ServerDefinition } from "../../shared/schema.ts";
import { defaultMinecraftVersion, externalServersSchema, serverId, version as versionSchema } from "../../shared/schema.ts";
import { serverPresets, sharedServerPreset } from "../../shared/presets.ts";
import type { PageProps } from "../contracts.ts";
import { jsonFile, jsonText } from "../store/draft.ts";
import { Alert, Button, Card, CardHeader, Dialog, EmptyState, Field, Input, Select, SwitchRow, cn } from "../components/ui/index.tsx";
import { GlobeIcon, PlusIcon, SearchIcon, ServerIcon, TerminalIcon, TrashIcon } from "../components/ui/icons.tsx";
import ServerEditor from "../components/server/ServerEditor.tsx";
import { useApi } from "../api.ts";
import { RuntimeLogs } from "../components/RuntimeLogs.tsx";
import { runtimeState, stateLabels, type Runtime } from "../runtime.ts";

type ExternalEntry = [string, { address: string; minecraft_version: string; gamevoting: { name: string } }];
const emptyServer = (kind: keyof typeof serverPresets, version: string): ServerDefinition => ({
  core: { kind, minecraft_version: version, java: kind !== "velocity" && Number(version.split(".", 1)[0]) >= 26 ? "25" : "21", jar: kind === "fabric" ? "fabric-server-launch.jar" : `${kind}.jar` },
  memory: { initial_mib: 1024, maximum_mib: 2048 },
  autostart: false,
  restart_delay_seconds: 5,
  idle_timeout_seconds: 300,
  nogui: true,
  plugins: [],
  mods: [],
  world: { mode: "generated" },
  files: [],
  render_files: [],
  properties: {},
  environment: {},
  jvm_args: [],
  server_args: [],
  startup_timeout_seconds: 180,
});

const fixed = ["Proxy", "Lobby"];
export default function ServersPage({ draft, navigate, search, canEdit }: PageProps) {
  const servers = useMemo(
    () =>
      Object.keys(draft.files)
        .flatMap((path) => {
          const id = /^servers\/([A-Za-z0-9_-]+)\.json$/.exec(path)?.[1];
          const value = id && id !== "external-servers" ? jsonFile<ServerDefinition>(draft.files, path) : undefined;
          return id && value?.core ? [{ id, value }] : [];
        })
        .sort((a, b) => {
          const fa = fixed.indexOf(a.id);
          const fb = fixed.indexOf(b.id);
          if (fa !== fb) return (fa === -1 ? 99 : fa) - (fb === -1 ? 99 : fb);
          return a.id.localeCompare(b.id);
        }),
    [draft.files],
  );
  const external = useMemo(() => {
    const parsed = externalServersSchema.safeParse(jsonFile(draft.files, "servers/external-servers.json"));
    return parsed.success ? (Object.entries(parsed.data) as ExternalEntry[]) : [];
  }, [draft.files]);

  const status = useApi<Runtime>("/api/runtime/prod/status", 10000).data;
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<"create" | "delete" | "logs">();
  const requested = search.get("server");
  const selected = requested ?? servers[0]?.id ?? "";
  const choose = (id: string) => navigate(`/?server=${encodeURIComponent(id)}`);
  const needle = query.trim().toLowerCase();
  const filtered = servers.filter(({ id, value }) =>
    `${id} ${value.core.kind} ${value.core.minecraft_version} ${value.gamevoting?.name ?? ""}`.toLowerCase().includes(needle),
  );
  const filteredExternal = external.filter(([id, value]) => `${id} ${value.address} ${value.minecraft_version}`.toLowerCase().includes(needle));
  const current = servers.find(({ id }) => id === selected);
  const versions = useMemo(
    () => [...new Set(servers.filter(({ value }) => value.core.kind !== "velocity").map(({ value }) => value.core.minecraft_version))].sort((a, b) => b.localeCompare(a, undefined, { numeric: true })),
    [servers],
  );

  function row({ id, value }: (typeof servers)[number]) {
    const runtime = runtimeState(status, id);
    const active = selected === id;
    const path = `servers/${id}.json`;
    const changed = Object.hasOwn(draft.changes, path);
    const isNew = changed && !Object.hasOwn(draft.snapshot.files, path);
    return (
      <button
        type="button"
        aria-current={active ? "true" : undefined}
        onClick={() => choose(id)}
        key={id}
        className={cn(
          "flex w-full flex-col gap-0.5 rounded-lg px-3 py-2 text-left transition-colors",
          active ? "bg-primary text-primary-foreground shadow-xs" : "text-foreground hover:bg-accent/70",
        )}
      >
        <span className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2 font-mono text-xs font-semibold">
            <span className="truncate">{id}</span>
            {changed && (
              <span
                title={isNew ? "新建" : "已修改"}
                className={cn("shrink-0 text-[10px] font-normal", active ? "text-primary-foreground/75" : "text-muted-foreground")}
              >
                {isNew ? "新" : "●"}
              </span>
            )}
          </span>
          {runtime?.state && (
            <span
              title={`${runtime.stale ? "数据已过期 · " : ""}${stateLabels[runtime.state] ?? runtime.state}`}
              className={cn(
                "inline-flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums",
                active ? "text-primary-foreground/80" : "text-muted-foreground",
              )}
            >
              {runtime.stale && "过期"}
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  runtime.stale
                    ? active ? "bg-primary-foreground/35" : "bg-muted-foreground/40"
                    : runtime.state === "ready"
                      ? active ? "bg-primary-foreground" : "bg-foreground"
                      : runtime.state === "starting" || runtime.state === "stopping"
                        ? cn("animate-pulse border", active ? "border-primary-foreground" : "border-foreground")
                        : active
                          ? "bg-primary-foreground/35"
                          : "bg-muted-foreground/40",
                )}
              />
            </span>
          )}
        </span>
        <span className={cn("font-mono text-[11px]", active ? "text-primary-foreground/75" : "text-muted-foreground")}>
          {value.core.kind} {value.core.minecraft_version}
        </span>
      </button>
    );
  }

  const fixedItems = filtered.filter(({ id }) => fixed.includes(id));
  const gameItems = filtered.filter(({ id }) => !fixed.includes(id));
  const deletedIds = Object.entries(draft.changes)
    .filter(([path, value]) => value === null && /^servers\/[A-Za-z0-9_-]+\.json$/.test(path) && path !== "servers/external-servers.json")
    .map(([path]) => path.slice(8, -5));

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[248px_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-3 xl:sticky xl:top-20">
        <div className="flex items-center gap-2">
          <Input
            aria-label="搜索子服"
            placeholder="搜索"
            value={query}
            icon={<SearchIcon className="size-3.5" />}
            onClear={() => setQuery("")}
            onChange={(event) => setQuery(event.target.value)}
          />
          {canEdit && (
            <Button variant="solid" size="icon" className="size-9 shrink-0" aria-label="新建子服" title="新建子服" onClick={() => setDialog("create")}>
              <PlusIcon className="size-4" />
            </Button>
          )}
        </div>

        <nav className="max-h-64 space-y-0.5 overflow-auto pr-0.5 xl:max-h-[calc(100dvh-11rem)]" aria-label="子服列表">
          {fixedItems.map(row)}
          {fixedItems.length > 0 && gameItems.length > 0 && <div className="mx-2 my-1.5 border-t border-border" />}
          {gameItems.map(row)}
          {!filtered.length && <p className="px-3 py-3 text-xs text-muted-foreground">无匹配</p>}
          {deletedIds.length > 0 && (
            <p className="px-3 pt-2 text-[11px] text-muted-foreground">
              待删除：<span className="font-mono line-through">{deletedIds.join("、")}</span>
            </p>
          )}

          {filteredExternal.length > 0 && (
            <>
              <p className="px-3 pt-4 pb-1 text-[11px] font-medium text-muted-foreground">外服</p>
              {filteredExternal.map(([id, value]) => {
                const active = selected === `external:${id}`;
                return (
                  <button
                    type="button"
                    key={id}
                    aria-current={active ? "true" : undefined}
                    onClick={() => choose(`external:${id}`)}
                    className={cn(
                      "flex w-full flex-col gap-0.5 rounded-lg px-3 py-2 text-left transition-colors",
                      active ? "bg-primary text-primary-foreground shadow-xs" : "hover:bg-accent/70",
                    )}
                  >
                    <span className="truncate font-mono text-xs font-semibold">{id}</span>
                    <span className={cn("truncate font-mono text-[11px]", active ? "text-primary-foreground/75" : "text-muted-foreground")}>
                      {value.address}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </nav>
      </aside>

      <section className="min-w-0">
        {current ? (
          <ServerEditor
            key={current.id}
            id={current.id}
            definition={current.value}
            draft={draft}
            readOnly={!canEdit}
            runtime={runtimeState(status, current.id)}
            actions={
              <>
                <Button variant="outline" size="sm" onClick={() => setDialog("logs")}>
                  <TerminalIcon className="size-3.5" />
                  <span>日志</span>
                </Button>
                {canEdit && !fixed.includes(current.id) && (
                  <Button variant="ghost" size="icon" aria-label="删除子服" title="删除子服" onClick={() => setDialog("delete")}>
                    <TrashIcon className="size-3.5" />
                  </Button>
                )}
              </>
            }
          />
        ) : selected.startsWith("external:") ? (
          <External id={selected.slice(9)} entries={external} />
        ) : (
          <EmptyState icon={<ServerIcon className="size-5" />} title={requested ? `子服 ${requested} 不存在` : "暂无子服"} />
        )}
      </section>

      {canEdit && dialog === "create" && (
        <CreateDialog
          files={draft.files}
          versions={versions}
          onClose={() => setDialog(undefined)}
          onCreate={(changes, id) => {
            draft.patch(changes);
            choose(id);
            setDialog(undefined);
          }}
        />
      )}
      {dialog === "logs" && current && <RuntimeLogs server={current.id} close={() => setDialog(undefined)} />}
      {canEdit && dialog === "delete" && current && !fixed.includes(current.id) && (
        <Dialog title={`删除 ${current.id}？`} size="sm" onClose={() => setDialog(undefined)}>
          <p className="text-sm text-muted-foreground">删除会记入草稿，提交并批准后生效。</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDialog(undefined)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                draft.patch({ [`servers/${current.id}.json`]: null });
                navigate("/", { replace: true });
                setDialog(undefined);
              }}
            >
              删除
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function External({ id, entries }: { id: string; entries: ExternalEntry[] }) {
  const value = entries.find(([key]) => key === id)?.[1];
  if (!value) return <EmptyState icon={<GlobeIcon className="size-5" />} title={`外服 ${id} 不存在`} />;
  const rows = [
    ["地址", value.address],
    ["版本", value.minecraft_version],
    ["大厅名称", value.gamevoting.name],
  ];
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2 text-base">
            <GlobeIcon className="size-4 text-muted-foreground" />
            <span className="font-mono">{id}</span>
          </span>
        }
      />
      <dl className="grid divide-y divide-border text-sm">
        {rows.map(([label, text]) => (
          <div key={label} className="grid grid-cols-[6rem_1fr] items-center gap-4 py-2.5">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-mono text-foreground">{text}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

const coreOptions = [
  { value: "paper", label: "Paper" },
  { value: "fabric", label: "Fabric" },
  { value: "velocity", label: "Velocity" },
] as const;

function CreateDialog({
  files,
  versions,
  onClose,
  onCreate,
}: {
  files: Record<string, string>;
  versions: string[];
  onClose: () => void;
  onCreate: (changes: Record<string, string>, id: string) => void;
}) {
  const [id, setId] = useState("");
  const [kind, setKind] = useState<"paper" | "fabric" | "velocity">("paper");
  const [minecraftVersion, setMinecraftVersion] = useState<string>(defaultMinecraftVersion);
  const [velocityVersion, setVelocityVersion] = useState(() => jsonFile<ServerDefinition>(files, "servers/Proxy.json")?.core?.minecraft_version ?? "");
  const proxy = kind === "velocity";
  const version = proxy ? velocityVersion : minecraftVersion;
  const [standard, setStandard] = useState(true);
  const trimmed = id.trim();
  const exists = Object.keys(files).some((path) => path.toLowerCase() === `servers/${trimmed.toLowerCase()}.json`);
  const idValid = serverId.safeParse(trimmed).success && trimmed.toLowerCase() !== "external-servers" && !exists;
  const versionValid = versionSchema.safeParse(version.trim()).success;
  const valid = idValid && versionValid;

  function submit() {
    if (!valid) return;
    const mcVersion = version.trim();
    const changes: Record<string, string> = {};
    const cores: Manifest = jsonFile(files, "cores.json") ?? { schema_version: 1, artifacts: {} };
    const definition = emptyServer(kind, mcVersion);
    const key = `${kind}/${mcVersion}`;
    const bundle = cores.artifacts[key];
    if (bundle) {
      definition.core.jar = bundle.files.find((file) => !file.target.includes("/") && file.target.endsWith(".jar"))?.target ?? definition.core.jar;
    } else {
      const target = definition.core.jar!;
      cores.artifacts[key] = {
        files: [{ target, source: kind === "fabric" ? { type: "fabric", game_version: mcVersion } : { type: "paper", project: kind, game_version: mcVersion } }],
      };
      changes["cores.json"] = jsonText(cores);
    }
    if (standard && kind !== "velocity") {
      Object.assign(
        definition,
        sharedServerPreset(kind, mcVersion, jsonFile<Manifest>(files, kind === "paper" ? "plugins.json" : "mods.json") ?? { schema_version: 1, artifacts: {} }),
      );
    }
    changes[`servers/${trimmed}.json`] = jsonText(definition);
    onCreate(changes, trimmed);
  }

  return (
    <Dialog title="新建子服" size="sm" onClose={onClose}>
      <form
        noValidate
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label="ID" hint="字母、数字、_ 或 -">
          <Input className="font-mono" autoFocus placeholder="BedWars" value={id} onChange={(event) => setId(event.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="核心">
            <Select value={kind} options={coreOptions} onValueChange={(next) => setKind(next as typeof kind)} />
          </Field>
          <Field label={proxy ? "Velocity 版本" : "Minecraft 版本"}>
            <Input
              className="font-mono"
              list={proxy ? undefined : "known-mc-versions"}
              placeholder={proxy ? undefined : defaultMinecraftVersion}
              value={version}
              onChange={(event) => (proxy ? setVelocityVersion : setMinecraftVersion)(event.target.value)}
            />
            {!proxy && (
              <datalist id="known-mc-versions">
                {versions.map((item) => <option key={item} value={item} />)}
              </datalist>
            )}
          </Field>
        </div>
        {kind !== "velocity" && <SwitchRow label="附带标准套件" checked={standard} onCheckedChange={setStandard} />}
        {trimmed && !idValid && <Alert tone="danger">{exists ? "ID 已存在" : "ID 无效"}</Alert>}
        <div className="flex justify-end gap-2 pt-1">
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="solid" disabled={!valid}>
            创建
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
