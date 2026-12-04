import { useEffect, useState } from "react";
import type { MergeConflict } from "../../shared/merge.ts";
import { commonError } from "../api.ts";
import type { Draft } from "../store/draft.ts";
import ConflictResolverDialog from "./ConflictResolverDialog.tsx";
import VisualDiff from "./VisualDiff.tsx";
import { Alert, Badge, Button, Collapsible, Dialog, Field, Input } from "./ui/index.tsx";
import { FileCodeIcon, LoaderIcon, TrashIcon } from "./ui/icons.tsx";

function suggestTitle(draft: Draft) {
  const parts: string[] = [];
  const add = (value: string) => {
    if (!parts.includes(value)) parts.push(value);
  };
  for (const [path, value] of Object.entries(draft.changes).sort(([a], [b]) => a.localeCompare(b))) {
    const server = /^servers\/([A-Za-z0-9_-]+)\.json$/.exec(path)?.[1];
    if (server && server !== "external-servers") {
      const isNew = !Object.hasOwn(draft.snapshot.files, path);
      add(value === null ? `删除 ${server}` : isNew ? `新增 ${server}` : server);
    } else if (path.startsWith("files/")) add(path.split("/")[1] ?? path);
    else if (path === "servers/external-servers.json") add("外服");
    else add("资源库");
  }
  const text = parts.length ? `更新 ${parts.join("、")}` : "";
  return text.length > 120 ? text.slice(0, 119) + "…" : text;
}

export default function DraftReviewSheet({
  draft,
  close,
  submitted,
}: {
  draft: Draft;
  close: () => void;
  submitted: (id: string) => void;
}) {
  const [title, setTitle] = useState(() => suggestTitle(draft));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [submitConflict, setSubmitConflict] = useState<{ currentRevision: string; conflicts: MergeConflict[] }>();
  const changes = Object.entries(draft.changes).sort(([a], [b]) => a.localeCompare(b));

  async function submitChanges(revision: string, payloadChanges: Record<string, string | null>) {
    setSending(true);
    setError("");
    try {
      const response = await fetch("/api/changes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, revision, changes: payloadChanges }),
      });
      const body = (await response.json().catch(() => null)) as
        | { id?: string; error?: string; code?: string; currentRevision?: string; conflicts?: MergeConflict[] }
        | null;
      if (response.status === 409 && body?.code === "merge_conflict" && body.currentRevision && body.conflicts?.length) {
        setSubmitConflict({ currentRevision: body.currentRevision, conflicts: body.conflicts });
        setSending(false);
        return;
      }
      if (!response.ok || !body?.id) {
        throw new Error(body?.error || `请求失败（${response.status}）`);
      }
      submitted(body.id);
    } catch (cause) {
      setError(commonError(cause));
      setSending(false);
    }
  }

  if (submitConflict) {
    return (
      <ConflictResolverDialog
        title="线上配置已更新，解决冲突后提交"
        conflicts={submitConflict.conflicts}
        confirmLabel="解决冲突并提交"
        busy={sending}
        error={error}
        onCancel={() => {
          setSubmitConflict(undefined);
          setError("");
        }}
        onConfirm={async (resolutions) => {
          const mergedChanges = { ...draft.changes, ...resolutions };
          await submitChanges(submitConflict.currentRevision, mergedChanges);
        }}
      />
    );
  }

  return (
    <Dialog
      title="查看与提交改动"
      description={`${changes.length} 个文件已修改`}
      sheet
      onClose={() => {
        if (!sending) close();
      }}
    >
      <form
        noValidate
        className="grid gap-5"
        onSubmit={async (event) => {
          event.preventDefault();
          if (sending || !title.trim() || draft.errors.length || changes.length === 0) return;
          await submitChanges(draft.snapshot.revision, draft.changes);
        }}
      >
        <Field label="变更标题">
          <Input
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            placeholder="说明本次改动"
            value={title}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
            disabled={sending}
          />
        </Field>

        {draft.errors.length > 0 && (
          <Alert tone="danger">
            <p className="mb-1 font-medium">需先修复：</p>
            <ul className="max-h-48 list-disc space-y-1 overflow-auto pl-4" aria-label="校验问题">
              {draft.errors.map((message, index) => (
                <li key={index}>{message}</li>
              ))}
            </ul>
          </Alert>
        )}

        {error && <Alert tone="danger">{error}</Alert>}

        <div className="grid gap-3">
          {changes.map(([path, text]) => (
            <ReviewFile key={path} draft={draft} path={path} text={text} disabled={sending} />
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
          <Button variant="outline" disabled={sending} onClick={close}>
            关闭
          </Button>
          <Button variant="solid" type="submit" disabled={sending || !title.trim() || draft.errors.length > 0 || changes.length === 0}>
            {sending ? "提交中…" : "提交审批"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ReviewFile({
  draft,
  path,
  text,
  disabled,
}: {
  draft: Draft;
  path: string;
  text: string | null;
  disabled: boolean;
}) {
  const immediate = draft.snapshot.files[path];
  const isNew = immediate === undefined && !draft.snapshot.attachments[path];
  const [original, setOriginal] = useState<string | undefined>(immediate);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  // 自动加载附件原文，点开即可直接看到修改内容
  useEffect(() => {
    if (isNew || original !== undefined) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void draft
      .baseText(path, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setOriginal(value ?? "");
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(commonError(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [draft, isNew, original, path]);

  const loaded = isNew || original !== undefined;

  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <Collapsible
            defaultOpen
            title={
              <span className="inline-flex items-center gap-2 font-mono text-xs">
                <FileCodeIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="break-all">{path}</span>
                {text === null ? (
                  <Badge tone="danger">删除</Badge>
                ) : isNew ? (
                  <Badge tone="positive">新增</Badge>
                ) : (
                  <Badge tone="neutral">修改</Badge>
                )}
              </span>
            }
          >
            {loaded ? (
              <VisualDiff path={path} before={isNew ? null : (original ?? "")} after={text} />
            ) : loading ? (
              <div className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
                <LoaderIcon className="size-3.5" />
                <span>正在加载差异…</span>
              </div>
            ) : (
              <div className="grid justify-items-start gap-2">
                {error && <Alert tone="danger">{error}</Alert>}
                <Button variant="outline" size="xs" onClick={() => setOriginal(undefined)}>
                  重试
                </Button>
              </div>
            )}
          </Collapsible>
        </div>
        <Button
          variant="ghost"
          size="icon"
          disabled={disabled}
          title="撤销此文件改动"
          aria-label={`撤销 ${path} 的改动`}
          onClick={() => draft.revert(path)}
        >
          <TrashIcon className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
