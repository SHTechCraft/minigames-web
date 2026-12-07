import { createTwoFilesPatch } from "diff";
import { useMemo, useState } from "react";
import { Badge, Diff, cn } from "./ui/index.tsx";

type FieldChange = {
  section: string;
  label: string;
  kind: "added" | "removed" | "changed";
  before?: string;
  after?: string;
};

type ListChange = {
  section: string;
  items: { kind: "added" | "removed" | "changed"; label: string; detail?: string }[];
};

function tryParseJson(text: string | null | undefined): Record<string, unknown> | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function fmt(value: unknown): string {
  if (value === undefined || value === null) return "未设置";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (typeof value === "number" || typeof value === "string") return String(value);
  if (Array.isArray(value)) return value.length ? value.map((v) => fmt(v)).join("、") : "空";
  return JSON.stringify(value);
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function diffServerJson(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined) {
  const fields: FieldChange[] = [];
  const lists: ListChange[] = [];

  const check = (section: string, label: string, b: unknown, a: unknown) => {
    if (same(b, a)) return;
    if (b === undefined && a !== undefined) fields.push({ section, label, kind: "added", after: fmt(a) });
    else if (b !== undefined && a === undefined) fields.push({ section, label, kind: "removed", before: fmt(b) });
    else fields.push({ section, label, kind: "changed", before: fmt(b), after: fmt(a) });
  };

  const bCore = (before?.core ?? {}) as Record<string, unknown>;
  const aCore = (after?.core ?? {}) as Record<string, unknown>;
  check("运行核心", "核心类型", bCore.kind, aCore.kind);
  check("运行核心", "Minecraft 版本", bCore.minecraft_version, aCore.minecraft_version);
  check("运行核心", "Java 版本", bCore.java, aCore.java);
  check("运行核心", "核心 JAR", bCore.jar, aCore.jar);

  const bMem = (before?.memory ?? {}) as Record<string, unknown>;
  const aMem = (after?.memory ?? {}) as Record<string, unknown>;
  check("资源与生命周期", "初始内存 (MiB)", bMem.initial_mib, aMem.initial_mib);
  check("资源与生命周期", "最大内存 (MiB)", bMem.maximum_mib, aMem.maximum_mib);
  check("资源与生命周期", "开机自启动", before?.autostart, after?.autostart);
  check("资源与生命周期", "空闲超时 (秒)", before?.idle_timeout_seconds, after?.idle_timeout_seconds);
  check("资源与生命周期", "重启延迟 (秒)", before?.restart_delay_seconds, after?.restart_delay_seconds);
  check("资源与生命周期", "启动超时 (秒)", before?.startup_timeout_seconds, after?.startup_timeout_seconds);
  check("资源与生命周期", "每日重启", before?.daily_restart, after?.daily_restart);
  check("资源与生命周期", "JVM 参数", before?.jvm_args, after?.jvm_args);

  // World
  const bWorld = (before?.world ?? {}) as Record<string, unknown>;
  const aWorld = (after?.world ?? {}) as Record<string, unknown>;
  check("地图", "地图模式", bWorld.mode, aWorld.mode);
  check("地图", "地图模板 / 存档 ID", bWorld.id, aWorld.id);

  // Plugins & Mods
  for (const [key, title] of [
    ["plugins", "插件"],
    ["mods", "模组"],
  ] as const) {
    const bArr = (Array.isArray(before?.[key]) ? before[key] : []) as { id: string; version?: string }[];
    const aArr = (Array.isArray(after?.[key]) ? after[key] : []) as { id: string; version?: string }[];
    const bMap = new Map(bArr.map((item) => [item.id, item.version ?? "跟随核心"]));
    const aMap = new Map(aArr.map((item) => [item.id, item.version ?? "跟随核心"]));
    const items: ListChange["items"] = [];
    for (const [id, ver] of aMap) {
      if (!bMap.has(id)) items.push({ kind: "added", label: id, detail: ver });
      else if (bMap.get(id) !== ver) items.push({ kind: "changed", label: id, detail: `${bMap.get(id)} → ${ver}` });
    }
    for (const [id, ver] of bMap) {
      if (!aMap.has(id)) items.push({ kind: "removed", label: id, detail: ver });
    }
    if (items.length) lists.push({ section: title, items });
  }

  // GameVoting / Lobby
  const bGv = (before?.gamevoting ?? {}) as Record<string, unknown>;
  const aGv = (after?.gamevoting ?? {}) as Record<string, unknown>;
  const gvLabels: Record<string, string> = {
    id: "游戏 ID",
    name: "大厅展示名称",
    material: "图标材质",
    min_players: "最少人数",
    max_players: "最多人数",
    min_version: "最低版本",
    max_version: "最高版本",
    order: "排序权重",
    solo: "单人 / 独立模式",
    solo_mode: "Solo 模式",
    solo_startup: "Solo 启动方式",
    solo_max_players: "Solo 最大人数",
    solo_retention_days: "存档保留时长",
    permission: "进入权限",
    description: "简介",
    rules: "规则",
  };
  for (const k of new Set([...Object.keys(bGv), ...Object.keys(aGv)])) {
    const fmt = (v: unknown) => (k === "solo_retention_days" && v === 0 ? "永久" : v);
    check("大厅与游戏配置", gvLabels[k] ?? k, fmt(bGv[k]), fmt(aGv[k]));
  }

  // Properties
  const bProps = (before?.properties ?? {}) as Record<string, unknown>;
  const aProps = (after?.properties ?? {}) as Record<string, unknown>;
  for (const k of [...new Set([...Object.keys(bProps), ...Object.keys(aProps)])].sort()) {
    check("server.properties", k, bProps[k], aProps[k]);
  }

  // render_files
  const bRender = new Set((Array.isArray(before?.render_files) ? before.render_files : []) as string[]);
  const aRender = new Set((Array.isArray(after?.render_files) ? after.render_files : []) as string[]);
  const renderItems: ListChange["items"] = [];
  for (const f of aRender) if (!bRender.has(f)) renderItems.push({ kind: "added", label: f });
  for (const f of bRender) if (!aRender.has(f)) renderItems.push({ kind: "removed", label: f });
  if (renderItems.length) lists.push({ section: "变量渲染文件", items: renderItems });

  // environment
  const bEnv = (before?.environment ?? {}) as Record<string, unknown>;
  const aEnv = (after?.environment ?? {}) as Record<string, unknown>;
  for (const k of [...new Set([...Object.keys(bEnv), ...Object.keys(aEnv)])].sort()) {
    check("环境变量", k, bEnv[k], aEnv[k]);
  }

  return { fields, lists };
}

function diffExternalServersJson(before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined) {
  const fields: FieldChange[] = [];
  const allIds = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])].sort();
  for (const id of allIds) {
    const b = before?.[id] as Record<string, unknown> | undefined;
    const a = after?.[id] as Record<string, unknown> | undefined;
    if (!b && a) {
      const gv = (a.gamevoting ?? {}) as Record<string, unknown>;
      fields.push({ section: `新增外服 · ${id}`, label: "地址", kind: "added", after: fmt(a.address) });
      fields.push({ section: `新增外服 · ${id}`, label: "版本", kind: "added", after: fmt(a.minecraft_version) });
      fields.push({ section: `新增外服 · ${id}`, label: "大厅名称", kind: "added", after: fmt(gv.name) });
    } else if (b && !a) {
      fields.push({ section: `删除外服 · ${id}`, label: "地址", kind: "removed", before: fmt(b.address) });
    } else if (b && a) {
      const check = (label: string, bv: unknown, av: unknown) => {
        if (!same(bv, av)) fields.push({ section: `外服 · ${id}`, label, kind: "changed", before: fmt(bv), after: fmt(av) });
      };
      check("服务器地址", b.address, a.address);
      check("Minecraft 版本", b.minecraft_version, a.minecraft_version);
      const bgv = (b.gamevoting ?? {}) as Record<string, unknown>;
      const agv = (a.gamevoting ?? {}) as Record<string, unknown>;
      check("大厅展示名称", bgv.name, agv.name);
      check("图标材质", bgv.material, agv.material);
      check("菜单排序", bgv.order, agv.order);
      check("大厅描述", bgv.description, agv.description);
    }
  }
  return { fields, lists: [] as ListChange[] };
}

function describeBundle(bundle: unknown): string {
  const files = (bundle as { files?: { target: string; source?: { type?: string; project?: string } }[] })?.files ?? [];
  return files
    .map((f) => {
      const src = f.source?.type === "file" || f.source?.type === "oss" ? "私有存储" : (f.source?.type ?? "");
      return src ? `${f.target} (${src})` : f.target;
    })
    .join("、") || "已配置";
}

function diffCatalogJson(path: string, before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined) {
  const isPacks = path === "resourcepacks.json";
  const bMap = ((isPacks ? before?.packs : before?.artifacts) ?? {}) as Record<string, unknown>;
  const aMap = ((isPacks ? after?.packs : after?.artifacts) ?? {}) as Record<string, unknown>;
  const items: ListChange["items"] = [];
  for (const key of [...new Set([...Object.keys(bMap), ...Object.keys(aMap)])].sort()) {
    const b = bMap[key];
    const a = aMap[key];
    if (same(b, a)) continue;
    if (!b && a) {
      items.push({ kind: "added", label: key, detail: isPacks ? String((a as { url?: string }).url ?? "已上传") : describeBundle(a) });
    } else if (b && !a) {
      items.push({ kind: "removed", label: key });
    } else {
      items.push({ kind: "changed", label: key, detail: isPacks ? "更新材质包链接/文件" : describeBundle(a) });
    }
  }
  const titleMap: Record<string, string> = {
    "plugins.json": "插件资源库",
    "mods.json": "模组资源库",
    "cores.json": "服务端核心库",
    "worlds.json": "地图模板库",
    "resourcepacks.json": "材质包库",
  };
  return { fields: [] as FieldChange[], lists: items.length ? [{ section: titleMap[path] ?? path, items }] : [] };
}

export function canVisualizePath(path: string): boolean {
  return (
    path.startsWith("servers/") && path.endsWith(".json")
  ) || ["plugins.json", "mods.json", "cores.json", "worlds.json", "resourcepacks.json"].includes(path);
}

export default function VisualDiff({
  path,
  before,
  after,
}: {
  path: string;
  before: string | null;
  after: string | null;
}) {
  const visualSupported = canVisualizePath(path);
  const [mode, setMode] = useState<"visual" | "raw">(visualSupported ? "visual" : "raw");

  const structured = useMemo(() => {
    if (!visualSupported) return null;
    const bObj = tryParseJson(before);
    const aObj = tryParseJson(after);
    if ((before && !bObj) || (after && !aObj)) return null;
    if (path === "servers/external-servers.json") return diffExternalServersJson(bObj, aObj);
    if (path.startsWith("servers/")) return diffServerJson(bObj, aObj);
    return diffCatalogJson(path, bObj, aObj);
  }, [after, before, path, visualSupported]);

  const hasVisualItems = Boolean(structured && (structured.fields.length > 0 || structured.lists.length > 0));

  const patch = useMemo(
    () =>
      createTwoFilesPatch(
        before === null ? "/dev/null" : `a/${path}`,
        after === null ? "/dev/null" : `b/${path}`,
        before ?? "",
        after ?? "",
        undefined,
        undefined,
        { context: 3 },
      ),
    [after, before, path],
  );

  // Group fields by section
  const groupedFields = useMemo(() => {
    if (!structured) return [];
    const map = new Map<string, FieldChange[]>();
    for (const item of structured.fields) {
      const list = map.get(item.section) ?? [];
      list.push(item);
      map.set(item.section, list);
    }
    return [...map.entries()];
  }, [structured]);

  if (!visualSupported || !hasVisualItems) {
    return <Diff patch={patch} />;
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          {before === null ? "新建配置" : after === null ? "删除配置" : "配置改动摘要"}
        </span>
        <div className="inline-flex rounded-md bg-muted p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setMode("visual")}
            className={cn(
              "rounded px-2 py-0.5 font-medium transition-colors",
              mode === "visual" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            可视化
          </button>
          <button
            type="button"
            onClick={() => setMode("raw")}
            className={cn(
              "rounded px-2 py-0.5 font-medium transition-colors",
              mode === "raw" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
            )}
          >
            源码
          </button>
        </div>
      </div>

      {mode === "raw" ? (
        <Diff patch={patch} />
      ) : (
        <div className="space-y-3">
          {groupedFields.map(([section, items]) => (
            <div key={section} className="overflow-hidden rounded-lg border border-border bg-surface/40">
              <div className="border-b border-border bg-muted/40 px-3 py-1.5 text-[11px] font-semibold text-muted-foreground">
                {section}
              </div>
              <div className="divide-y divide-border">
                {items.map((item, idx) => (
                  <div key={`${item.label}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <span className="font-medium text-foreground">{item.label}</span>
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-xs">
                      {item.kind === "added" && (
                        <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                          + {item.after}
                        </span>
                      )}
                      {item.kind === "removed" && (
                        <span className="rounded bg-red-50 px-1.5 py-0.5 text-red-700 line-through dark:bg-red-950/60 dark:text-red-300">
                          {item.before}
                        </span>
                      )}
                      {item.kind === "changed" && (
                        <>
                          <span className="rounded bg-red-50 px-1.5 py-0.5 text-red-700 line-through dark:bg-red-950/60 dark:text-red-300">
                            {item.before}
                          </span>
                          <span className="text-muted-foreground">→</span>
                          <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                            {item.after}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}

          {structured?.lists.map((group) => (
            <div key={group.section} className="overflow-hidden rounded-lg border border-border bg-surface/40">
              <div className="border-b border-border bg-muted/40 px-3 py-1.5 text-[11px] font-semibold text-muted-foreground">
                {group.section}
              </div>
              <div className="divide-y divide-border">
                {group.items.map((item, idx) => (
                  <div key={`${item.label}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="flex items-center gap-2">
                      <Badge tone={item.kind === "added" ? "positive" : item.kind === "removed" ? "danger" : "warning"}>
                        {item.kind === "added" ? "新增" : item.kind === "removed" ? "移除" : "更新"}
                      </Badge>
                      <span className="font-mono font-medium text-foreground">{item.label}</span>
                    </div>
                    {item.detail && <span className="font-mono text-[11px] text-muted-foreground">{item.detail}</span>}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
