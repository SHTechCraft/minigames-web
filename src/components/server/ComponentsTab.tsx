import { useMemo, useState } from "react";
import type { Manifest, ServerDefinition } from "../../../shared/schema.ts";
import { findArtifactKey } from "../../../shared/schema.ts";
import { jsonFile, type Draft } from "../../store/draft.ts";
import { Badge, Button, Card, CardHeader, Checkbox, Dialog, EmptyState, Input, Select } from "../ui/index.tsx";
import { PackageIcon, PlusIcon, SearchIcon, TrashIcon } from "../ui/icons.tsx";

export default function ComponentsTab({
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
                    <td className="px-3.5 py-2.5 font-mono text-muted-foreground">
                      {files.map((file) => (file.origin?.type ?? (file.source.type === "file" ? "发布快照" : file.source.type)).replace(/_latest$/, "")).join(" · ") || "—"}
                    </td>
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
