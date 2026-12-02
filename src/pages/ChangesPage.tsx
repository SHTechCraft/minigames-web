import { createTwoFilesPatch } from "diff";
import { useEffect, useState } from "react";
import { api, commonError, useApi } from "../api";
import type { PageProps } from "../contracts";
import { Alert, Badge, Button, Card, Diff, EmptyState, Dialog, Select, cn } from "../components/ui/index.tsx";
import { FileCodeIcon, LoaderIcon, RefreshIcon } from "../components/ui/icons.tsx";
import { ArchiveBadge, type ArchivedStatus } from "../components/RuntimeLogs";
import { nextReleaseVersion, type ReleaseBump } from "../../shared/release-version";

type Change = {
  id: string;
  title: string;
  state: "pending" | "approved" | "closed";
  submittedBy: string;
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
  update?: { phase?: string; servers?: Record<string, string> };
  archive?: ArchivedStatus;
};

export default function ChangesPage({ revision, navigate, canEdit, canApprove, search, refresh }: Omit<PageProps, "draft"> & { revision?: string; refresh?: () => void }) {
  const list = useApi<{ changes: Change[] }>("/api/changes");
  const prod = useApi<Prod>("/api/runtime/prod/status", 10000);
  const selected = search.get("change") || undefined;
  const [detail, setDetail] = useState<Detail>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ label: string; path: string; body: unknown }>();
  const [bump, setBump] = useState<ReleaseBump>("patch");

  useEffect(() => {
    setDetail(undefined);
    setBump("patch");
    if (!selected) return;
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api<Detail>(`/api/changes/${encodeURIComponent(selected)}`, undefined, abort.signal)
      .then((value) => { if (!abort.signal.aborted) setDetail(value); })
      .catch((cause) => { if (!abort.signal.aborted) setError(commonError(cause)); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [selected]);

  async function execute(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ id?: string }>(path, body);
      if (path === "/api/runtime/prod/update") prod.reload();
      else {
        if (path.endsWith("/approve")) {
          prod.reload();
          refresh?.();
        }
        list.reload();
        navigate(result.id ? `/changes?change=${result.id}` : "/changes");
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
  const canUpdate = canApprove && status?.connected && status.release_ready && !!targetRevision && !!target && !runningUpdate &&
    (targetRevision !== status.applied_revision || phase === "partial" || phase === "failed");
  const stateLabel = (state: Change["state"]) => state === "approved" ? "已批准" : state === "closed" ? "已关闭" : "待审批";

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1>变更与发布</h1>
        <p className="text-sm text-muted-foreground">审阅配置变更并应用已批准的生产版本。</p>
      </header>

      <Card className="space-y-3 bg-surface/60">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-2 text-sm font-semibold">
              <span className={cn("size-2 rounded-full", status?.connected ? "bg-foreground" : "border border-muted-foreground")} />
              生产服状态
            </span>
            {status?.connected ? (
              <>
                <span className="rounded-md border border-border bg-background px-2 py-1 text-muted-foreground">
                  运行版本 <code className="text-foreground">{status.applied_version ?? "—"}</code>
                </span>
                <span className="rounded-md border border-border bg-background px-2 py-1 text-muted-foreground">
                  在线 <code className="text-foreground">{status.players?.length ?? "—"}</code>
                </span>
                <Badge tone={phase === "complete" ? "positive" : phase === "failed" ? "danger" : "neutral"}>{phase ?? "—"}</Badge>
              </>
            ) : (
              <>
                <span className="text-muted-foreground">{prod.loading ? "读取运行状态…" : "宿主机代理未连接"}</span>
                {status?.archive && <ArchiveBadge value={status.archive.captured_at} />}
              </>
            )}
          </div>
          {canUpdate && (
            <Button
              variant="solid"
              size="sm"
              disabled={busy}
              onClick={() => setConfirm({
                label: `将已批准版本 ${target} 应用到生产服`,
                path: "/api/runtime/prod/update",
                body: { expected_revision: targetRevision },
              })}
            >
              <RefreshIcon className="size-3.5" />
              更新生产服
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          已批准目标版本 <code className="text-foreground">{target ?? "暂无"}</code>
        </p>
      </Card>

      {error && <Alert tone="danger">{error}</Alert>}
      <div className="grid items-start gap-6 xl:grid-cols-[288px_minmax(0,1fr)]">
        <nav aria-label="变更列表" className="min-w-0 space-y-1.5">
          {list.loading && <div className="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground"><LoaderIcon className="size-3.5" />读取变更列表…</div>}
          {list.error && <Alert tone="danger">{list.error}</Alert>}
          {list.data?.changes.map((change) => {
            const active = selected === change.id;
            return (
              <button
                type="button"
                key={change.id}
                aria-current={active ? "true" : undefined}
                onClick={() => navigate(`/changes?change=${change.id}`)}
                className={cn(
                  "flex w-full flex-col gap-1.5 rounded-lg border px-3.5 py-3 text-left",
                  active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-accent/50",
                )}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-medium">{change.version ? `版本 ${change.version}` : change.title}</span>
                  <span className="text-[10px]">{stateLabel(change.state)}</span>
                </span>
                {change.version && <span className="break-words text-xs">{change.title}</span>}
                <span className={cn("text-[10px]", active ? "text-primary-foreground/75" : "text-muted-foreground")}>{change.submittedBy}</span>
              </button>
            );
          })}
          {list.data?.changes.length === 0 && <EmptyState icon={<FileCodeIcon className="size-5" />} title="暂无变更" description="编辑配置后可提交待审批变更。" />}
        </nav>

        <section className="min-w-0 space-y-4">
          {loading ? (
            <Card className="flex items-center gap-2 text-sm text-muted-foreground"><LoaderIcon className="size-4" />读取变更详情…</Card>
          ) : detail && detail.id === selected ? (
            <>
              <Card className="space-y-4">
                <div>
                  <div className="flex items-center gap-2">
                    {detail.version && <span className="text-sm font-semibold">版本 {detail.version}</span>}
                    <Badge tone={detail.state === "approved" ? "positive" : detail.state === "closed" ? "neutral" : "warning"}>{stateLabel(detail.state)}</Badge>
                  </div>
                  <h2 className="mt-1 text-lg font-semibold">{detail.title}</h2>
                  <p className="text-xs text-muted-foreground">{detail.submittedBy} · {new Date(detail.createdAt).toLocaleString()}</p>
                </div>
                <div className="flex flex-wrap items-end gap-2 border-t border-border pt-4">
                  {detail.state === "pending" && canApprove && detail.canApprove && (
                    <>
                      <Select
                        aria-label="发布版本"
                        className="w-52"
                        value={bump}
                        options={[
                          { value: "patch", label: `补丁 ${nextReleaseVersion(detail.baseVersion, "patch")}` },
                          { value: "minor", label: `次版本 ${nextReleaseVersion(detail.baseVersion, "minor")}` },
                          { value: "major", label: `主版本 ${nextReleaseVersion(detail.baseVersion, "major")}` },
                        ]}
                        onValueChange={(value) => setBump(value as ReleaseBump)}
                      />
                      <Button size="sm" variant="solid" disabled={busy} onClick={() => setConfirm({
                        label: `批准并发布版本 ${nextReleaseVersion(detail.baseVersion, bump)}`,
                        path: `/api/changes/${detail.id}/approve`,
                        body: { bump },
                      })}>批准</Button>
                    </>
                  )}
                  {detail.state === "pending" && detail.canClose && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm({ label: "关闭此变更", path: `/api/changes/${detail.id}/close`, body: {} })}>关闭</Button>
                  )}
                  {detail.state === "approved" && canEdit && detail.baseId && detail.id === revision && (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm({
                      label: "基于此版本创建回滚变更",
                      path: `/api/changes/${detail.id}/rollback`,
                      body: { revision },
                    })}>创建回滚变更</Button>
                  )}
                </div>
              </Card>
              {detail.files.map((file) => <ChangeFile key={`${detail.id}:${file.path}`} id={detail.id} {...file} />)}
            </>
          ) : (
            <EmptyState icon={<FileCodeIcon className="size-5" />} title="未选择变更" description="从左侧选择变更查看详细差异。" />
          )}
        </section>
      </div>

      {confirm && (
        <Dialog title="确认操作" size="sm" onClose={() => setConfirm(undefined)}>
          <p className="text-sm">{confirm.label}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setConfirm(undefined)}>取消</Button>
            <Button variant="solid" disabled={busy} onClick={() => void execute(confirm.path, confirm.body)}>{busy ? "执行中…" : "确认"}</Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function ChangeFile({ id, path, readable }: { id: string; path: string; readable: boolean }) {
  const [opened, setOpened] = useState(false);
  const file = useApi<FileDiff>(opened ? `/api/changes/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}` : undefined);
  const diff = file.data;
  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="break-all font-mono text-xs font-semibold">{path}</h3>
        {readable && !opened && <Button size="sm" variant="outline" onClick={() => setOpened(true)}>查看差异</Button>}
        {opened && file.error && <Button size="sm" variant="outline" onClick={file.reload}>重试</Button>}
        {!readable && <span className="text-xs text-muted-foreground">不可查看</span>}
      </div>
      {file.loading && <p role="status" className="text-xs text-muted-foreground">读取差异…</p>}
      {file.error && <Alert tone="danger">{file.error}</Alert>}
      {diff && <Diff patch={createTwoFilesPatch(
        diff.before === null ? "/dev/null" : `a/${path}`,
        diff.after === null ? "/dev/null" : `b/${path}`,
        diff.before ?? "",
        diff.after ?? "",
        undefined,
        undefined,
        { context: 3 },
      )} />}
    </Card>
  );
}

