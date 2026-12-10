import { useMemo } from "react";
import type { Manifest, ResourceFile, ResourcePack, ResourcePacks, ServerDefinition } from "../../../shared/schema.ts";
import { findRegisteredPack, readPackReference } from "../../../shared/resource-pack-references.ts";
import { jsonFile, jsonText, type Draft } from "../../store/draft.ts";
import { Alert, Card, CardHeader, Field, Input, Select, SwitchRow, Textarea, formatBytes } from "../ui/index.tsx";
import PackDropzone from "../PackDropzone.tsx";
import WorldDropzone from "../WorldDropzone.tsx";
import { fromLines, lines } from "./helpers.ts";

const worldModeOptions = [
  { value: "generated", label: "自动生成" },
  { value: "template", label: "地图模板" },
  { value: "persistent", label: "持久世界" },
];

export default function WorldTab({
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
      for (const key of ["resource-pack", "resource-pack-sha1", "resource-pack-id", "require-resource-pack", "resource-pack-prompt"]) {
        delete properties[key];
      }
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

  const packOptions = useMemo(
    () => [
      ...(unregistered ? [{ value: "__existing", label: "外部链接（未登记）" }] : []),
      { value: "", label: "无" },
      ...Object.keys(packs.packs).sort().map((key) => ({ value: key, label: key })),
    ],
    [packs.packs, unregistered],
  );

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
