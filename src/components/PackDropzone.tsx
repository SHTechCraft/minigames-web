import { useRef, useState } from "react";
import type { ResourcePack } from "../../shared/schema";
import { packUuid } from "../../shared/uuid";
import { api, commonError } from "../api";
import { preparePackArchive } from "../assets/packArchive";
import { hashPack, uploadBlob } from "../assets/upload";
import { Alert, Button, cn } from "./ui/index.tsx";
import { LoaderIcon, UploadIcon } from "./ui/icons.tsx";

export type PackDropzoneProps = { packId: string; previous?: ResourcePack; onUpload: (pack: ResourcePack) => void };

export default function PackDropzone({ packId, previous, onUpload }: PackDropzoneProps) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");

  async function select(file?: File) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      setProgress("检查资源包");
      const prepared = preparePackArchive(new Uint8Array(await file.arrayBuffer()));
      const blob = new Blob([prepared.bytes as Uint8Array<ArrayBuffer>], { type: "application/zip" });
      setProgress("计算校验值");
      const hashes = await hashPack(blob);
      const objectKey = `packs/${packId}/${hashes.sha1}.zip`;
      setProgress("上传资源包");
      await uploadBlob(blob, { profileName: "packs", objectKey }, "application/zip", (done) =>
        setProgress(`上传 ${Math.round((done / blob.size) * 100)}%`),
      );
      setProgress("创建永久链接");
      const existingLinkId = previous?.sha1 === hashes.sha1 && previous.sha256 === hashes.sha256 ? previous.link_id : undefined;
      const link = await api<{ id: string; url: string }>("/api/assets/links", {
        objectKey,
        contentLength: blob.size,
        existingLinkId,
      });
      const samePack =
        previous &&
        previous.link_id === link.id &&
        previous.url === link.url &&
        previous.sha1 === hashes.sha1 &&
        previous.sha256 === hashes.sha256 &&
        previous.pack_format === prepared.packFormat &&
        previous.size === blob.size;
      onUpload(
        samePack
          ? previous
          : {
              uuid: await packUuid(packId),
              sha1: hashes.sha1,
              sha256: hashes.sha256,
              size: blob.size,
              pack_format: prepared.packFormat,
              link_id: link.id,
              url: link.url,
              updated_at: new Date().toISOString(),
            },
      );
      setProgress("已上传");
    } catch (cause) {
      setError(commonError(cause));
      setProgress("");
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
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
        if (!busy) void select(event.dataTransfer.files[0]);
      }}
      className={cn(
        "rounded-lg border border-dashed p-4 transition-all",
        dragging ? "border-foreground bg-accent/80" : "border-border bg-surface/60 hover:border-foreground/35",
      )}
    >
      <input
        ref={input}
        className="sr-only"
        type="file"
        accept=".zip,application/zip"
        onChange={(event) => void select(event.target.files?.[0])}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground">
            {busy ? <LoaderIcon className="size-4" /> : <UploadIcon className="size-4" />}
          </span>
          <p className="text-xs text-muted-foreground">{previous ? "上传新版本 ZIP" : "上传材质包 ZIP"}，可拖放到此处</p>
        </div>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>
          选择文件
        </Button>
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
