import { createTwoFilesPatch } from "diff";
import { useMemo, useState } from "react";
import type { MergeConflict } from "../../shared/merge.ts";
import { Alert, Badge, Button, Dialog, Diff, Textarea, cn } from "./ui/index.tsx";
import { CheckCircleIcon, FileCodeIcon, GitMergeIcon } from "./ui/icons.tsx";

function hasConflictMarkers(text: string | null): boolean {
  if (text === null) return false;
  return /^(<{7}|={7}|>{7})/m.test(text);
}

export default function ConflictResolverDialog({
  title = "解决合并冲突",
  description,
  conflicts,
  confirmLabel = "确认合并",
  busy = false,
  error = "",
  onCancel,
  onConfirm,
}: {
  title?: string;
  description?: string;
  conflicts: MergeConflict[];
  confirmLabel?: string;
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: (resolutions: Record<string, string | null>) => void | Promise<void>;
}) {
  const [selectedPath, setSelectedPath] = useState(conflicts[0]?.path ?? "");
  const [drafts, setDrafts] = useState<Record<string, string | null>>(() =>
    Object.fromEntries(conflicts.map((c) => [c.path, c.merged ?? c.incoming ?? c.current ?? ""])),
  );
  const [resolvedPaths, setResolvedPaths] = useState<Record<string, boolean>>({});
  const [viewMode, setViewMode] = useState<"edit" | "diff">("edit");

  const active = conflicts.find((c) => c.path === selectedPath) ?? conflicts[0];
  const activeValue = active ? drafts[active.path] ?? null : null;
  const activeHasMarkers = hasConflictMarkers(activeValue);

  const unresolvedCount = useMemo(
    () =>
      conflicts.filter((c) => {
        const val = drafts[c.path] ?? null;
        return !resolvedPaths[c.path] || hasConflictMarkers(val);
      }).length,
    [conflicts, drafts, resolvedPaths],
  );

  const patch = useMemo(() => {
    if (!active) return "";
    return createTwoFilesPatch(
      `当前线上/${active.path}`,
      `解决后/${active.path}`,
      active.current ?? "",
      activeValue ?? "",
      undefined,
      undefined,
      { context: 3 },
    );
  }, [active, activeValue]);

  const setResolution = (path: string, value: string | null, markResolved = true) => {
    setDrafts((prev) => ({ ...prev, [path]: value }));
    if (markResolved && !hasConflictMarkers(value)) {
      setResolvedPaths((prev) => ({ ...prev, [path]: true }));
    } else if (hasConflictMarkers(value)) {
      setResolvedPaths((prev) => ({ ...prev, [path]: false }));
    }
  };

  return (
    <Dialog
      title={title}
      description={description ?? `共 ${conflicts.length} 个冲突文件，解决全部冲突后可继续合并`}
      size="lg"
      onClose={() => {
        if (!busy) onCancel();
      }}
    >
      <div className="grid min-w-0 gap-4">
        {error && <Alert tone="danger" className="min-w-0 break-all">{error}</Alert>}

        <div className="grid min-h-[26rem] gap-4 lg:grid-cols-[220px_minmax(0,1fr)]">
          <div className="flex flex-col gap-1 overflow-auto rounded-lg border border-border bg-surface/60 p-2">
            <div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
              冲突文件（{conflicts.length - unresolvedCount}/{conflicts.length} 已解决）
            </div>
            {conflicts.map((item) => {
              const isSelected = active?.path === item.path;
              const isResolved = Boolean(resolvedPaths[item.path]) && !hasConflictMarkers(drafts[item.path] ?? null);
              return (
                <button
                  key={item.path}
                  type="button"
                  onClick={() => setSelectedPath(item.path)}
                  className={cn(
                    "flex items-center gap-2 rounded-md border px-2.5 py-2 text-left font-mono text-xs transition-colors",
                    isSelected
                      ? "border-selected-border bg-selected font-medium text-selected-foreground"
                      : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  {isResolved ? (
                    <CheckCircleIcon className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <FileCodeIcon className="size-3.5 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate" title={item.path}>
                    {item.path}
                  </span>
                </button>
              );
            })}
          </div>

          {active && (
            <div className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface/50 px-3 py-2">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="break-all font-mono text-xs font-semibold text-foreground">{active.path}</div>
                  <div className="break-all text-[11px] text-muted-foreground">{active.reason}</div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setResolution(active.path, active.current, true)}
                  >
                    {active.current === null ? "采用线上（删除）" : "采用当前线上"}
                  </Button>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => setResolution(active.path, active.incoming, true)}
                  >
                    {active.incoming === null ? "采用变更（删除）" : "采用待合并版本"}
                  </Button>
                  {active.merged !== null && (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => setResolution(active.path, active.merged, false)}
                    >
                      重置冲突稿
                    </Button>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex rounded-md bg-muted p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode("edit")}
                    className={cn(
                      "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                      viewMode === "edit" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    编辑结果
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode("diff")}
                    className={cn(
                      "rounded px-2.5 py-1 text-xs font-medium transition-colors",
                      viewMode === "diff" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    与线上对比
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {activeHasMarkers ? (
                    <Badge tone="warning">仍含冲突标记</Badge>
                  ) : resolvedPaths[active.path] ? (
                    <Badge tone="positive">已标记解决</Badge>
                  ) : (
                    <Button
                      size="xs"
                      variant="solid"
                      onClick={() => setResolvedPaths((prev) => ({ ...prev, [active.path]: true }))}
                    >
                      标记此文件已解决
                    </Button>
                  )}
                </div>
              </div>

              {viewMode === "edit" ? (
                activeValue === null ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-surface/40 p-6 text-center">
                    <p className="text-xs text-muted-foreground">当前选择：删除文件 <code className="text-foreground">{active.path}</code></p>
                    <Button size="xs" variant="outline" onClick={() => setResolution(active.path, active.incoming ?? active.current ?? "", false)}>
                      改为保留文本内容
                    </Button>
                  </div>
                ) : (
                  <Textarea
                    value={activeValue}
                    onChange={(event) => {
                      const next = event.target.value;
                      setDrafts((prev) => ({ ...prev, [active.path]: next }));
                      if (hasConflictMarkers(next)) {
                        setResolvedPaths((prev) => ({ ...prev, [active.path]: false }));
                      }
                    }}
                    spellCheck={false}
                    className="min-h-[18rem] flex-1 font-mono text-xs leading-relaxed"
                  />
                )
              ) : (
                <div className="max-h-[19rem] flex-1 overflow-auto rounded-lg border border-border">
                  <Diff patch={patch} />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <span className="text-xs text-muted-foreground">
            {unresolvedCount > 0 ? `还有 ${unresolvedCount} 个冲突文件待确认` : "所有冲突均已解决"}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" disabled={busy} onClick={onCancel}>
              取消
            </Button>
            <Button
              variant="solid"
              disabled={busy || unresolvedCount > 0}
              onClick={() => void onConfirm(drafts)}
            >
              <GitMergeIcon className="size-3.5" />
              <span>{busy ? "处理中…" : confirmLabel}</span>
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
