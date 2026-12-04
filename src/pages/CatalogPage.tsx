import { Fragment, useMemo, useState } from "react";
import { defaultMinecraftVersion, findArtifactKey, findCoreKey, manifestKinds, version } from "../../shared/schema.ts";
import type { Bundle, Manifest, ManifestKind, ResourceFile, ResourcePack, ResourcePacks, ServerDefinition } from "../../shared/schema.ts";
import { packReferenceKey, readPackReference, type PackReference } from "../../shared/resource-pack-references.ts";
import { api, commonError } from "../api.ts";
import PackDropzone from "../components/PackDropzone.tsx";
import ResourceResolverDialog from "../components/ResourceResolverDialog.tsx";
import WorldDropzone from "../components/WorldDropzone.tsx";
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Dialog,
  EmptyState,
  Field,
  Input,
  Select,
  Tabs,
  cn,
} from "../components/ui/index.tsx";
import { ArrowUpCircleIcon, ArrowUpRightIcon, ChevronRightIcon, PackageIcon, PlusIcon, SearchIcon, ServerIcon, TrashIcon } from "../components/ui/icons.tsx";
import type { PageProps } from "../contracts.ts";
import { jsonFile, jsonText } from "../store/draft.ts";
import type { Draft } from "../store/draft.ts";

const segments = [
  { value: "plugins", label: "插件" },
  { value: "mods", label: "模组" },
  { value: "cores", label: "服务端核心" },
  { value: "worlds", label: "地图模板" },
  { value: "resourcepacks", label: "材质包" },
] as const;
type Segment = (typeof segments)[number]["value"];
type Keys = Record<ManifestKind, Manifest>;
type UpgradeInput = { kind: Exclude<ManifestKind, "worlds">; key: string; bundle: Bundle };
type UpgradeResult = Omit<UpgradeInput, "bundle"> & { bundle?: Bundle; reason?: string };
type LegacyPack = PackReference & { label: string; legacy: true };
type CatalogResource = Bundle | ResourcePack | LegacyPack;

export default function CatalogPage({ draft, navigate, canEdit }: PageProps) {
  const [segment, setSegment] = useState<Segment>("plugins");
  const [query, setQuery] = useState("");
  const [upgrade, setUpgrade] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addVersion, setAddVersion] = useState<string>(defaultMinecraftVersion);
  const [addWorldId, setAddWorldId] = useState("");
  const [addPackName, setAddPackName] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const { manifests, packs, references } = useMemo(() => {
    const manifests = Object.fromEntries(
      manifestKinds.map((kind) => [kind, jsonFile<Manifest>(draft.files, `${kind}.json`) ?? { schema_version: 1, artifacts: {} }]),
    ) as Keys;
    const registered = jsonFile<ResourcePacks>(draft.files, "resourcepacks.json")?.packs ?? {};
    const packs: Record<string, ResourcePack | LegacyPack> = { ...registered };
    const registeredByRef = new Map<string, string[]>();
    for (const [key, pack] of Object.entries(registered)) {
      const reference = packReferenceKey(pack);
      const keys = registeredByRef.get(reference);
      if (keys) keys.push(key);
      else registeredByRef.set(reference, [key]);
    }
    const references = new Map<string, string[]>();
    for (const path of Object.keys(draft.files)) {
      const match = /^servers\/([A-Za-z0-9_-]+)\.json$/.exec(path);
      if (!match || match[1] === "external-servers") continue;
      const server = jsonFile<ServerDefinition>(draft.files, path);
      if (!server?.core) continue;
      const add = (kind: Segment, key: string | undefined) => {
        if (!key) return;
        const reference = `${kind}:${key}`;
        let users = references.get(reference);
        if (!users) references.set(reference, (users = []));
        if (users.at(-1) !== match[1]) users.push(match[1]);
      };
      add("cores", findCoreKey(server, manifests.cores));
      for (const kind of ["plugins", "mods"] as const) {
        for (const item of server[kind] ?? []) add(kind, findArtifactKey(item.id, item.version, server.core.minecraft_version, manifests[kind]));
      }
      if (server.world?.mode === "template") add("worlds", server.world.id);
      const pack = readPackReference(server.properties ?? undefined);
      if (!pack) continue;
      const reference = packReferenceKey(pack);
      const registeredKeys = registeredByRef.get(reference);
      if (registeredKeys) {
        for (const key of registeredKeys) add("resourcepacks", key);
      } else {
        const key = `legacy:${reference}`;
        const filename = new URL(pack.url).pathname.split("/").at(-1);
        packs[key] ??= { ...pack, legacy: true, label: filename || match[1] };
        add("resourcepacks", key);
      }
    }
    return { manifests, packs, references };
  }, [draft.files]);

  function remove(key: string) {
    if (segment === "resourcepacks") {
      const file = jsonFile<ResourcePacks>(draft.files, "resourcepacks.json");
      if (!file?.packs[key]) return;
      const next = structuredClone(file);
      delete next.packs[key];
      draft.patch({ "resourcepacks.json": jsonText(next) });
      return;
    }
    const next = structuredClone(manifests[segment]);
    delete next.artifacts[key];
    draft.patch({ [`${segment}.json`]: jsonText(next) });
  }

  const tabOptions = segments.map((item) => ({
    value: item.value,
    label: item.label,
    count: Object.keys(item.value === "resourcepacks" ? packs : manifests[item.value].artifacts).length,
  }));

  const entries: Record<string, CatalogResource> = segment === "resourcepacks" ? packs : manifests[segment].artifacts;
  const label = (key: string, resource: CatalogResource) => "legacy" in resource ? resource.label : key;
  const rows = Object.entries(entries)
    .filter(([key, resource]) => label(key, resource).toLowerCase().includes(query.toLowerCase()))
    .sort(([a, first], [b, second]) => label(a, first).localeCompare(label(b, second)));

  return (
    <section className="grid gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Tabs value={segment} options={tabOptions} onChange={setSegment} />
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="w-full sm:w-56">
          <Input
            aria-label="筛选资源"
            placeholder="筛选"
            value={query}
            icon={<SearchIcon className="size-3.5" />}
            onClear={() => setQuery("")}
            onChange={(event) => setQuery(event.target.value)}
          />
          </div>
          {canEdit && segment !== "cores" && (
            <Button variant="solid" size="md" className="shrink-0" onClick={() => setAdding(true)}>
              <PlusIcon className="size-3.5" />
              <span>添加资源</span>
            </Button>
          )}
          {canEdit && ["plugins", "mods", "cores"].includes(segment) && (
            <Button variant="outline" size="md" className="shrink-0" onClick={() => setUpgrade(true)} title="检查其他 Minecraft 版本的可用发行版">
              <ArrowUpCircleIcon className="size-3.5" />
              <span>版本迁移</span>
            </Button>
          )}
        </div>
      </div>

      {rows.length ? (
        <div className="overflow-auto rounded-xl border border-border bg-card shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/60 text-muted-foreground">
                <th className="px-4 py-3 font-medium">资源</th>
                <th className="px-4 py-3 font-medium">来源</th>
                <th className="px-4 py-3 font-medium">引用</th>
                {canEdit && <th className="w-px px-2 py-3" />}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map(([key, resource]) => {
                const users = references.get(`${segment}:${key}`) ?? [];
                const rowKey = `${segment}:${key}`;
                const isOpen = Boolean(expanded[rowKey]);
                const toggleOpen = () => setExpanded((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }));
                return (
                  <Fragment key={key}>
                    <tr className="align-middle transition-colors hover:bg-accent/40">
                      <td className="px-2.5 py-2 font-mono font-medium text-foreground">
                        {users.length > 0 ? (
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            aria-label={isOpen ? `收起 ${label(key, resource)} 的引用子服` : `展开 ${label(key, resource)} 的引用子服`}
                            onClick={toggleOpen}
                            className="inline-flex items-center gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-accent"
                          >
                            <ChevronRightIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
                            <span>
                              {label(key, resource)}
                              {"legacy" in resource && <span className="mt-0.5 block font-sans text-xs font-normal text-muted-foreground">未登记</span>}
                            </span>
                          </button>
                        ) : (
                          <span className="inline-flex items-center gap-2 px-1.5 py-1">
                            <ChevronRightIcon className="size-3.5 shrink-0 opacity-0" aria-hidden="true" />
                            <span>
                              {label(key, resource)}
                              {"legacy" in resource && <span className="mt-0.5 block font-sans text-xs font-normal text-muted-foreground">未登记</span>}
                            </span>
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <ResourceSources resource={resource} />
                      </td>
                      <td className="px-4 py-3">
                        {users.length ? (
                          <span className="font-mono text-xs text-muted-foreground">{users.length} 个子服</span>
                        ) : (
                          <span className="text-xs text-muted-foreground">未引用</span>
                        )}
                      </td>
                      {canEdit && (
                        <td className="px-2 py-2 text-right">
                          {!users.length && !("legacy" in resource) && (
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`移除 ${key}`}
                              title="从资源库移除"
                              onClick={() => remove(key)}
                            >
                              <TrashIcon className="size-3.5" />
                            </Button>
                          )}
                        </td>
                      )}
                    </tr>
                    {isOpen &&
                      users.map((id) => (
                        <tr key={`${key}:ref:${id}`} className="bg-surface/60 transition-colors hover:bg-accent/40">
                          <td colSpan={canEdit ? 4 : 3} className="py-2 pl-[38px] pr-4">
                            <a
                              className="inline-flex items-center gap-1.5 font-mono text-xs text-foreground no-underline transition-colors hover:text-selected-foreground"
                              href={`/servers?server=${encodeURIComponent(id)}`}
                              onClick={(event) => {
                                if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                                  event.preventDefault();
                                  navigate(`/servers?server=${encodeURIComponent(id)}`);
                                }
                              }}
                            >
                              <ServerIcon className="size-3.5 shrink-0 text-muted-foreground" />
                              <span>{id}</span>
                            </a>
                          </td>
                        </tr>
                      ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          icon={<PackageIcon className="size-5" />}
          title={query ? "无匹配" : "暂无资源"}
        />
      )}

      {canEdit && upgrade && <UpgradeDialog draft={draft} manifests={manifests} onClose={() => setUpgrade(false)} />}

      {canEdit && adding && (segment === "plugins" || segment === "mods") && (
        <CatalogAddArtifactDialog
          kind={segment}
          defaultVersion={addVersion}
          onVersionChange={setAddVersion}
          onAdd={(items, targetVersion) => {
            const next = structuredClone(manifests[segment]);
            for (const item of items) {
              const key = `${item.id}/${targetVersion}`;
              next.artifacts[key] = { files: [item.resource] };
            }
            draft.patch({ [`${segment}.json`]: jsonText(next) });
            setAdding(false);
          }}
          onClose={() => setAdding(false)}
        />
      )}

      {canEdit && adding && segment === "worlds" && (
        <Dialog title="添加地图模板" size="sm" onClose={() => setAdding(false)}>
          <div className="grid gap-4">
            <Field label="地图模板 ID">
              <Input
                placeholder="例如 bingo_lobby"
                className="font-mono"
                value={addWorldId}
                onChange={(event) => setAddWorldId(event.target.value)}
              />
            </Field>
            {/^[A-Za-z0-9_-]+$/.test(addWorldId.trim()) ? (
              <WorldDropzone
                onUpload={(file) => {
                  const worldId = addWorldId.trim();
                  const next = structuredClone(manifests.worlds);
                  next.artifacts[worldId] = { files: [file] };
                  draft.patch({ "worlds.json": jsonText(next) });
                  setAddWorldId("");
                  setAdding(false);
                }}
              />
            ) : (
              <p className="text-xs text-muted-foreground">请先输入有效的地图模板 ID（仅限字母、数字、下划线和连字符）</p>
            )}
          </div>
        </Dialog>
      )}

      {canEdit && adding && segment === "resourcepacks" && (
        <Dialog title="添加材质包" size="sm" onClose={() => setAdding(false)}>
          <div className="grid gap-4">
            <Field label="材质包标识">
              <Input
                placeholder="例如 my_pack"
                className="font-mono"
                value={addPackName}
                onChange={(event) => setAddPackName(event.target.value)}
              />
            </Field>
            {/^[A-Za-z0-9_-]+$/.test(addPackName.trim()) ? (
              <PackDropzone
                packId={addPackName.trim()}
                onUpload={(uploaded) => {
                  const key = addPackName.trim();
                  const file = jsonFile<ResourcePacks>(draft.files, "resourcepacks.json") ?? { schema_version: 1, packs: {} };
                  const next = structuredClone(file);
                  next.packs[key] = uploaded;
                  draft.patch({ "resourcepacks.json": jsonText(next) });
                  setAddPackName("");
                  setAdding(false);
                }}
              />
            ) : (
              <p className="text-xs text-muted-foreground">请先输入有效的材质包标识（仅限字母、数字、下划线和连字符）</p>
            )}
          </div>
        </Dialog>
      )}
    </section>
  );
}

function CatalogAddArtifactDialog({
  kind,
  defaultVersion,
  onVersionChange,
  onAdd,
  onClose,
}: {
  kind: "plugins" | "mods";
  defaultVersion: string;
  onVersionChange: (v: string) => void;
  onAdd: (items: { id: string; resource: ResourceFile }[], targetVersion: string) => void;
  onClose: () => void;
}) {
  const [step, setStep] = useState<"version" | "resolve">("version");
  const [ver, setVer] = useState(defaultVersion);
  if (step === "resolve") {
    return (
      <ResourceResolverDialog
        loader={kind === "mods" ? "fabric" : "paper"}
        gameVersion={ver}
        onAdd={(items) => onAdd(items, ver)}
        onClose={onClose}
      />
    );
  }
  return (
    <Dialog title={kind === "mods" ? "添加模组到资源库" : "添加插件到资源库"} size="sm" onClose={onClose}>
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!version.safeParse(ver.trim()).success) return;
          onVersionChange(ver.trim());
          setStep("resolve");
        }}
      >
        <Field label="适用 Minecraft 版本">
          <Input className="font-mono" value={ver} onChange={(event) => setVer(event.target.value)} placeholder="1.21.11" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="solid" disabled={!version.safeParse(ver.trim()).success}>
            下一步：选择资源
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ResourceSources({ resource }: { resource: CatalogResource }) {
  if ("url" in resource) {
    return (
      <a className="inline-flex items-center gap-1 break-all font-mono text-xs text-foreground hover:underline" href={resource.url} target="_blank" rel="noreferrer">
        <span>{resource.url}</span>
        <ArrowUpRightIcon className="size-3 shrink-0 text-muted-foreground" />
      </a>
    );
  }
  const sourceLabels: Record<string, string> = {
    modrinth: "Modrinth",
    hangar: "Hangar",
    curseforge: "CurseForge",
    spigot: "Spigot",
    paper: "PaperMC",
    fabric: "Fabric",
    url: "外部链接",
    file: "私有存储",
    oss: "私有存储",
  };
  const labels = [
    ...new Set(
      resource.files.map(({ source: delivery, origin: upstream }) => {
        const source = upstream ?? delivery;
        const normalized = source.type.replace(/_latest$/, "");
        return sourceLabels[normalized] ?? normalized;
      }),
    ),
  ];
  return <span className="text-xs text-muted-foreground">{labels.join(" · ") || "—"}</span>;
}

function UpgradeDialog({ draft, manifests, onClose }: { draft: Draft; manifests: Keys; onClose: () => void }) {
  const versions = [...new Set([defaultMinecraftVersion, ...Object.keys(manifests.cores.artifacts).map((key) => key.split("/")[1]).filter(Boolean)])]
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  const [source, setSource] = useState<string>(defaultMinecraftVersion);
  const [target, setTarget] = useState<string>(defaultMinecraftVersion);
  const [results, setResults] = useState<UpgradeResult[]>();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const valid = target !== source && version.safeParse(target).success;

  async function check() {
    if (!valid || busy) return;
    setBusy(true);
    setError("");
    setResults(undefined);
    setSelected([]);
    try {
      const items = (["plugins", "mods", "cores"] as const).flatMap((kind) =>
        Object.entries(manifests[kind].artifacts)
          .filter(([key]) => key.endsWith(`/${source}`))
          .map(([key, bundle]) => ({ kind, key, bundle })),
      );
      const result: UpgradeResult[] = [];
      for (let i = 0; i < items.length; i += 12) {
        const response = await api<{ items: UpgradeResult[] }>("/api/resolver/upgrade", { targetVersion: target, items: items.slice(i, i + 12) });
        result.push(...response.items.filter((entry) => !manifests[entry.kind].artifacts[entry.key]));
      }
      setResults(result);
      setSelected(result.filter((item) => item.bundle && !item.reason).map((item) => `${item.kind}:${item.key}`));
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy(false);
    }
  }

  function stage() {
    const next: Partial<Keys> = {};
    for (const entry of results ?? []) {
      if (!entry.bundle || entry.reason || !selected.includes(`${entry.kind}:${entry.key}`)) continue;
      const manifest = (next[entry.kind] ??= structuredClone(manifests[entry.kind]));
      manifest.artifacts[entry.key] = entry.bundle;
    }
    draft.patch(Object.fromEntries(Object.entries(next).map(([kind, data]) => [`${kind}.json`, jsonText(data)])));
    onClose();
  }

  return (
    <Dialog title="版本迁移" size="lg" onClose={onClose}>
      <div className="grid gap-5">
        <form
          noValidate
          className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]"
          onSubmit={(event) => {
            event.preventDefault();
            void check();
          }}
        >
          <Field label="现有版本">
            <Select
              className="font-mono"
              value={source}
              disabled={busy}
              options={versions.map((value) => ({ value, label: value }))}
              onValueChange={(next) => {
                setSource(next);
                setResults(undefined);
              }}
            />
          </Field>
          <Field label="目标版本">
            <Input
              className="font-mono"
              placeholder={defaultMinecraftVersion}
              value={target}
              onChange={(event) => {
                setTarget(event.target.value);
                setResults(undefined);
              }}
              disabled={busy}
            />
          </Field>
          <Button type="submit" variant="solid" disabled={busy || !valid}>
            {busy ? "检查中…" : "检查"}
          </Button>
        </form>

        {error && <Alert tone="danger">{error}</Alert>}

        {results && (
          <>
            {results.length > 0 ? (
              <div className="max-h-80 divide-y divide-border overflow-auto rounded-lg border border-border">
                {results.map((item) => {
                  const id = `${item.kind}:${item.key}`;
                  const disabled = Boolean(item.reason || !item.bundle);
                  return (
                    <div key={id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                      <Checkbox
                        disabled={disabled}
                        checked={selected.includes(id)}
                        onCheckedChange={(checked) => setSelected((old) => (checked ? [...old, id] : old.filter((value) => value !== id)))}
                        label={<code className="text-xs font-medium">{item.key}</code>}
                        description={item.reason}
                      />
                      <Badge tone={disabled ? "neutral" : "positive"}>{item.kind}</Badge>
                    </div>
                  );
                })}
              </div>
            ) : (
              <Alert tone="neutral">目标版本的资源均已存在</Alert>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={onClose}>
                取消
              </Button>
              <Button variant="solid" disabled={!selected.length} onClick={stage}>
                加入草稿（{selected.length}）
              </Button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
