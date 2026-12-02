import { useMemo, useState } from "react";
import type { Manifest, ServerDefinition } from "../../shared/schema.ts";
import { externalServersSchema, serverId, version as versionSchema } from "../../shared/schema.ts";
import { serverPresets, sharedServerPreset } from "../../shared/presets.ts";
import type { PageProps } from "../contracts.ts";
import { jsonFile, jsonText } from "../store/draft.ts";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardHeader,
  Collapsible,
  Dialog,
  EmptyState,
  Field,
  Input,
  Select,
  SwitchRow,
  cn,
} from "../components/ui/index.tsx";
import { GlobeIcon, PlusIcon, SearchIcon, ServerIcon, TerminalIcon, TrashIcon } from "../components/ui/icons.tsx";
import ServerEditor from "../components/server/ServerEditor.tsx";
import { useApi } from "../api.ts";
import { RuntimeLogs, type ArchivedStatus } from "../components/RuntimeLogs.tsx";

type ExternalEntry = [string, { address: string; minecraft_version: string; gamevoting: { name: string } }];
const emptyServer = (kind: keyof typeof serverPresets, version: string): ServerDefinition => ({
  core: { kind, minecraft_version: version, java: "21", jar: kind === "fabric" ? "fabric-server-launch.jar" : `${kind}.jar` },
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
type Runtime = {
  connected: boolean;
  servers?: { server_id: string; state: string }[];
  players?: { server_id?: string }[];
  archive?: ArchivedStatus;
};

export default function ServersPage({ draft, navigate, search, canEdit }: PageProps) {
  const servers = useMemo(
    () =>
      Object.keys(draft.files)
        .flatMap((path) => {
          const id = /^servers\/([A-Za-z0-9_-]+)\.json$/.exec(path)?.[1];
          const value = id && id !== "external-servers" ? jsonFile<ServerDefinition>(draft.files, path) : undefined;
          return id && value ? [{ id, value }] : [];
        })
        .sort((a, b) => a.id.localeCompare(b.id)),
    [draft.files],
  );
  const external = useMemo(() => {
    const parsed = externalServersSchema.safeParse(jsonFile(draft.files, "servers/external-servers.json"));
    return parsed.success ? Object.entries(parsed.data) : [];
  }, [draft.files]);

  const status = useApi<Runtime>("/api/runtime/prod/status", 10000).data;
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<"create" | "delete" | "logs">();
  const selected = search.get("server") ?? (servers.some(({ id }) => id === "Proxy") ? "Proxy" : servers[0]?.id ?? "");
  const choose = (id: string) => navigate(`/?server=${encodeURIComponent(id)}`);
  const filtered = servers.filter(({ id, value }) =>
    `${id} ${value.core.kind} ${value.core.minecraft_version} ${value.gamevoting?.name ?? ""}`.toLowerCase().includes(query.toLowerCase()),
  );
  const current = servers.find(({ id }) => id === selected);

  function row({ id, value }: (typeof servers)[number]) {
    const state = status?.servers?.find((item) => item.server_id === id)?.state;
    const online = status?.players?.filter((item) => item.server_id === id).length;
    const active = selected === id;
    return (
      <button
        type="button"
        aria-current={active ? "true" : undefined}
        onClick={() => choose(id)}
        key={id}
        className={cn(
          "group flex w-full flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-all",
          active
            ? "border-primary bg-primary text-primary-foreground shadow-xs"
            : "border-transparent bg-transparent text-foreground hover:border-border hover:bg-accent/70",
        )}
      >
        <span className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2 font-mono text-xs font-semibold">
            {status?.connected && state && (
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  state === "ready"
                    ? active
                      ? "bg-primary-foreground"
                      : "bg-foreground"
                    : state === "starting"
                      ? active
                        ? "border border-primary-foreground animate-pulse"
                        : "border border-foreground animate-pulse"
                      : active
                        ? "bg-primary-foreground/35"
                        : "bg-muted-foreground/40",
                )}
              />
            )}
            <span className="truncate">{id}</span>
          </span>
          {status?.connected && state && (
            <span
              className={cn(
                "rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums",
                active ? "bg-primary-foreground/15 text-primary-foreground" : "bg-secondary text-muted-foreground",
              )}
            >
              {online ? `${online} 在线` : state}
            </span>
          )}
        </span>
        <span className={cn("font-mono text-[11px]", active ? "text-primary-foreground/75" : "text-muted-foreground")}>
          {value.core.kind} · {value.core.minecraft_version}
        </span>
      </button>
    );
  }

  const fixedItems = fixed.flatMap((id) => filtered.filter((item) => item.id === id));
  const gameItems = filtered.filter(({ id }) => !fixed.includes(id));
  const filteredExternal = external.filter(([id, value]) =>
    `${id} ${value.address} ${value.minecraft_version}`.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div className="grid items-start gap-6 xl:grid-cols-[276px_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h1>子服</h1>
            <Badge tone="neutral" className="font-mono tabular-nums">
              {servers.length}
            </Badge>
          </div>
          {canEdit && (
            <Button variant="solid" size="sm" onClick={() => setDialog("create")}>
              <PlusIcon className="size-3.5" />
              <span>新建</span>
            </Button>
          )}
        </div>

        <Input
          aria-label="搜索子服"
          placeholder="搜索 ID、名称或核心…"
          value={query}
          icon={<SearchIcon className="size-3.5" />}
          onClear={() => setQuery("")}
          onChange={(event) => setQuery(event.target.value)}
        />

        <nav className="max-h-[calc(100dvh-13rem)] space-y-4 overflow-auto pr-0.5" aria-label="子服列表">
          {fixedItems.length > 0 && (
            <section className="space-y-1">
              <p className="px-2 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">核心入口</p>
              {fixedItems.map(row)}
            </section>
          )}

          <section className="space-y-1">
            <p className="px-2 pb-1 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">
              小游戏与子服 ({gameItems.length})
            </p>
            {gameItems.length > 0 ? (
              gameItems.map(row)
            ) : (
              <p className="px-2 py-3 text-xs text-muted-foreground">无匹配子服</p>
            )}
          </section>

          {external.length > 0 && (
            <div className="border-t border-border pt-3">
              <Collapsible title="固定外服" meta={`${filteredExternal.length}`} triggerClassName="px-2 text-xs text-muted-foreground">
                <div className="space-y-1">
                  {filteredExternal.map(([id, value]) => {
                    const active = selected === `external:${id}`;
                    return (
                      <button
                        type="button"
                        key={id}
                        aria-current={active ? "true" : undefined}
                        onClick={() => choose(`external:${id}`)}
                        className={cn(
                          "flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-all",
                          active
                            ? "border-primary bg-primary text-primary-foreground shadow-xs"
                            : "border-transparent hover:border-border hover:bg-accent/70",
                        )}
                      >
                        <span className="truncate font-mono text-xs font-semibold">{id}</span>
                        <span className={cn("truncate font-mono text-[11px]", active ? "text-primary-foreground/75" : "text-muted-foreground")}>
                          {value.address}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </Collapsible>
            </div>
          )}
        </nav>
      </aside>

      <section className="min-w-0">
        {current ? (canEdit ? (
          <ServerEditor
            key={current.id}
            id={current.id}
            definition={current.value}
            draft={draft}
            actions={
              <>
                <Button variant="outline" size="sm" onClick={() => setDialog("logs")}>
                  <TerminalIcon className="size-3.5" />
                  <span>生产日志</span>
                </Button>
                <Button variant="destructive" size="sm" disabled={fixed.includes(current.id)} onClick={() => setDialog("delete")}>
                  <TrashIcon className="size-3.5" />
                  <span>删除子服</span>
                </Button>
              </>
            }
          />
        ) : (
          <div className="space-y-4">
            <header className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-mono text-xl font-semibold">{current.id}</h2>
              <Button variant="outline" size="sm" onClick={() => setDialog("logs")}>
                <TerminalIcon className="size-3.5" />生产日志
              </Button>
            </header>
            <Card>
              <pre className="overflow-auto whitespace-pre-wrap break-words font-mono text-xs">{jsonText(current.value)}</pre>
            </Card>
          </div>
        )
        ) : selected.startsWith("external:") ? (
          <External id={selected.slice(9)} entries={external} />
        ) : (
          <EmptyState
            icon={<ServerIcon className="size-5" />}
            title="未选择子服"
            description="从左侧列表选择一个子服进行配置，或点击新建创建小游戏子服。"
          />
        )}
      </section>

      {canEdit && dialog === "create" && (
        <CreateDialog
          files={draft.files}
          defaultVersion={current?.value.core.minecraft_version ?? servers[0]?.value.core.minecraft_version ?? ""}
          onClose={() => setDialog(undefined)}
          onCreate={(changes, id) => {
            draft.patch(changes);
            choose(id);
            setDialog(undefined);
          }}
        />
      )}
      {dialog === "logs" && current && <RuntimeLogs server={current.id} close={() => setDialog(undefined)} />}
      {canEdit && dialog === "delete" && current && (
        <DeleteDialog
          id={current.id}
          onClose={() => setDialog(undefined)}
          onDelete={() => {
            if (fixed.includes(current.id)) return;
            draft.patch({ [`servers/${current.id}.json`]: null });
            navigate("/");
            setDialog(undefined);
          }}
        />
      )}
    </div>
  );
}

function External({ id, entries }: { id: string; entries: ExternalEntry[] }) {
  const value = entries.find(([key]) => key === id)?.[1];
  return (
    <Card>
      <CardHeader
        title={
          <span className="flex items-center gap-2 text-base">
            <GlobeIcon className="size-4 text-muted-foreground" />
            <span className="font-mono">{id}</span>
          </span>
        }
        description="外部托管服务器，仅支持在此查看路由信息"
        action={<Badge tone="neutral">外服只读</Badge>}
      />
      <dl className="grid divide-y divide-border text-sm">
        <div className="grid grid-cols-[7rem_1fr] items-center gap-4 py-3">
          <dt className="text-xs font-medium text-muted-foreground">连接地址</dt>
          <dd className="font-mono text-foreground">{value?.address}</dd>
        </div>
        <div className="grid grid-cols-[7rem_1fr] items-center gap-4 py-3">
          <dt className="text-xs font-medium text-muted-foreground">Minecraft</dt>
          <dd className="font-mono text-foreground">{value?.minecraft_version}</dd>
        </div>
        <div className="grid grid-cols-[7rem_1fr] items-center gap-4 py-3">
          <dt className="text-xs font-medium text-muted-foreground">大厅名称</dt>
          <dd className="text-foreground">{value?.gamevoting.name}</dd>
        </div>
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
  defaultVersion,
  onClose,
  onCreate,
}: {
  files: Record<string, string>;
  defaultVersion: string;
  onClose: () => void;
  onCreate: (changes: Record<string, string>, id: string) => void;
}) {
  const [id, setId] = useState("");
  const [kind, setKind] = useState<"paper" | "fabric" | "velocity">("paper");
  const [version, setVersion] = useState(defaultVersion);
  const [standard, setStandard] = useState(true);
  const idValid =
    serverId.safeParse(id).success &&
    id.toLowerCase() !== "external-servers" &&
    !Object.keys(files).some((path) => path.toLowerCase() === `servers/${id.toLowerCase()}.json`);
  const valid = idValid && versionSchema.safeParse(version).success;

  function submit() {
    if (!valid) return;
    const changes: Record<string, string> = {};
    const cores: Manifest = jsonFile(files, "cores.json") ?? { schema_version: 1, artifacts: {} };
    const definition = emptyServer(kind, version);
    const key = `${kind}/${version}`;
    const bundle = cores.artifacts[key];
    if (bundle) {
      definition.core.jar = bundle.files.find((file) => !file.target.includes("/") && file.target.endsWith(".jar"))?.target ?? definition.core.jar;
    } else {
      const target = definition.core.jar!;
      cores.artifacts[key] = {
        files: [{ target, source: kind === "fabric" ? { type: "fabric", game_version: version } : { type: "paper", project: kind, game_version: version } }],
      };
      changes["cores.json"] = jsonText(cores);
    }
    if (standard && kind !== "velocity") {
      Object.assign(
        definition,
        sharedServerPreset(kind, version, jsonFile<Manifest>(files, kind === "paper" ? "plugins.json" : "mods.json") ?? { schema_version: 1, artifacts: {} }),
      );
    }
    changes[`servers/${id}.json`] = jsonText(definition);
    onCreate(changes, id);
  }

  return (
    <Dialog title="新建子服" description="创建新的服务器定义并写入当前草稿" size="sm" onClose={onClose}>
      <div className="space-y-4">
        <Field label="子服 ID" hint="字母、数字、下划线或连字符">
          <Input className="font-mono" autoFocus placeholder="BedWars" value={id} onChange={(event) => setId(event.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="服务端核心">
            <Select value={kind} options={coreOptions} onValueChange={(next) => setKind(next as typeof kind)} />
          </Field>
          <Field label="Minecraft 版本">
            <Input className="font-mono" placeholder="1.21.4" value={version} onChange={(event) => setVersion(event.target.value)} />
          </Field>
        </div>
        {kind !== "velocity" && (
          <SwitchRow
            label={`套用 ${kind === "paper" ? "Paper" : "Fabric"} 小游戏标准套件`}
            description="自动附加通用基础插件/模组与推荐配置"
            checked={standard}
            onCheckedChange={setStandard}
          />
        )}
        {id && !idValid && <Alert tone="danger">子服 ID 无效或已存在</Alert>}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button variant="solid" disabled={!valid} onClick={submit}>
            创建子服
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function DeleteDialog({ id, onClose, onDelete }: { id: string; onClose: () => void; onDelete: () => void }) {
  const [confirm, setConfirm] = useState("");
  return (
    <Dialog title="删除子服" description="此操作将在草稿中标记删除该服务器配置" size="sm" onClose={onClose}>
      <div className="space-y-4">
        <Alert tone="danger">
          即将删除 <code className="font-semibold">servers/{id}.json</code>。请在下方输入完整标识以确认。
        </Alert>
        <Field label={`输入 ${id} 确认`}>
          <Input className="font-mono" autoFocus placeholder={id} value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button variant="destructive" disabled={confirm !== id} onClick={onDelete}>
            确认删除
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
