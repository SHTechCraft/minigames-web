import { useEffect, useState } from "react";
import { api, commonError, useApi } from "../api";
import type { PageProps } from "../contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  Collapsible,
  Dialog,
  Diff,
  EmptyState,
  SwitchRow,
  buttonClasses,
  cn,
} from "../components/ui/index.tsx";
import { ArrowUpRightIcon, GitPullRequestIcon, LoaderIcon, RefreshIcon } from "../components/ui/icons.tsx";
import { ArchiveBadge, type ArchivedStatus } from "../components/RuntimeLogs";

type Change = { number: number; title: string; state: "open" | "closed"; merged: boolean; head: string };
type Detail = Change & {
  check: string | null;
  files: { path: string; patch: string }[];
  summary: string | null;
  canApprove: boolean;
  canMerge: boolean;
  url: string;
};
type Prod = {
  connected: boolean;
  release_mode?: "git" | "postgresql";
  release_ready?: boolean;
  target_revision?: string | null;
  applied_revision?: string | null;
  players?: unknown[];
  update?: { phase?: string; servers?: Record<string, string> };
  archive?: ArchivedStatus;
};

export default function ChangesPage({ draft, navigate, primaryAllowed, search }: PageProps) {
  const list = useApi<{ changes: Change[] }>("/api/changes");
  const prod = useApi<Prod>("/api/runtime/prod/status", 10000);
  const number = Number(search.get("pr"));
  const selected = Number.isInteger(number) && number > 0 ? number : undefined;
  const [detail, setDetail] = useState<Detail>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ label: string; path: string; body: unknown }>();
  const [updateDialog, setUpdateDialog] = useState<{ expected?: string }>();
  const [force, setForce] = useState(false);

  useEffect(() => {
    setDetail(undefined);
    if (selected == null) {
      setLoading(false);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    setError("");
    void api<Detail>(`/api/changes/${selected}`, undefined, abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setDetail(value);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(commonError(cause));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [selected]);

  async function execute(path: string, body: unknown) {
    setBusy(true);
    setError("");
    try {
      const result = await api<{ number?: number }>(path, body);
      if (path === "/api/runtime/prod/update") prod.reload();
      else {
        list.reload();
        navigate(result.number ? `/changes?pr=${result.number}` : "/changes");
      }
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy(false);
      setConfirm(undefined);
    }
  }

  function reviewAction(action: "approve" | "close" | "merge") {
    if (!detail) return;
    const verb = { approve: "批准", close: "关闭", merge: "合并" }[action];
    setConfirm({ label: `${verb}变更 #${detail.number}`, path: `/api/changes/${detail.number}/${action}`, body: { head: detail.head } });
  }

  const status = prod.data;
  const archive = status?.archive;
  const phase = status?.update?.phase;
  const databaseMode = status?.release_mode === "postgresql";
  const target = status?.target_revision;
  const runningUpdate = phase === "queued" || phase === "running" || phase === "waiting";
  const canUpdate =
    status?.connected &&
    !runningUpdate &&
    (databaseMode
      ? status.release_ready && !!target && (target !== status.applied_revision || phase === "partial" || phase === "failed")
      : draft.snapshot.revision !== status.applied_revision);

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <h1>变更与发布</h1>
        <p className="text-sm text-muted-foreground">审阅配置 Pull Request、查看 CI 校验结果并触发生产环境更新。</p>
      </header>

      <Card className="space-y-3 bg-surface/60">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
              <span className={cn("size-2 rounded-full", status?.connected ? "bg-foreground" : "border border-muted-foreground")} />
              <span>生产服状态</span>
            </span>
            {status?.connected ? (
              <>
                <span className="rounded-md border border-border bg-background px-2 py-1 text-muted-foreground">
                  {databaseMode ? "最后完整版本" : "运行版本"}{" "}
                  <code className="font-medium text-foreground" title={status.applied_revision ?? undefined}>
                    {status.applied_revision?.slice(0, 12) ?? "—"}
                  </code>
                </span>
                <span className="rounded-md border border-border bg-background px-2 py-1 text-muted-foreground">
                  在线 <code className="font-medium tabular-nums text-foreground">{status.players?.length ?? "—"}</code>
                </span>
                <Badge tone={phase === "complete" ? "positive" : phase === "failed" ? "danger" : "neutral"}>{phase ?? "—"}</Badge>
              </>
            ) : (
              <>
                <span className="text-muted-foreground">{prod.loading ? "读取运行状态…" : "宿主机代理未连接"}</span>
                {archive && (
                  <>
                    <span className="text-muted-foreground">
                      运行版本 <code className="text-foreground">{archive.revision?.slice(0, 12) ?? "—"}</code> · 在线{" "}
                      <code className="text-foreground">{archive.player_count ?? "—"}</code>
                    </span>
                    <ArchiveBadge value={archive.captured_at} />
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
              onClick={() => {
                setForce(false);
                setUpdateDialog(databaseMode && target ? { expected: target } : {});
              }}
            >
              <RefreshIcon className="size-3.5" />
              <span>触发生产服更新</span>
            </Button>
          )}
        </div>

        {databaseMode && (
          <p className="text-xs text-muted-foreground">
            {target ? (
              <>
                已批准目标版本{" "}
                <code className="rounded bg-secondary px-1.5 py-0.5 text-foreground" title={target}>
                  {target.slice(0, 12)}
                </code>
              </>
            ) : status?.release_ready ? (
              "暂无已批准生产版本"
            ) : (
              "生产发布尚未就绪"
            )}
          </p>
        )}

        {status?.connected && status.update?.servers && Object.keys(status.update.servers).length > 0 && (
          <div className="border-t border-border pt-2">
            <Collapsible title="子服应用明细" meta={`${Object.keys(status.update.servers).length} 台`} triggerClassName="text-xs">
              <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1.5 text-xs">
                {Object.entries(status.update.servers).map(([id, state]) => (
                  <div className="contents" key={id}>
                    <dt className="font-mono font-medium text-foreground">{id}</dt>
                    <dd className="text-muted-foreground">{state}</dd>
                  </div>
                ))}
              </dl>
            </Collapsible>
          </div>
        )}
      </Card>

      {error && <Alert tone="danger">{error}</Alert>}

      <div className="grid items-start gap-6 xl:grid-cols-[288px_minmax(0,1fr)]">
        <nav aria-label="变更列表" className="min-w-0 space-y-1.5">
          {list.loading && (
            <div className="flex items-center gap-2 px-2 py-4 text-xs text-muted-foreground">
              <LoaderIcon className="size-3.5 text-foreground" />
              <span>读取变更列表…</span>
            </div>
          )}
          {list.error && <Alert tone="danger">{list.error}</Alert>}
          {list.data?.changes.map((change) => {
            const active = selected === change.number;
            return (
              <button
                type="button"
                aria-current={active ? "true" : undefined}
                key={change.number}
                onClick={() => navigate(`/changes?pr=${change.number}`)}
                className={cn(
                  "flex w-full flex-col gap-1.5 rounded-lg border px-3.5 py-3 text-left transition-all",
                  active
                    ? "border-primary bg-primary text-primary-foreground shadow-xs"
                    : "border-border bg-card text-foreground hover:border-foreground/35 hover:bg-accent/50",
                )}
              >
                <span className="flex items-center justify-between gap-2">
                  <code className={cn("text-xs font-semibold", active ? "text-primary-foreground" : "text-foreground")}>#{change.number}</code>
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-medium",
                      active
                        ? "bg-primary-foreground/15 text-primary-foreground"
                        : change.merged
                          ? "bg-primary text-primary-foreground"
                          : change.state === "closed"
                            ? "bg-secondary text-muted-foreground"
                            : "border border-foreground/30 text-foreground",
                    )}
                  >
                    {change.merged ? "已合并" : change.state === "closed" ? "已关闭" : "待审阅"}
                  </span>
                </span>
                <span className={cn("break-words text-xs leading-5", active ? "text-primary-foreground/90" : "text-muted-foreground")}>
                  {change.title}
                </span>
              </button>
            );
          })}
          {list.data?.changes.length === 0 && (
            <EmptyState icon={<GitPullRequestIcon className="size-5" />} title="暂无变更" description="在子服或资源库编辑后即可提交 Pull Request。" />
          )}
        </nav>

        <section className="min-w-0 space-y-4">
          {loading ? (
            <Card className="flex items-center gap-2.5 text-sm text-muted-foreground">
              <LoaderIcon className="size-4 text-foreground" />
              <span>读取变更详情…</span>
            </Card>
          ) : detail?.number === selected && detail ? (
            <>
              <Card className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <code className="text-xs text-muted-foreground">#{detail.number}</code>
                      <Badge tone={detail.merged ? "positive" : detail.state === "closed" ? "neutral" : "warning"}>
                        {detail.merged ? "已合并" : detail.state === "closed" ? "已关闭" : "待审阅"}
                      </Badge>
                    </div>
                    <h2 className="text-lg font-semibold tracking-tight">{detail.title}</h2>
                  </div>
                  <Badge tone={detail.check === "success" ? "positive" : detail.check ? "warning" : "neutral"}>
                    CI · {detail.check ?? "等待"}
                  </Badge>
                </div>

                {detail.summary && <ReviewSummary text={detail.summary} />}

                <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
                  {detail.state === "open" && (
                    <>
                      <Button variant="outline" size="sm" disabled={!detail.canApprove || busy} onClick={() => reviewAction("approve")}>
                        批准
                      </Button>
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => reviewAction("close")}>
                        关闭变更
                      </Button>
                      <Button
                        variant={primaryAllowed ? "solid" : "outline"}
                        size="sm"
                        disabled={!detail.canMerge || detail.check !== "success" || busy}
                        onClick={() => reviewAction("merge")}
                      >
                        合并至 {draft.snapshot.branch}
                      </Button>
                    </>
                  )}
                  {detail.merged && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        setConfirm({
                          label: `为 #${detail.number} 创建回滚变更`,
                          path: `/api/changes/${detail.number}/rollback`,
                          body: { revision: draft.snapshot.revision },
                        })
                      }
                    >
                      创建回滚变更
                    </Button>
                  )}
                  <a
                    className={buttonClasses("ghost", "sm", "ml-auto no-underline")}
                    href={detail.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <span>在 GitHub 查看</span>
                    <ArrowUpRightIcon className="size-3.5" />
                  </a>
                </div>
              </Card>

              {detail.files.map((file) => (
                <Card className="space-y-3" key={file.path}>
                  <h3 className="break-all font-mono text-xs font-semibold text-foreground">{file.path}</h3>
                  {file.patch ? <Diff patch={file.patch} /> : <p className="text-xs text-muted-foreground">无可预览差异</p>}
                </Card>
              ))}
            </>
          ) : (
            <EmptyState icon={<GitPullRequestIcon className="size-5" />} title="未选择变更" description="从左侧列表选择一条 Pull Request 查看详细差异与审批操作。" />
          )}
        </section>
      </div>

      {updateDialog && (
        <Dialog title="更新生产服" description="将已批准的配置版本部署至生产节点" size="sm" onClose={() => setUpdateDialog(undefined)}>
          <div className="grid gap-4">
            {updateDialog.expected ? (
              <p className="text-sm text-muted-foreground">
                即将应用已批准版本 <code className="rounded bg-secondary px-1.5 py-0.5 text-foreground">{updateDialog.expected}</code>。
              </p>
            ) : (
              <SwitchRow
                label="强制更新（中断在线玩家）"
                description="关闭后将自动等待空服再执行重启更新"
                checked={force}
                onCheckedChange={setForce}
              />
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setUpdateDialog(undefined)}>
                取消
              </Button>
              <Button
                variant="solid"
                disabled={
                  busy ||
                  !canUpdate ||
                  (updateDialog.expected !== undefined && updateDialog.expected !== target) ||
                  databaseMode !== !!updateDialog.expected
                }
                onClick={() => {
                  setUpdateDialog(undefined);
                  if (updateDialog.expected) void execute("/api/runtime/prod/update", { expected_revision: updateDialog.expected });
                  else if (force) setConfirm({ label: "强制更新生产服并中断在线玩家", path: "/api/runtime/prod/update", body: { force: true } });
                  else void execute("/api/runtime/prod/update", {});
                }}
              >
                {force ? "继续确认" : "等待空服后更新"}
              </Button>
            </div>
          </div>
        </Dialog>
      )}

      {confirm && (
        <Dialog title="确认操作" size="sm" onClose={() => setConfirm(undefined)}>
          <div className="space-y-4">
            <p className="text-sm text-foreground">{confirm.label}</p>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setConfirm(undefined)}>
                取消
              </Button>
              <Button variant="solid" disabled={busy} onClick={() => void execute(confirm.path, confirm.body)}>
                {busy ? "执行中…" : "确认"}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function ReviewSummary({ text }: { text: string }) {
  const rows = text
    .split("\n")
    .filter((line) => line.startsWith("|") && !/^\|[\s|:-]+\|$/.test(line))
    .map((line) => line.slice(1, -1).split(/(?<!\\)\|/).map((cell) => cell.trim()));
  const cellText = (cell: string) =>
    cell.split("`").map((part, index) => (index % 2 === 1 ? <code key={index} className="rounded bg-secondary px-1 py-0.5 text-[11px]">{part}</code> : part));
  return rows.length > 1 ? (
    <div className="overflow-auto rounded-lg border border-border">
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-border bg-muted/60 text-muted-foreground">
            {rows[0].map((cell, index) => (
              <th key={index} className="px-3 py-2 font-medium">
                {cellText(cell)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.slice(1).map((row, index) => (
            <tr key={index}>
              {row.map((cell, column) => (
                <td key={column} className="px-3 py-2">
                  {cellText(cell)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p className="whitespace-pre-wrap text-xs text-muted-foreground">{text}</p>
  );
}
