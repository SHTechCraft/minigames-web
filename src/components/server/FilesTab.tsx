import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ServerDefinition } from "../../../shared/schema.ts";
import { editablePath } from "../../../shared/schema.ts";
import { unknownPlaceholders } from "../../../shared/mc-text.ts";
import type { Draft } from "../../store/draft.ts";
import { Alert, Button, Card, EmptyState, Input, Select, Switch, cn } from "../ui/index.tsx";
import { ChevronRightIcon, FileCodeIcon, FolderIcon, FolderOpenIcon, LoaderIcon, PencilIcon, PlusIcon, SearchIcon, TrashIcon } from "../ui/icons.tsx";

type TreeNode = {
  name: string;
  fullDir: string;
  dirs: Map<string, TreeNode>;
  files: { path: string; relative: string; target: string; fileName: string }[];
};

export default function FilesTab({
  id,
  definition,
  draft,
  save,
  canEdit,
}: {
  id: string;
  definition: ServerDefinition;
  draft: Draft;
  save: (n: ServerDefinition, extra?: Record<string, string | null>) => void;
  canEdit: boolean;
}) {
  const paths = useMemo(() => {
    const all = [...new Set([...Object.keys(draft.snapshot.attachments), ...Object.keys(draft.files)])].filter(
      (path) => draft.changes[path] !== null,
    );
    return (definition.files ?? []).map((layer) => {
      const prefix = `files/${layer.source}`;
      const target = layer.target && layer.target !== "." ? layer.target + "/" : "";
      return {
        layer,
        entries: all
          .filter((path) => path === prefix || path.startsWith(prefix + "/"))
          .sort()
          .map((path) => {
            const relative = path === prefix ? path.split("/").at(-1)! : path.slice(prefix.length + 1);
            return { path, relative, target: target + relative };
          }),
      };
    });
  }, [draft.changes, draft.files, draft.snapshot.attachments, definition.files]);

  const [selected, setSelected] = useState("");
  const [layer, setLayer] = useState(definition.files?.[0]?.source ?? id);
  const [name, setName] = useState("");
  const [search, setSearch] = useState("");
  const [expandedDirs, setExpandedDirs] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameTarget, setRenameTarget] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState("");

  const allEntries = useMemo(
    () => paths.flatMap((group) => group.entries.map((e) => ({ ...e, layerSource: group.layer.source, layerTarget: group.layer.target }))),
    [paths],
  );
  const entry = allEntries.find((file) => file.path === selected);
  const included = !!entry && (definition.render_files ?? []).includes(entry.target);
  const textFile = !!entry && (draft.snapshot.attachments[entry.path]?.editable ?? Object.hasOwn(draft.files, entry.path));
  const newPath = `files/${layer}/${name.trim().replace(/^\/+/, "")}`;
  const duplicate = Object.hasOwn(draft.files, newPath) || (!!draft.snapshot.attachments[newPath] && draft.changes[newPath] !== null);
  const canAdd = canEdit && !!name.trim() && editablePath(newPath) && !duplicate;

  const layerOptions = paths.length ? paths.map(({ layer: item }) => ({ value: item.source, label: item.source })) : [{ value: id, label: id }];

  function addFile() {
    if (!canAdd) return;
    const files = definition.files ?? [];
    if (files.length) draft.patch({ [newPath]: "" });
    else save({ ...definition, files: [{ source: layer, target: "." }] }, { [newPath]: "" });
    setSelected(newPath);
    setName("");
  }

  async function commitRename() {
    if (!entry || !textFile || renameBusy) return;
    const cleaned = renameTarget.trim().replace(/^\/+/, "");
    const nextPath = `files/${entry.layerSource}/${cleaned}`;
    if (!cleaned || !editablePath(nextPath)) {
      setRenameError("路径格式不合法或不可编辑");
      return;
    }
    if (nextPath === entry.path) {
      setRenaming(false);
      return;
    }
    const exists = Object.hasOwn(draft.files, nextPath) || (!!draft.snapshot.attachments[nextPath] && draft.changes[nextPath] !== null);
    if (exists) {
      setRenameError("目标路径已存在同名文件");
      return;
    }
    setRenameBusy(true);
    setRenameError("");
    try {
      const content = Object.hasOwn(draft.files, entry.path)
        ? draft.files[entry.path]
        : (await draft.baseText(entry.path)) ?? "";
      const prefix = entry.layerTarget && entry.layerTarget !== "." ? `${entry.layerTarget}/` : "";
      const nextTarget = prefix + cleaned;
      const nextRenderFiles = (definition.render_files ?? []).map((item) => (item === entry.target ? nextTarget : item));
      save({ ...definition, render_files: nextRenderFiles }, { [nextPath]: content, [entry.path]: null });
      setSelected(nextPath);
      setRenaming(false);
    } catch (cause) {
      setRenameError(cause instanceof Error ? cause.message : "重命名失败");
    } finally {
      setRenameBusy(false);
    }
  }

  const needle = search.trim().toLowerCase();

  function buildTree(layerSource: string, entries: { path: string; relative: string; target: string }[]): TreeNode {
    const root: TreeNode = { name: `${layerSource}/`, fullDir: `root:${layerSource}`, dirs: new Map(), files: [] };
    for (const file of entries) {
      if (needle && !file.relative.toLowerCase().includes(needle) && !file.target.toLowerCase().includes(needle)) continue;
      const parts = file.relative.split("/");
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const segment = parts[i]!;
        const key = `${node.fullDir}/${segment}`;
        let child = node.dirs.get(segment);
        if (!child) {
          child = { name: segment, fullDir: key, dirs: new Map(), files: [] };
          node.dirs.set(segment, child);
        }
        node = child;
      }
      node.files.push({ ...file, fileName: parts[parts.length - 1] ?? file.relative });
    }
    return root;
  }

  function renderTreeNode(node: TreeNode, depth: number): ReactNode {
    const isExpanded = needle ? true : (expandedDirs[node.fullDir] ?? depth < 2);
    const subDirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name));
    const subFiles = [...node.files].sort((a, b) => a.fileName.localeCompare(b.fileName));
    if (subDirs.length === 0 && subFiles.length === 0 && depth > 0) return null;

    return (
      <div key={node.fullDir} className="space-y-0.5">
        <button
          type="button"
          onClick={() => setExpandedDirs((prev) => ({ ...prev, [node.fullDir]: !isExpanded }))}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
          className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left font-mono text-xs text-foreground/85 transition-colors hover:bg-accent"
        >
          <ChevronRightIcon className={cn("size-3 shrink-0 text-muted-foreground transition-transform", isExpanded && "rotate-90")} />
          {isExpanded ? <FolderOpenIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="truncate font-medium">{node.name}</span>
        </button>
        {isExpanded && (
          <div className="space-y-0.5">
            {subDirs.map((child) => renderTreeNode(child, depth + 1))}
            {subFiles.map((file) => {
              const active = file.path === selected;
              const changed = Object.hasOwn(draft.changes, file.path);
              return (
                <button
                  type="button"
                  key={file.path}
                  aria-current={active ? "true" : undefined}
                  title={file.target}
                  style={{ paddingLeft: `${(depth + 1) * 12 + 10}px` }}
                  onClick={() => {
                    setSelected(file.path);
                    setConfirm(false);
                    setRenaming(false);
                    setRenameError("");
                  }}
                  className={cn(
                    "flex w-full items-center gap-1.5 rounded-md border py-1.5 pr-2 text-left font-mono text-xs transition-colors",
                    active
                      ? "border-selected-border bg-selected font-medium text-selected-foreground"
                      : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <FileCodeIcon className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{file.fileName}</span>
                  {changed && <span className="shrink-0 text-[10px]">●</span>}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-5 xl:grid-cols-[320px_minmax(0,1fr)]">
      <Card className="flex min-w-0 flex-col gap-3 p-3">
        <Input
          aria-label="搜索文件"
          placeholder="搜索路径或文件名…"
          value={search}
          icon={<SearchIcon className="size-3.5" />}
          onClear={() => setSearch("")}
          onChange={(event) => setSearch(event.target.value)}
          className="h-8 text-xs"
        />

        <div className="max-h-[28rem] space-y-1 overflow-auto">
          {paths.length > 0 ? (
            paths.map(({ layer: group, entries }, index) => {
              const tree = buildTree(group.source, entries);
              return <div key={`${group.source}-${index}`}>{renderTreeNode(tree, 0)}</div>;
            })
          ) : (
            <p className="px-2 py-3 text-xs text-muted-foreground">无文件</p>
          )}
        </div>

        {canEdit && (
          <form
            className="grid gap-2 border-t border-border pt-3"
            onSubmit={(event) => {
              event.preventDefault();
              addFile();
            }}
          >
            {layerOptions.length > 1 && (
              <Select aria-label="配置层" className="font-mono text-xs" value={layer} options={layerOptions} onValueChange={setLayer} />
            )}
            <div className="flex gap-2">
              <Input
                aria-label="新文件路径"
                className="font-mono text-xs"
                placeholder={`${layerOptions.length > 1 ? "" : layer + "/"}plugins/config.yml`}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <Button type="submit" variant="outline" size="md" disabled={!canAdd} aria-label="新增文件" title={duplicate ? "文件已存在" : "新增文件"}>
                <PlusIcon className="size-3.5" />
              </Button>
            </div>
          </form>
        )}
      </Card>

      <Card className="min-w-0">
        {entry ? (
          <>
            <header className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
              {renaming ? (
                <form
                  className="flex min-w-0 flex-1 flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void commitRename();
                  }}
                >
                  <Input
                    autoFocus
                    aria-label="新路径"
                    className="h-8 min-w-48 flex-1 font-mono text-xs"
                    value={renameTarget}
                    onChange={(event) => setRenameTarget(event.target.value)}
                    disabled={renameBusy}
                  />
                  <Button type="submit" size="xs" variant="solid" disabled={renameBusy}>
                    {renameBusy ? "保存中…" : "确认修改"}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={renameBusy}
                    onClick={() => {
                      setRenaming(false);
                      setRenameError("");
                    }}
                  >
                    取消
                  </Button>
                </form>
              ) : (
                <code className="min-w-0 break-all text-xs font-medium text-foreground">{entry.target}</code>
              )}

              {canEdit && textFile && !renaming && (
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground"
                    title="开启后，服务器启动时会自动替换该文件中的 ${变量} 占位符（如数据库连接信息、密钥等）"
                  >
                    <Switch
                      checked={included}
                      onCheckedChange={(checked) => {
                        const list = definition.render_files ?? [];
                        save({
                          ...definition,
                          render_files: checked ? [...list, entry.target] : list.filter((item) => item !== entry.target),
                        });
                      }}
                    />
                    <span>变量渲染</span>
                  </label>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="修改路径或文件名"
                    title="修改路径或文件名"
                    onClick={() => {
                      setRenameTarget(entry.relative);
                      setRenameError("");
                      setRenaming(true);
                      setConfirm(false);
                    }}
                  >
                    <PencilIcon className="size-3.5" />
                  </Button>
                  {confirm ? (
                    <>
                      <Button variant="ghost" size="xs" onClick={() => setConfirm(false)}>
                        取消
                      </Button>
                      <Button
                        variant="destructive"
                        size="xs"
                        onClick={() => {
                          save(
                            { ...definition, render_files: definition.render_files?.filter((item) => item !== entry.target) },
                            { [entry.path]: null },
                          );
                          setSelected("");
                          setConfirm(false);
                        }}
                      >
                        确认删除
                      </Button>
                    </>
                  ) : (
                    <Button variant="ghost" size="icon" aria-label="删除文件" title="删除文件" onClick={() => setConfirm(true)}>
                      <TrashIcon className="size-3.5" />
                    </Button>
                  )}
                </div>
              )}
            </header>
            {renameError && <Alert tone="danger" className="mb-3">{renameError}</Alert>}
            {textFile ? (
              <SelectedFile key={entry.path} draft={draft} path={entry.path} rendered={included} canEdit={canEdit} />
            ) : (
              <Alert tone="neutral">二进制或过大的文件无法在线查看</Alert>
            )}
          </>
        ) : (
          <EmptyState icon={<FileCodeIcon className="size-5" />} title="选择一个文件" />
        )}
      </Card>
    </div>
  );
}

function SelectedFile({ draft, path, rendered, canEdit }: { draft: Draft; path: string; rendered: boolean; canEdit: boolean }) {
  const changed = draft.changes[path];
  const immediate = typeof changed === "string" ? changed : draft.snapshot.files[path];
  const [text, setText] = useState<string | undefined>(immediate);
  const [error, setError] = useState("");
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    // 已有草稿内容时也预取基准，用于判断改动是否已还原。
    if (!draft.snapshot.attachments[path] && immediate !== undefined) return;
    const controller = new AbortController();
    setError("");
    void draft
      .baseText(path, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted && immediate === undefined) setText(value);
      })
      .catch((cause) => {
        if (!controller.signal.aborted && immediate === undefined) setError(cause instanceof Error ? cause.message : "请求失败");
      });
    return () => controller.abort();
    // 仅在切换文件或重试时重新加载
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, generation]);

  if (text === undefined) {
    return error ? (
      <div className="grid justify-items-start gap-2">
        <Alert tone="danger">{error}</Alert>
        <Button variant="outline" size="sm" onClick={() => setGeneration((value) => value + 1)}>
          重试
        </Button>
      </div>
    ) : (
      <div role="status" className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
        <LoaderIcon className="size-3.5" />
      </div>
    );
  }
  return (
    <CodeEditor
      path={path}
      text={text}
      rendered={rendered}
      readOnly={!canEdit}
      onChange={(value) => {
        setText(value);
        draft.patch({ [path]: value });
      }}
    />
  );
}

function CodeEditor({
  text,
  rendered,
  path,
  onChange,
  readOnly = false,
}: {
  text: string;
  rendered: boolean;
  path: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
}) {
  const preview = useRef<HTMLPreElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const warnings = rendered ? unknownPlaceholders(text) : [];
  const rows = text.split("\n");
  const flagged = new Set(warnings.map((warning) => warning.line));

  return (
    <>
      <div className="flex h-[26rem] min-w-0 overflow-hidden rounded-lg border border-border bg-surface font-mono text-xs leading-[22px]">
        <div
          ref={gutter}
          aria-hidden="true"
          className="w-11 shrink-0 overflow-hidden border-r border-border bg-muted/40 px-2 py-2.5 text-right text-[11px] leading-[22px] tabular-nums text-muted-foreground select-none"
        >
          {rows.map((_, index) => (
            <div className={flagged.has(index + 1) ? "font-bold text-foreground underline" : undefined} key={index}>
              {index + 1}
            </div>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <pre ref={preview} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden p-2.5 whitespace-pre">
            {rows.map((line, index) => (
              <span className="block min-h-[22px]" key={index}>
                {line
                  .split(/(#[^\n]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\$\{[^}]+\}|\b(?:true|false|null)\b|\b\d+(?:\.\d+)?\b)/g)
                  .map((token, position) => {
                    const style = token.startsWith("#")
                      ? "italic text-muted-foreground/75"
                      : token.startsWith("${")
                        ? "rounded-xs bg-foreground/10 font-semibold text-foreground"
                        : token.startsWith('"') || token.startsWith("'")
                          ? "text-foreground/80"
                          : /^(true|false|null)$/.test(token)
                            ? "font-semibold text-foreground"
                            : /^\d/.test(token)
                              ? "font-medium text-foreground"
                              : undefined;
                    return (
                      <span className={style} key={position}>
                        {token}
                      </span>
                    );
                  })}
              </span>
            ))}
          </pre>
          <textarea
            aria-label={path}
            className="absolute inset-0 h-full w-full resize-none overflow-auto bg-transparent p-2.5 text-transparent caret-foreground focus:outline-none"
            spellCheck={false}
            wrap="off"
            value={text}
            readOnly={readOnly}
            onScroll={(event) => {
              const { scrollTop, scrollLeft } = event.currentTarget;
              if (preview.current) {
                preview.current.scrollTop = scrollTop;
                preview.current.scrollLeft = scrollLeft;
              }
              if (gutter.current) gutter.current.scrollTop = scrollTop;
            }}
            onChange={(event) => onChange(event.target.value)}
          />
        </div>
      </div>
      {warnings.length > 0 && (
        <div className="mt-3 grid gap-2">
          {warnings.map((warning, index) => (
            <Alert tone="danger" key={index}>
              第 <code>{warning.line}</code> 行：未知模板变量 <code>{warning.name}</code>
            </Alert>
          ))}
        </div>
      )}
    </>
  );
}
