import { createTwoFilesPatch } from "diff";
import { useEffect, useState } from "react";
import { api, commonError, useApi } from "../api";
import type { PageProps } from "../contracts";
import { Alert, Badge, Button, Card, Diff, EmptyState, Dialog, Select, cn, formatTime } from "../components/ui/index.tsx";
import { ChevronRightIcon, FileCodeIcon, LoaderIcon, RefreshIcon } from "../components/ui/icons.tsx";
import { ArchiveBadge, type ArchivedStatus } from "../components/RuntimeLogs";
import { nextReleaseVersion, type ReleaseBump } from "../../shared/release-version";

type Change = {
  id: string;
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
  connected: boolean;
  release_ready?: boolean;
  target_version?: string | null;
  applied_version?: string | null;
  target_revision?: string | null;
  applied_revision?: string | null;
  players?: unknown[];
  update?: { phase?: string; message?: string; completed?: number; total?: number } | null;
  archive?: ArchivedStatus;
};
type Confirm = { title: string; action: "approve" | "close" | "rollback" | "update"; body: unknown; path: string };

const phaseLabels: Record<string, string> = {
  queued: "排队中",
  running: "更新中",
  waiting: "等待玩家离开",
  complete: "已完成",
  partial: "部分完成",
  failed: "失败",
};
const stateLabels: Record<Change["state"], string> = { pending: "待审批", approved: "已批准", closed: "已关闭" };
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

  useEffect(() => {
    setBump("patch");
  }, [selected]);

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
      if (action === "update") {
        prod.reload();
      } else {
        list.reload();
        if (action === "rollback" && result.id) navigate(`/changes?change=${result.id}`);
        else setDetailGeneration((value) => value + 1);
        if (action === "approve") {
          prod.reload();
          refresh?.();
        }
      }
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy(false);
      setConfirm(undefined);
    }
  }

  const status = prod.data;
  const target = status?.target_version;
  const targetRevision = status?.target_revision;
  const phase = status?.update?.phase;
  const runningUpdate = phase === "queued" || phase === "running" || phase === "waiting";
  const outdated = !!targetRevision && targetRevision !== status?.applied_revision;
  const canUpdate =
    canApprove &&
    status?.connected &&
    status.release_ready &&
    !!targetRevision &&
    !!target &&
    !runningUpdate &&
    (outdated || phase === "partial" || phase === "failed");
  const progress = status?.update?.total ? `${status.update.completed ?? 0}/${status.update.total}` : "";
  const shown = detail && detail.id === selected ? detail : undefined;

  return (
    <div className="space-y-5">
      <Card className="flex flex-wrap items-center justify-between gap-3 py-3.5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
          <span className="inline-flex items-center gap-2 text-sm font-semibold">
            <span className={cn("size-2 rounded-full", status?.connected ? "bg-foreground" : "border border-muted-foreground")} />
            生产服
          </span>
          {prod.loading ? (
            <LoaderIcon className="size-3.5 text-muted-foreground" />
          ) : (
            <>
              <span className="text-muted-foreground">
                运行 <code className="text-foreground">{status?.applied_version ? `v${status.applied_version}` : "—"}</code>
              </span>
              <span className="text-muted-foreground">
                目标 <code className="text-foreground">{target ? `v${target}` : "—"}</code>
                {status?.connected && outdated && !runningUpdate && <span className="ml-1.5">（待更新）</span>}
              </span>
              {status?.connected ? (
                <>
                  <span className="text-muted-foreground">
                    在线 <code className="text-foreground">{status.players?.length ?? 0}</code>
                  </span>
                  {phase && phase !== "none" && (
                    <Badge tone={phase === "complete" ? "neutral" : phase === "failed" || phase === "partial" ? "danger" : "warning"}>
                      {runningUpdate && <LoaderIcon className="size-3" />}
                      {phaseLabels[phase] ?? phase}
                      {runningUpdate && progress && ` ${progress}`}
                    </Badge>
                  )}
                </>
              ) : (
                <>
                  <span className="text-muted-foreground">未连接</span>
                  {status?.archive && <ArchiveBadge value={status.archive.captured_at} />}
                </>
              )}
            </>
          )}
        </div>
        {canUpdate && (
          <Button
            variant="solid"
            size="sm"
            disabled={busy}
            onClick={() =>
              setConfirm({
                title: `将 v${target} 应用到生产服？`,
                action: "update",
                path: "/api/runtime/prod/update",
                body: { expected_revision: targetRevision },
              })
            }
          >
            <RefreshIcon className="size-3.5" />
            {phase === "partial" || phase === "failed" ? "重试更新" : "更新生产服"}
          </Button>
        )}
      </Card>
      {status?.connected && (phase === "failed" || phase === "partial") && status.update?.message && (
        <Alert tone="danger">{status.update.message}</Alert>
      )}

      {error && !confirm && <Alert tone="danger">{error}</Alert>}

      <div className="grid items-start gap-6 xl:grid-cols-[288px_minmax(0,1fr)]">
        <nav aria-label="变更列表" className="min-w-0 space-y-1 xl:sticky xl:top-20 xl:max-h-[calc(100dvh-7rem)] xl:overflow-auto">
          {list.loading && (
            <div role="status" className="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground">
              <LoaderIcon className="size-3.5" />
            </div>
          )}
          {list.error && <Alert tone="danger">{list.error}</Alert>}
          {changes?.map((change) => {
            const active = selected === change.id;
            return (
              <button
                type="button"
                key={change.id}
                aria-current={active ? "true" : undefined}
                onClick={() => navigate(`/changes?change=${change.id}`)}
                className={cn(
                  "flex w-full flex-col gap-1 rounded-lg px-3 py-2.5 text-left transition-colors",
                  active ? "bg-primary text-primary-foreground shadow-xs" : "hover:bg-accent/60",
                )}
              >
                <span className="flex items-start justify-between gap-2">
                  <span className="line-clamp-2 text-xs font-medium break-words">{change.title}</span>
                  <span
                    className={cn(
                      "shrink-0 text-[10px]",
                      active ? "text-primary-foreground/80" : change.state === "pending" ? "font-semibold text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {change.version ? `v${change.version}` : stateLabels[change.state]}
                  </span>
                </span>
                <span className={cn("text-[10px]", active ? "text-primary-foreground/70" : "text-muted-foreground")}>
                  {submitter(change)} · {formatTime(change.createdAt)}
                </span>
              </button>
            );
          })}
          {changes?.length === 0 && <EmptyState icon={<FileCodeIcon className="size-5" />} title="暂无变更" />}
        </nav>

        <section className="min-w-0 space-y-3">
          {loading && !shown ? (
            <div role="status" className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
              <LoaderIcon className="size-4" />
            </div>
          ) : shown ? (
            <>
              <Card className="space-y-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={shown.state === "pending" ? "warning" : "neutral"}>{stateLabels[shown.state]}</Badge>
                    {shown.version && <span className="font-mono text-xs text-muted-foreground">v{shown.version}</span>}
                    {shown.baseVersion && shown.state === "pending" && (
                      <span className="font-mono text-xs text-muted-foreground">基于 v{shown.baseVersion}</span>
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
                  busy={busy}
                  bump={bump}
                  setBump={setBump}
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
    </div>
  );
}

function Actions({
  detail,
  canApprove,
  canEdit,
  revision,
  busy,
  bump,
  setBump,
  ask,
}: {
  detail: Detail;
  canApprove: boolean;
  canEdit: boolean;
  revision?: string;
  busy: boolean;
  bump: ReleaseBump;
  setBump: (value: ReleaseBump) => void;
  ask: (confirm: Confirm) => void;
}) {
  const pending = detail.state === "pending";
  const showApprove = pending && canApprove;
  const showClose = pending && detail.canClose;
  const showRollback = detail.state === "approved" && canEdit && !!detail.baseId && !!revision && detail.id === revision;
  if (!showApprove && !showClose && !showRollback) return null;
  const nextVersion = (value: ReleaseBump) => nextReleaseVersion(detail.baseVersion, value);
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
            onClick={() =>
              ask({ title: `批准并发布 v${nextVersion(bump)}？`, action: "approve", path: `/api/changes/${detail.id}/approve`, body: { bump } })
            }
          >
            批准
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
          onClick={() => ask({ title: "关闭此变更？", action: "close", path: `/api/changes/${detail.id}/close`, body: {} })}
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
          {diff && (
            <Diff
              patch={createTwoFilesPatch(
                diff.before === null ? "/dev/null" : `a/${path}`,
                diff.after === null ? "/dev/null" : `b/${path}`,
                diff.before ?? "",
                diff.after ?? "",
                undefined,
                undefined,
                { context: 3 },
              )}
            />
          )}
        </div>
      )}
    </div>
  );
}
