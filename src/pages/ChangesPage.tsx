import { useEffect, useState } from "react";
import type { MergeConflict } from "../../shared/merge.ts";
import { nextReleaseVersion, type ReleaseBump } from "../../shared/release-version";
import { api, commonError, useApi } from "../api";
import ConflictResolverDialog from "../components/ConflictResolverDialog.tsx";
import { TelemetryBadge } from "../components/RuntimeLogs";
import VisualDiff from "../components/VisualDiff.tsx";
import { Alert, Badge, Button, Card, Checkbox, Dialog, EmptyState, Select, cn, formatTime } from "../components/ui/index.tsx";
import { ChevronRightIcon, FileCodeIcon, GitMergeIcon, GitPullRequestIcon, LoaderIcon } from "../components/ui/icons.tsx";
import type { PageProps } from "../contracts";

type Change = {
  id: string;
  number: number;
  title: string;
  state: "pending" | "approved" | "closed";
  submittedBy: string;
  submittedByName?: string | null;
  mine?: boolean;
  createdAt: string;
  version: string | null;
};
type Detail = Change & {
  files: { path: string; readable: boolean }[];
  canApprove: boolean;
  canClose: boolean;
  baseId: string | null;
  baseVersion: string | null;
};
type FileDiff = { before: string | null; after: string | null };
type Prod = {
  target_version: string | null;
  applied_version: string | null;
  target_revision: string | null;
  applied_revision: string | null;
  telemetry?: {
    captured_at: string;
    revision: string | null;
    player_count: number;
    servers: { server_id: string; state: string }[];
    update: { phase: string; completed?: number; total?: number } | null;
    stale: boolean;
  };
};
type MergePreview = {
  targetBaseRevision: string;
  targetBaseVersion: string | null;
  changes: { id: string; number: number; title: string; submittedBy: string; baseVersion: string | null }[];
  files: string[];
  conflicts: MergeConflict[];
  canMerge: boolean;
  selfOnlyError: string | null;
};
type Confirm = { title: string; action: "close" | "rollback"; body: unknown; path: string };

const phaseLabels: Record<string, string> = {
  queued: "排队中",
  running: "更新中",
  waiting: "等待玩家离开",
  complete: "已完成",
  partial: "部分完成",
  failed: "失败",
};
const stateLabels: Record<Change["state"], string> = { pending: "待审批", approved: "已合并", closed: "已关闭" };
const submitter = (change: Change) => change.submittedByName ?? (change.submittedBy.length > 16 ? change.submittedBy.slice(0, 8) + "…" : change.submittedBy);

export default function ChangesPage({
  revision,
  navigate,
  canEdit,
  canApprove,
  search,
  refresh,
}: Omit<PageProps, "draft"> & { revision?: string; refresh?: () => void }) {
  const list = useApi<{ changes: Change[] }>("/api/changes");
  const prod = useApi<Prod>("/api/runtime/prod/status", 10000);
  const changes = list.data?.changes;
  const requested = search.get("change") || undefined;
  const selected = requested ?? changes?.[0]?.id;
  const [detail, setDetail] = useState<Detail>();
  const [detailGeneration, setDetailGeneration] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>();
  const [bump, setBump] = useState<ReleaseBump>("patch");

  // 多选合并状态
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [mergePreview, setMergePreview] = useState<{ ids: string[]; bump: ReleaseBump; preview: MergePreview }>();
  const [mergeError, setMergeError] = useState("");

  useEffect(() => {
    setBump("patch");
  }, [selected]);

  // 清除已不在待审批列表中的勾选
  useEffect(() => {
    if (!changes) return;
    const pendingSet = new Set(changes.filter((c) => c.state === "pending").map((c) => c.id));
    setCheckedIds((prev) => prev.filter((id) => pendingSet.has(id)));
  }, [changes]);

  useEffect(() => {
    if (!selected) {
      setDetail(undefined);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api<Detail>(`/api/changes/${encodeURIComponent(selected)}`, undefined, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setDetail(value);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) {
          setDetail(undefined);
          setError(commonError(cause));
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [selected, detailGeneration]);

  async function execute({ action, path, body }: Confirm) {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ id?: string }>(path, body);
      list.reload();
      if (action === "rollback" && result.id) navigate(`/changes?change=${result.id}`);
      else setDetailGeneration((value) => value + 1);
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy(false);
      setConfirm(undefined);
    }
  }

  async function startMergeFlow(ids: string[], targetBump: ReleaseBump) {
    setBusy(true);
    setError("");
    setMergeError("");
    try {
      const preview = await api<MergePreview>("/api/changes/merge-preview", { ids });
      setMergePreview({ ids, bump: targetBump, preview });
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function commitMerge(resolutions?: Record<string, string | null>) {
    if (!mergePreview) return;
    setBusy(true);
    setMergeError("");
    try {
      const result = await api<{ ok: true; id?: string; version?: string }>("/api/changes/merge", {
        ids: mergePreview.ids,
        bump: mergePreview.bump,
        resolutions,
      });
      setMergePreview(undefined);
      setCheckedIds([]);
      list.reload();
      prod.reload();
      refresh?.();
      if (result.id) navigate(`/changes?change=${result.id}`);
      else setDetailGeneration((value) => value + 1);
    } catch (cause) {
      setMergeError(commonError(cause));
    } finally {
      setBusy(false);
    }
  }

  const status = prod.data;
  const telemetry = status?.telemetry;
  const target = status?.target_version;
  const targetRevision = status?.target_revision;
  const phase = telemetry?.update?.phase;
  const runningUpdate = phase === "queued" || phase === "running" || phase === "waiting";
  const outdated = !!targetRevision && targetRevision !== status?.applied_revision;
  const progress = telemetry?.update?.total ? `${telemetry.update.completed ?? 0}/${telemetry.update.total}` : "";
  const shown = detail && detail.id === selected ? detail : undefined;

  const toggleChecked = (id: string, checked: boolean) => {
    setCheckedIds((prev) => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((item) => item !== id)));
  };

  const nextBatchVersion = (b: ReleaseBump) => nextReleaseVersion(target ?? null, b);

  return (
    <div className="space-y-5">
      <Card className="flex flex-wrap items-center justify-between gap-3 py-3.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          <span className="inline-flex items-center gap-2 text-sm font-semibold">
            <span className={cn("size-2 rounded-full", telemetry && !telemetry.stale ? "bg-emerald-500" : "border border-muted-foreground")} />
            生产服
          </span>
          {prod.loading ? (
            <LoaderIcon className="size-3.5 text-muted-foreground" />
          ) : (
            <>
              <span className="text-muted-foreground">
                {telemetry?.stale ? "上次运行" : "运行"} <code className="text-foreground">{status?.applied_version ? `v${status.applied_version}` : "—"}</code>
              </span>
              <span className="text-muted-foreground">
                目标 <code className="text-foreground">{target ? `v${target}` : "—"}</code>
                {telemetry && !telemetry.stale && outdated && !runningUpdate && <span className="ml-1.5">（待更新）</span>}
              </span>
              {telemetry ? (
                <>
                  <span className="text-muted-foreground">
                    {telemetry.stale ? "上次在线" : "在线"} <code className="text-foreground">{telemetry.player_count}</code>
                  </span>
                  <TelemetryBadge value={telemetry.captured_at} stale={telemetry.stale} />
                  {phase && phase !== "none" && (
                    <Badge tone={telemetry.stale || phase === "complete" ? "neutral" : phase === "failed" || phase === "partial" ? "danger" : "warning"}>
                      {runningUpdate && !telemetry.stale && <LoaderIcon className="size-3" />}
                      {telemetry.stale && "上次："}
                      {phaseLabels[phase] ?? phase}
                      {runningUpdate && progress && ` ${progress}`}
                    </Badge>
                  )}
                </>
              ) : (
                <span className="text-muted-foreground">无上报</span>
              )}
            </>
          )}
        </div>

        {canApprove && checkedIds.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-selected-foreground">已选 {checkedIds.length} 条待审批</span>
            <div className="w-32">
              <Select
                aria-label="合并目标版本号"
                className="h-8 font-mono text-xs"
                value={bump}
                options={[
                  { value: "patch", label: `v${nextBatchVersion("patch")}` },
                  { value: "minor", label: `v${nextBatchVersion("minor")}` },
                  { value: "major", label: `v${nextBatchVersion("major")}` },
                ]}
                onValueChange={(value) => setBump(value as ReleaseBump)}
              />
            </div>
            <Button size="xs" variant="solid" disabled={busy} onClick={() => void startMergeFlow(checkedIds, bump)}>
              <GitMergeIcon className="size-3.5" />
              <span>合并发布</span>
            </Button>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => setCheckedIds([])}>
              取消选择
            </Button>
          </div>
        )}
      </Card>

      {error && !confirm && !mergePreview && <Alert tone="danger">{error}</Alert>}

      <div className="grid items-start gap-6 xl:grid-cols-[308px_minmax(0,1fr)]">
        <nav aria-label="变更列表" className="min-w-0 space-y-1 xl:sticky xl:top-20 xl:max-h-[calc(100dvh-7rem)] xl:overflow-auto">
          {list.loading && (
            <div role="status" className="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground">
              <LoaderIcon className="size-3.5" />
            </div>
          )}
          {list.error && <Alert tone="danger">{list.error}</Alert>}
          {changes?.map((change) => {
            const active = selected === change.id;
            const isPending = change.state === "pending";
            const checked = checkedIds.includes(change.id);
            return (
              <div
                key={change.id}
                className={cn(
                  "flex items-start gap-2 rounded-lg border px-2.5 py-2.5 transition-colors",
                  active
                    ? "border-selected-border bg-selected text-selected-foreground"
                    : "border-transparent hover:bg-accent/60",
                )}
              >
                {canApprove && isPending && (
                  <div className="pt-0.5">
                    <Checkbox
                      aria-label={`选择 #${change.number}`}
                      checked={checked}
                      onCheckedChange={(value) => toggleChecked(change.id, value)}
                    />
                  </div>
                )}
                <button
                  type="button"
                  aria-current={active ? "true" : undefined}
                  onClick={() => navigate(`/changes?change=${change.id}`)}
                  className="flex min-w-0 flex-1 flex-col gap-1 text-left"
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className={cn("line-clamp-2 text-xs break-words", active ? "font-semibold" : "font-medium text-foreground")}>
                      <span className="mr-1.5 font-mono text-muted-foreground">#{change.number}</span>
                      {change.title}
                    </span>
                    <span
                      className={cn(
                        "shrink-0 text-[10px]",
                        active
                          ? "font-medium text-selected-foreground"
                          : isPending
                            ? "font-semibold text-amber-600 dark:text-amber-400"
                            : "text-muted-foreground",
                      )}
                    >
                      {change.version ? `v${change.version}` : stateLabels[change.state]}
                    </span>
                  </span>
                  <span className="text-[10px] text-muted-foreground">
                    {submitter(change)} · {formatTime(change.createdAt)}
                  </span>
                </button>
              </div>
            );
          })}
          {changes?.length === 0 && <EmptyState icon={<GitPullRequestIcon className="size-5" />} title="暂无变更" />}
        </nav>

        <section className="min-w-0 space-y-3">
          {loading && !shown ? (
            <div role="status" className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
              <LoaderIcon className="size-4" />
            </div>
          ) : shown ? (
            <>
              <Card className="space-y-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-muted-foreground">#{shown.number}</span>
                    <Badge tone={shown.state === "pending" ? "warning" : shown.state === "approved" ? "positive" : "neutral"}>
                      {stateLabels[shown.state]}
                    </Badge>
                    {shown.version && <span className="font-mono text-xs text-muted-foreground">v{shown.version}</span>}
                    {shown.baseVersion && shown.state === "pending" && (
                      <span className="font-mono text-xs text-muted-foreground">基于 v{shown.baseVersion}</span>
                    )}
                    {shown.state === "pending" && revision && shown.baseId && shown.baseId !== revision && (
                      <Badge tone="warning">基准已落后，合并时将自动三方合并</Badge>
                    )}
                  </div>
                  <h2 className="text-lg font-semibold break-words">{shown.title}</h2>
                  <p className="text-xs text-muted-foreground">
                    {submitter(shown)} · {new Date(shown.createdAt).toLocaleString("zh-CN")}
                  </p>
                </div>
                <Actions
                  detail={shown}
                  canApprove={canApprove}
                  canEdit={canEdit}
                  revision={revision}
                  targetVersion={target ?? shown.baseVersion}
                  busy={busy}
                  bump={bump}
                  setBump={setBump}
                  onApprove={(b) => void startMergeFlow([shown.id], b)}
                  ask={setConfirm}
                />
              </Card>
              <div className="overflow-hidden rounded-xl border border-border bg-card">
                <p className="border-b border-border px-4 py-2.5 text-xs text-muted-foreground">{shown.files.length} 个文件</p>
                <div className="divide-y divide-border">
                  {shown.files.map((file) => (
                    <ChangeFile key={`${shown.id}:${file.path}`} id={shown.id} {...file} />
                  ))}
                </div>
              </div>
            </>
          ) : (
            changes &&
            changes.length > 0 && <EmptyState icon={<FileCodeIcon className="size-5" />} title={requested ? "变更不存在" : "选择一个变更"} />
          )}
        </section>
      </div>

      {confirm && (
        <Dialog title={confirm.title} size="sm" onClose={() => !busy && setConfirm(undefined)}>
          {error && <Alert tone="danger" className="mb-4">{error}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" disabled={busy} onClick={() => setConfirm(undefined)}>
              取消
            </Button>
            <Button variant={confirm.action === "close" ? "destructive" : "solid"} disabled={busy} onClick={() => void execute(confirm)}>
              {busy ? "执行中…" : "确认"}
            </Button>
          </div>
        </Dialog>
      )}

      {mergePreview && mergePreview.preview.conflicts.length > 0 && (
        <ConflictResolverDialog
          title={`合并冲突（目标 v${nextReleaseVersion(mergePreview.preview.targetBaseVersion, mergePreview.bump)}）`}
          description={`正在合并 ${mergePreview.preview.changes.map((c) => `#${c.number}`).join("、")}，请解决以下冲突后统一发布`}
          conflicts={mergePreview.preview.conflicts}
          confirmLabel={`合并并发布 v${nextReleaseVersion(mergePreview.preview.targetBaseVersion, mergePreview.bump)}`}
          busy={busy}
          error={mergeError || mergePreview.preview.selfOnlyError || ""}
          onCancel={() => {
            setMergePreview(undefined);
            setMergeError("");
          }}
          onConfirm={(resolutions) => commitMerge(resolutions)}
        />
      )}

      {mergePreview && mergePreview.preview.conflicts.length === 0 && (
        <Dialog
          title={`确认合并并发布 v${nextReleaseVersion(mergePreview.preview.targetBaseVersion, mergePreview.bump)}？`}
          size="sm"
          onClose={() => !busy && setMergePreview(undefined)}
        >
          <div className="grid gap-4">
            {mergePreview.preview.selfOnlyError && <Alert tone="danger">{mergePreview.preview.selfOnlyError}</Alert>}
            {mergeError && <Alert tone="danger">{mergeError}</Alert>}
            <div className="space-y-1.5 text-xs text-muted-foreground">
              <p>将合并以下 {mergePreview.preview.changes.length} 条变更（共涉及 {mergePreview.preview.files.length} 个文件，无冲突）：</p>
              <ul className="space-y-1 rounded-lg border border-border bg-surface p-2.5">
                {mergePreview.preview.changes.map((c) => (
                  <li key={c.id} className="truncate text-foreground">
                    <span className="mr-1.5 font-mono text-muted-foreground">#{c.number}</span>
                    {c.title}
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" disabled={busy} onClick={() => setMergePreview(undefined)}>
                取消
              </Button>
              <Button
                variant="solid"
                disabled={busy || !mergePreview.preview.canMerge}
                onClick={() => void commitMerge()}
              >
                <GitMergeIcon className="size-3.5" />
                <span>{busy ? "发布中…" : "确认发布"}</span>
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function Actions({
  detail,
  canApprove,
  canEdit,
  revision,
  targetVersion,
  busy,
  bump,
  setBump,
  onApprove,
  ask,
}: {
  detail: Detail;
  canApprove: boolean;
  canEdit: boolean;
  revision?: string;
  targetVersion: string | null;
  busy: boolean;
  bump: ReleaseBump;
  setBump: (value: ReleaseBump) => void;
  onApprove: (bump: ReleaseBump) => void;
  ask: (confirm: Confirm) => void;
}) {
  const pending = detail.state === "pending";
  const showApprove = pending && canApprove;
  const showClose = pending && detail.canClose;
  const showRollback = detail.state === "approved" && canEdit && !!detail.baseId && !!revision && detail.id === revision;
  if (!showApprove && !showClose && !showRollback) return null;
  const nextVersion = (value: ReleaseBump) => nextReleaseVersion(targetVersion, value);
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
      {showApprove && (
        <>
          <div className="w-36">
            <Select
              aria-label="版本号"
              className="font-mono"
              value={bump}
              options={[
                { value: "patch", label: `v${nextVersion("patch")}` },
                { value: "minor", label: `v${nextVersion("minor")}` },
                { value: "major", label: `v${nextVersion("major")}` },
              ]}
              onValueChange={(value) => setBump(value as ReleaseBump)}
            />
          </div>
          <Button
            size="sm"
            variant="solid"
            disabled={busy || !detail.canApprove}
            title={detail.canApprove ? undefined : "不能批准自己提交的变更"}
            onClick={() => onApprove(bump)}
          >
            <GitMergeIcon className="size-3.5" />
            <span>合并并发布</span>
          </Button>
          {!detail.canApprove && <span className="text-xs text-muted-foreground">需由他人批准</span>}
        </>
      )}
      {showClose && (
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          disabled={busy}
          onClick={() => ask({ title: `关闭变更 #${detail.number}？`, action: "close", path: `/api/changes/${detail.id}/close`, body: {} })}
        >
          关闭
        </Button>
      )}
      {showRollback && (
        <Button
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            ask({
              title: `回滚到 ${detail.baseVersion ? `v${detail.baseVersion}` : "上一版本"}？`,
              action: "rollback",
              path: `/api/changes/${detail.id}/rollback`,
              body: { revision },
            })
          }
        >
          创建回滚变更
        </Button>
      )}
    </div>
  );
}

function ChangeFile({ id, path, readable }: { id: string; path: string; readable: boolean }) {
  const [opened, setOpened] = useState(false);
  const file = useApi<FileDiff>(opened ? `/api/changes/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}` : undefined);
  const diff = file.data;
  return (
    <div>
      <button
        type="button"
        disabled={!readable}
        aria-expanded={opened}
        onClick={() => setOpened((value) => !value)}
        className="flex w-full items-center gap-2 px-4 py-2.5 text-left transition-colors enabled:hover:bg-accent/40 disabled:cursor-default"
      >
        <ChevronRightIcon
          className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", opened && "rotate-90", !readable && "opacity-0")}
        />
        <span className="min-w-0 flex-1 font-mono text-xs break-all">{path}</span>
        {!readable && <span className="shrink-0 text-[11px] text-muted-foreground">二进制</span>}
        {opened && file.loading && <LoaderIcon className="size-3.5 shrink-0 text-muted-foreground" />}
      </button>
      {opened && (file.error || diff) && (
        <div className="px-4 pb-4">
          {file.error && (
            <Alert tone="danger">
              {file.error}{" "}
              <button type="button" className="underline" onClick={file.reload}>
                重试
              </button>
            </Alert>
          )}
          {diff && <VisualDiff path={path} before={diff.before} after={diff.after} />}
        </div>
      )}
    </div>
  );
}
