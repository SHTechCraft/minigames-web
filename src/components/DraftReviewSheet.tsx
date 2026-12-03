import { createTwoFilesPatch } from "diff";
import { useEffect, useState } from "react";
import { api, commonError } from "../api.ts";
import type { Draft } from "../store/draft.ts";
import { Alert, Button, Collapsible, Dialog, Diff, Field, Input } from "./ui/index.tsx";
import { FileCodeIcon } from "./ui/icons.tsx";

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
  const changes = Object.entries(draft.changes).sort(([a], [b]) => a.localeCompare(b));

  return (
    <Dialog
      title="提交变更"
      description={`${changes.length} 个文件`}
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
        <Field label="标题">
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
            <ReviewFile key={path} draft={draft} path={path} text={text} />
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border pt-4">
          <Button variant="outline" disabled={sending} onClick={close}>
            取消
          </Button>
          <Button variant="solid" type="submit" disabled={sending || !title.trim() || draft.errors.length > 0}>
            {sending ? "提交中…" : "提交审批"}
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
            {(isNew || text === null) && <span className="font-sans text-[11px] text-muted-foreground">{text === null ? "删除" : "新增"}</span>}
          </span>
        }
      >
        {loaded ? (
          <Diff patch={patch} />
        ) : (
          <div className="grid justify-items-start gap-2">
            {error && <Alert tone="danger">{error}</Alert>}
            <Button variant="outline" size="sm" disabled={loading} onClick={() => setGeneration((value) => value + 1)}>
              {loading ? "加载中…" : error ? "重试" : "加载差异"}
            </Button>
          </div>
        )}
      </Collapsible>
    </div>
  );
}
