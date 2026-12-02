import { useRef, useState } from "react";
import type { ResourceFile } from "../../shared/schema";
import { commonError } from "../api";
import { hashBlob, uploadBlob } from "../assets/upload";
import { prepareWorldDirectory, prepareWorldFile } from "../assets/worldArchive";
import { Alert, Button, cn } from "./ui/index.tsx";
import { LoaderIcon, UploadIcon } from "./ui/icons.tsx";

export type WorldDropzoneProps = { onUpload: (file: ResourceFile) => void };

type DropEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file: (callback: (file: File) => void, error?: (cause: DOMException) => void) => void;
  createReader: () => { readEntries: (callback: (entries: DropEntry[]) => void, error?: (cause: DOMException) => void) => void };
};

async function droppedFiles(items: DataTransferItemList): Promise<{ files: File[]; directory: boolean }> {
  const output: File[] = [];
  let directory = false;
  async function visit(entry: DropEntry, prefix = ""): Promise<void> {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => entry.file(resolve, reject));
      Object.defineProperty(file, "webkitRelativePath", { value: prefix + entry.name });
      output.push(file);
      return;
    }
    if (!entry.isDirectory) return;
    const reader = entry.createReader();
    for (;;) {
      const entries = await new Promise<DropEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!entries.length) break;
      for (const child of entries) await visit(child, `${prefix}${entry.name}/`);
    }
  }
  for (const item of Array.from(items)) {
    const entry = item.webkitGetAsEntry?.() as DropEntry | null | undefined;
    if (entry) {
      directory ||= entry.isDirectory;
      await visit(entry);
    } else {
      const file = item.getAsFile();
      if (file) output.push(file);
    }
  }
  return { files: output, directory };
}

export default function WorldDropzone({ onUpload }: WorldDropzoneProps) {
  const archiveInput = useRef<HTMLInputElement>(null);
  const directoryInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");

  async function upload(files: File[], directory: boolean) {
    if (!files.length) return;
    setBusy(true);
    setError("");
    try {
      setProgress("清洗世界结构");
      const blob = directory ? await prepareWorldDirectory(files) : await prepareWorldFile(files[0]!);
      if (blob.size > 500 * 1024 * 1024) throw new Error("压缩后的世界不能超过 500 MB");
      setProgress("计算 SHA-256");
      const { sha256 } = await hashBlob(blob, false, (done) => setProgress(`校验 ${Math.round((done / blob.size) * 100)}%`));
      const objectKey = `cas/sha256/${sha256.slice(0, 2)}/${sha256}.tar.gz`;
      setProgress("上传世界");
      await uploadBlob(blob, { profileName: "cas", objectKey }, "application/gzip", (done) =>
        setProgress(`上传 ${Math.round((done / blob.size) * 100)}%`),
      );
      onUpload({ target: "world.tar.gz", sha256, size: blob.size, source: { type: "oss", key: objectKey } });
      setProgress("已上传并绑定为地图模板");
    } catch (cause) {
      setError(commonError(cause));
      setProgress("");
    } finally {
      setBusy(false);
      if (archiveInput.current) archiveInput.current.value = "";
      if (directoryInput.current) directoryInput.current.value = "";
    }
  }

  return (
    <section
      aria-busy={busy}
      onDragOver={(event) => {
        event.preventDefault();
        if (!busy) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (!busy) {
          void droppedFiles(event.dataTransfer.items).then(
            ({ files, directory }) => upload(files, directory),
            (cause) => setError(commonError(cause)),
          );
        }
      }}
      className={cn(
        "rounded-lg border border-dashed p-4 transition-all",
        dragging ? "border-foreground bg-accent/80" : "border-border bg-surface/60 hover:border-foreground/35",
      )}
    >
      <input
        ref={archiveInput}
        className="sr-only"
        type="file"
        accept=".zip,.tar.gz,.tar.zst"
        onChange={(event) => void upload(Array.from(event.target.files || []), false)}
      />
      <input
        ref={(node) => {
          directoryInput.current = node;
          node?.setAttribute("webkitdirectory", "");
        }}
        className="sr-only"
        type="file"
        multiple
        onChange={(event) => void upload(Array.from(event.target.files || []), true)}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground">
            {busy ? <LoaderIcon className="size-4" /> : <UploadIcon className="size-4" />}
          </span>
          <div className="space-y-0.5">
            <p className="text-xs font-medium text-foreground">拖拽世界归档或文件夹到此处</p>
            <p className="text-[11px] text-muted-foreground">支持 ZIP / TAR.GZ / TAR.ZST，自动清洗为 world/level.dat</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => archiveInput.current?.click()}>
            选择归档
          </Button>
          <Button variant="outline" size="sm" disabled={busy} onClick={() => directoryInput.current?.click()}>
            选择目录
          </Button>
        </div>
      </div>
      {progress && (
        <p className="mt-3 font-mono text-xs text-foreground" role="status">
          {progress}
        </p>
      )}
      {error && (
        <Alert tone="danger" className="mt-3">
          {error}
        </Alert>
      )}
    </section>
  );
}
