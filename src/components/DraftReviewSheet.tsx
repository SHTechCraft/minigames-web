import { createTwoFilesPatch } from "diff";
import { useMemo, useState } from "react";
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
  submitted: (number: number) => void;
}) {
  const [title, setTitle] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const patches = useMemo(
    () =>
      Object.entries(draft.changes)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, text]) => {
          const original = draft.snapshot.files[path];
          return {
            path,
            patch: createTwoFilesPatch(
              original === undefined ? "/dev/null" : "a/" + path,
              text === null ? "/dev/null" : "b/" + path,
              original ?? "",
              text ?? "",
              undefined,
              undefined,
              { context: 3 },
            ),
          };
        }),
    [draft.changes, draft.snapshot.files],
  );

  return (
    <Dialog
      title="审阅并提交草稿"
      description={`共 ${patches.length} 个文件存在改动，提交后将创建 Pull Request。`}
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
            const { number } = await api<{ number: number }>("/api/changes", {
              title,
              revision: draft.snapshot.revision,
              changes: draft.changes,
            });
            submitted(number);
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
          {patches.map((file, i) => (
            <div key={file.path} className="rounded-xl border border-border bg-card p-3">
              <Collapsible
                defaultOpen={i === 0}
                title={
                  <span className="inline-flex items-center gap-2 font-mono text-xs">
                    <FileCodeIcon className="size-3.5 text-muted-foreground" />
                    <span className="break-all">{file.path}</span>
                  </span>
                }
              >
                <Diff patch={file.patch} />
              </Collapsible>
            </div>
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
          <Button variant="outline" disabled={sending} onClick={close}>
            继续编辑
          </Button>
          <Button variant="solid" type="submit" disabled={sending || !title.trim() || draft.errors.length > 0}>
            {sending ? "提交中…" : "创建 Pull Request"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
