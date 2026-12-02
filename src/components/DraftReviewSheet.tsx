import { createTwoFilesPatch } from "diff";
import { useEffect, useState } from "react";
import { api, commonError } from "../api.ts";
import type { Draft } from "../store/draft.ts";
import { Alert, Button, Collapsible, Dialog, Diff, Field, Input } from "./ui/index.tsx";
import { FileCodeIcon } from "./ui/icons.tsx";

export default function DraftReviewSheet({
  draft,
  close,
  submitted,
}: {
  draft: Draft;
  close: () => void;
  submitted: (id: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const changes = Object.entries(draft.changes).sort(([a], [b]) => a.localeCompare(b));

  return (
    <Dialog
      title="审阅并提交草稿"
      description={`共 ${changes.length} 个文件存在改动，提交后将创建待审批变更。`}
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
          if (sending || !title.trim() || draft.errors.length) return;
          setSending(true);
          setError("");
          try {
            const { id } = await api<{ id: string }>("/api/changes", {
              title,
              revision: draft.snapshot.revision,
              changes: draft.changes,
            });
            submitted(id);
          } catch (cause) {
            setError(commonError(cause));
            setSending(false);
          }
        }}
      >
        <Field label="变更标题" hint="最多 120 字">
          <Input
            autoFocus
            placeholder="例如：更新 BedWars 插件版本与内存配置"
            value={title}
            maxLength={120}
            onChange={(event) => setTitle(event.target.value)}
            disabled={sending}
          />
        </Field>

        {draft.errors.length > 0 && (
          <Alert tone="danger">
            <p className="mb-1 font-medium">提交前请先修复以下校验问题：</p>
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
            <ReviewFile key={path} draft={draft} path={path} text={text} />
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
          <Button variant="outline" disabled={sending} onClick={close}>
            继续编辑
          </Button>
          <Button variant="solid" type="submit" disabled={sending || !title.trim() || draft.errors.length > 0}>
            {sending ? "提交中…" : "提交变更"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ReviewFile({ draft, path, text }: { draft: Draft; path: string; text: string | null }) {
  const immediate = draft.snapshot.files[path];
  const isNew = immediate === undefined && !draft.snapshot.attachments[path];
  const [original, setOriginal] = useState<string | undefined>(immediate);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (!generation || isNew) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void draft.baseText(path, controller.signal).then((value) => {
      if (!controller.signal.aborted) setOriginal(value);
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(commonError(cause));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [draft, generation, isNew, path]);

  const loaded = isNew || original !== undefined;
  const patch = loaded
    ? createTwoFilesPatch(
        isNew ? "/dev/null" : "a/" + path,
        text === null ? "/dev/null" : "b/" + path,
        original ?? "",
        text ?? "",
        undefined,
        undefined,
        { context: 3 },
      )
    : "";
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <Collapsible
        title={
          <span className="inline-flex items-center gap-2 font-mono text-xs">
            <FileCodeIcon className="size-3.5 text-muted-foreground" />
            <span className="break-all">{path}</span>
          </span>
        }
      >
        {loaded ? (
          <Diff patch={patch} />
        ) : (
          <div className="grid justify-items-start gap-2">
            {error && <Alert tone="danger">{error}</Alert>}
            <Button variant="outline" size="sm" disabled={loading} onClick={() => setGeneration((value) => value + 1)}>
              {loading ? "加载中…" : error ? "重试加载差异" : "加载差异"}
            </Button>
          </div>
        )}
      </Collapsible>
    </div>
  );
}
