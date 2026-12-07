import { useMemo, useState } from "react";
import type { Manifest, ServerDefinition } from "../../shared/schema.ts";
import { defaultMinecraftVersion, externalServersSchema, serverId, version as versionSchema } from "../../shared/schema.ts";
import { serverPresets, sharedServerPreset } from "../../shared/presets.ts";
import type { PageProps } from "../contracts.ts";
import { jsonFile, jsonText } from "../store/draft.ts";
import { Alert, Button, Card, CardHeader, Dialog, EmptyState, Field, Input, NumberInput, Select, SwitchRow, Textarea, cn } from "../components/ui/index.tsx";
import { GlobeIcon, PlusIcon, SearchIcon, ServerIcon, TerminalIcon, TrashIcon } from "../components/ui/icons.tsx";
import ServerEditor from "../components/server/ServerEditor.tsx";
import { useApi } from "../api.ts";
import { RuntimeLogs } from "../components/RuntimeLogs.tsx";
import { runtimeState, stateLabels, type Runtime } from "../runtime.ts";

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
    return parsed.success ? Object.entries(parsed.data) : [];
  }, [draft.files]);

  const status = useApi<Runtime>("/api/runtime/prod/status", 10000).data;
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<"create" | "delete" | "logs">();
  const requested = search.get("server");
  const selected = requested ?? servers[0]?.id ?? "";
  const choose = (id: string) => navigate(`/servers?server=${encodeURIComponent(id)}`);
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
          "flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors",
          active
            ? "border-selected-border bg-selected text-selected-foreground"
            : "border-transparent text-foreground hover:bg-accent/70",
        )}
      >
        <span className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2 font-mono text-xs font-semibold">
            <span className="truncate">{id}</span>
            {changed && (
              <span
                title={isNew ? "新建" : "已修改"}
                className={cn("shrink-0 text-[10px] font-normal", active ? "text-selected-foreground" : "text-muted-foreground")}
              >
                {isNew ? "新" : "●"}
              </span>
            )}
          </span>
          {runtime?.state && (
            <span
              title={`${runtime.stale ? "数据已过期 · " : ""}${stateLabels[runtime.state] ?? runtime.state}`}
              className="inline-flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums text-muted-foreground"
            >
              {runtime.stale && "过期"}
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  runtime.stale
                    ? "bg-muted-foreground/40"
                    : runtime.state === "ready"
                      ? "bg-emerald-500"
                      : runtime.state === "starting" || runtime.state === "stopping"
                        ? "animate-pulse border border-amber-500"
                        : "bg-muted-foreground/40",
                )}
              />
            </span>
          )}
        </span>
        <span className={cn("font-mono text-[11px]", active ? "text-selected-foreground/75" : "text-muted-foreground")}>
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
                      "flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors",
                      active
                        ? "border-selected-border bg-selected text-selected-foreground"
                        : "border-transparent hover:bg-accent/70",
                    )}
                  >
                    <span className="truncate font-mono text-xs font-semibold">{id}</span>
                    <span className={cn("truncate font-mono text-[11px]", active ? "text-selected-foreground/75" : "text-muted-foreground")}>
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
          <External
            key={selected}
            id={selected.slice(9)}
            files={draft.files}
            versions={versions}
            canEdit={canEdit}
            onPatch={(changes) => draft.patch(changes)}
            onDeleted={() => navigate("/servers", { replace: true })}
          />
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
                navigate("/servers", { replace: true });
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

function External({
  id,
  files,
  versions,
  canEdit,
  onPatch,
  onDeleted,
}: {
  id: string;
  files: Record<string, string>;
  versions: string[];
  canEdit: boolean;
  onPatch: (changes: Record<string, string | null>) => void;
  onDeleted: () => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const all = externalServersSchema.safeParse(jsonFile(files, "servers/external-servers.json")).data ?? {};
  const value = all[id];
  if (!value) return <EmptyState icon={<GlobeIcon className="size-5" />} title={`外服 ${id} 不存在`} />;

  const updateExternal = (mutate: (entry: (typeof all)[string]) => void) => {
    const next = structuredClone(all);
    const target = next[id];
    if (!target) return;
    mutate(target);
    onPatch({ "servers/external-servers.json": jsonText(next) });
  };

  return (
    <Card className="space-y-5">
      <CardHeader
        title={
          <span className="flex items-center gap-2 text-base">
            <GlobeIcon className="size-4 text-muted-foreground" />
            <span className="font-mono">{id}</span>
            <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] font-normal text-muted-foreground">外服</span>
          </span>
        }
        action={
          canEdit && (
            <Button variant="ghost" size="icon" aria-label="删除外服" title="删除外服" onClick={() => setConfirmDelete(true)}>
              <TrashIcon className="size-3.5" />
            </Button>
          )
        }
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="服务器地址" hint="格式为 host:port">
          <Input
            className="font-mono"
            readOnly={!canEdit}
            value={value.address}
            onChange={(event) => updateExternal((entry) => { entry.address = event.target.value; })}
          />
        </Field>
        <Field label="Minecraft 版本">
          <Input
            className="font-mono"
            list="external-known-versions"
            readOnly={!canEdit}
            value={value.minecraft_version}
            onChange={(event) =>
              updateExternal((entry) => {
                entry.minecraft_version = event.target.value;
                entry.gamevoting.min_version = event.target.value;
                entry.gamevoting.max_version = event.target.value;
              })
            }
          />
          <datalist id="external-known-versions">
            {versions.map((item) => <option key={item} value={item} />)}
          </datalist>
        </Field>
        <Field label="大厅展示名称">
          <Input
            readOnly={!canEdit}
            value={value.gamevoting.name}
            onChange={(event) => updateExternal((entry) => { entry.gamevoting.name = event.target.value; })}
          />
        </Field>
        <Field label="图标材质">
          <Input
            className="font-mono"
            readOnly={!canEdit}
            value={value.gamevoting.material}
            onChange={(event) => updateExternal((entry) => { entry.gamevoting.material = event.target.value.toUpperCase(); })}
          />
        </Field>
        <Field label="菜单排序">
          <NumberInput
            aria-label="菜单排序"
            disabled={!canEdit}
            value={value.gamevoting.order ?? 0}
            onChange={(next) =>
              updateExternal((entry) => {
                entry.gamevoting.order = next === "" ? 0 : Number(next);
              })
            }
          />
        </Field>
        <Field label="进入权限（LuckPerms）" hint="可选，留空不限制" className="sm:col-span-2">
          <Input
            className="font-mono"
            readOnly={!canEdit}
            placeholder="例如 shtechcraft.server.survival"
            value={value.gamevoting.permission ?? ""}
            onChange={(event) => {
              const trimmed = event.target.value.trim();
              updateExternal((entry) => {
                if (trimmed) entry.gamevoting.permission = trimmed;
                else delete entry.gamevoting.permission;
              });
            }}
          />
        </Field>
      </div>

      <Field label="大厅描述" hint="每行一条">
        <Textarea
          readOnly={!canEdit}
          rows={3}
          value={(value.gamevoting.description ?? []).join("\n")}
          onChange={(event) =>
            updateExternal((entry) => {
              const raw = event.target.value;
              entry.gamevoting.description = raw ? raw.split("\n") : [];
            })
          }
        />
      </Field>

      {confirmDelete && (
        <Dialog title={`删除外服 ${id}？`} size="sm" onClose={() => setConfirmDelete(false)}>
          <p className="text-sm text-muted-foreground">删除会记入草稿，提交并批准后生效。</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const next = structuredClone(all);
                delete next[id];
                onPatch({ "servers/external-servers.json": jsonText(next) });
                setConfirmDelete(false);
                onDeleted();
              }}
            >
              删除
            </Button>
          </div>
        </Dialog>
      )}
    </Card>
  );
}

const serverTypeOptions = [
  { value: "managed", label: "托管子服" },
  { value: "external", label: "外服" },
] as const;

const coreOptions = [
  { value: "paper", label: "Paper" },
  { value: "fabric", label: "Fabric" },
  { value: "velocity", label: "Velocity" },
] as const;

const addressPattern = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?|\[[0-9A-Fa-f:]+\]):[1-9][0-9]{0,4}$/;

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
  const [serverType, setServerType] = useState<"managed" | "external">("managed");
  const [id, setId] = useState("");
  const [kind, setKind] = useState<"paper" | "fabric" | "velocity">("paper");
  const [minecraftVersion, setMinecraftVersion] = useState<string>(defaultMinecraftVersion);
  const [velocityVersion, setVelocityVersion] = useState(() => jsonFile<ServerDefinition>(files, "servers/Proxy.json")?.core?.minecraft_version ?? "");
  const [address, setAddress] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [material, setMaterial] = useState("COMPASS");
  const isExternal = serverType === "external";
  const proxy = !isExternal && kind === "velocity";
  const version = proxy ? velocityVersion : minecraftVersion;
  const [standard, setStandard] = useState(true);
  const trimmed = id.trim();
  const existingExternal = externalServersSchema.safeParse(jsonFile(files, "servers/external-servers.json")).data ?? {};
  const exists =
    Object.keys(files).some((path) => path.toLowerCase() === `servers/${trimmed.toLowerCase()}.json`) ||
    Object.keys(existingExternal).some((key) => key.toLowerCase() === trimmed.toLowerCase());
  const idValid = serverId.safeParse(trimmed).success && trimmed.toLowerCase() !== "external-servers" && !exists;
  const versionValid = versionSchema.safeParse(version.trim()).success;
  const addressValid = !isExternal || addressPattern.test(address.trim());
  const valid = idValid && versionValid && addressValid;

  function submit() {
    if (!valid) return;
    const mcVersion = version.trim();
    if (isExternal) {
      const nextExternal = {
        ...existingExternal,
        [trimmed]: {
          address: address.trim(),
          minecraft_version: mcVersion,
          gamevoting: {
            id: trimmed.toLowerCase(),
            name: displayName.trim() || trimmed,
            material: material.trim().toUpperCase() || "COMPASS",
            min_players: 1,
            max_players: 100,
            min_version: mcVersion,
            max_version: mcVersion,
            order: 300,
            description: [],
            rules: [],
          },
        },
      };
      onCreate({ "servers/external-servers.json": jsonText(nextExternal) }, `external:${trimmed}`);
      return;
    }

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
        <div role="tablist" aria-label="子服类型" className="grid grid-cols-2 rounded-lg bg-muted p-0.5">
          {serverTypeOptions.map((option) => {
            const active = serverType === option.value;
            return (
              <button
                key={option.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setServerType(option.value)}
                className={cn(
                  "rounded-md px-3 py-1.5 text-xs font-medium transition-all",
                  active ? "bg-background text-selected-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            );
          })}
        </div>

        <Field label="ID" hint="字母、数字、_ 或 -">
          <Input
            className="font-mono"
            autoFocus
            placeholder={isExternal ? "survival" : "BedWars"}
            value={id}
            onChange={(event) => setId(event.target.value)}
          />
        </Field>

        {isExternal ? (
          <>
            <Field label="服务器地址" hint="格式为 host:port">
              <Input
                className="font-mono"
                placeholder="survival.talexck.com:25565"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Minecraft 版本">
                <Input
                  className="font-mono"
                  list="known-mc-versions"
                  placeholder={defaultMinecraftVersion}
                  value={minecraftVersion}
                  onChange={(event) => setMinecraftVersion(event.target.value)}
                />
                <datalist id="known-mc-versions">
                  {versions.map((item) => <option key={item} value={item} />)}
                </datalist>
              </Field>
              <Field label="图标材质">
                <Input
                  className="font-mono"
                  placeholder="COMPASS"
                  value={material}
                  onChange={(event) => setMaterial(event.target.value)}
                />
              </Field>
            </div>
            <Field label="大厅展示名称">
              <Input
                placeholder="例如 &a&l生存服"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </Field>
          </>
        ) : (
          <>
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
          </>
        )}

        {trimmed && !idValid && <Alert tone="danger">{exists ? "ID 已存在" : "ID 无效"}</Alert>}
        {isExternal && address.trim() && !addressValid && <Alert tone="danger">服务器地址格式需为 host:port</Alert>}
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
