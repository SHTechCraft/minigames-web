import { useRef, useState } from "react";
import type { ResourceFile } from "../../shared/schema";
import { api, commonError } from "../api";
import { hashBlob, uploadBlob } from "../assets/upload";
import { Alert, Badge, Button, Checkbox, Dialog, Input, cn } from "./ui/index.tsx";
import { LoaderIcon, SearchIcon, UploadIcon } from "./ui/icons.tsx";

type Candidate = { provider: "modrinth" | "curseforge" | "spigot" | "hangar"; id: string; title: string; url: string; description?: string };
type Resolution = { id?: string; resource?: ResourceFile; dependencies: Candidate[]; requiresUpload?: string; version?: string };
export type ResourceResolverDialogProps = {
  loader: "paper" | "fabric" | "velocity";
  gameVersion: string;
  onAdd: (items: { id: string; resource: ResourceFile }[]) => void;
  onClose: () => void;
};

export default function ResourceResolverDialog({ loader, gameVersion, onAdd, onClose }: ResourceResolverDialogProps) {
  const uploadInput = useRef<HTMLInputElement>(null);
  const uploadId = useRef("");
  const pickJar = (id: string | undefined) => {
    uploadId.current = id?.trim() ?? "";
    uploadInput.current?.click();
  };
  const [query, setQuery] = useState("");
  const [privateId, setPrivateId] = useState("");
  const [items, setItems] = useState<Candidate[]>([]);
  const [selected, setSelected] = useState<Candidate>();
  const [adjacent, setAdjacent] = useState(false);
  const [resolution, setResolution] = useState<Resolution>();
  const [dependencies, setDependencies] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState<string[]>([]);
  const [privateOpen, setPrivateOpen] = useState(false);

  async function search() {
    if (!query.trim()) return;
    setBusy(true);
    setError("");
    setResolution(undefined);
    try {
      if (/^https:\/\//i.test(query.trim())) {
        const result = await api<Resolution>("/api/resolver/resolve", {
          url: query.trim(),
          loader,
          gameVersion,
          mode: "locked",
          adjacent,
        });
        const url = new URL(query.trim());
        const segments = url.pathname.split("/").filter(Boolean);
        const fallback = url.hostname === "github.com" ? segments[1] : segments.at(-1)?.replace(/\.jar$/i, "");
        const id = result.id ?? fallback?.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 64) ?? "";
        setSelected({ provider: "hangar", id: id || "resource", title: query.trim(), url: query.trim() });
        setResolution(result);
        setDependencies(new Set(result.dependencies.map((dependency) => dependency.id)));
        setItems([]);
        setUnavailable([]);
        return;
      }
      const result = await api<{ items: Candidate[]; unavailable: string[] }>(
        `/api/resolver/search?q=${encodeURIComponent(query.trim())}&loader=${loader}&gameVersion=${encodeURIComponent(gameVersion)}`,
      );
      setItems(result.items);
      setUnavailable(result.unavailable);
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function resolve(candidate: Candidate) {
    if (busy) return;
    setSelected(candidate);
    setResolution(undefined);
    setBusy(true);
    setError("");
    try {
      const result = await api<Resolution>("/api/resolver/resolve", {
        candidate,
        loader,
        gameVersion,
        mode: "locked",
        adjacent,
      });
      setResolution(result);
      setDependencies(new Set(result.dependencies.map((dependency) => dependency.id)));
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    if (!selected || !resolution?.resource) return;
    setBusy(true);
    setError("");
    try {
      const chosen = resolution.dependencies.filter((dependency) => dependencies.has(dependency.id));
      const resolved = await Promise.all(
        chosen.map(async (candidate) => ({
          candidate,
          result: await api<Resolution>("/api/resolver/resolve", {
            candidate,
            loader,
            gameVersion,
            mode: "locked",
            adjacent,
          }),
        })),
      );
      const missing = resolved.find(({ result }) => !result.resource);
      if (missing) throw new Error(`${missing.candidate.title} 无法自动解析`);
      onAdd([{ id: selected.id, resource: resolution.resource }, ...resolved.map(({ candidate, result }) => ({ id: candidate.id, resource: result.resource! }))]);
      onClose();
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy(false);
    }
  }

  async function upload(file?: File) {
    const id = uploadId.current;
    if (!file || !id) {
      setError("请先填写资源 ID");
      return;
    }
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      setError("资源 ID 只能包含字母、数字、下划线和连字符");
      return;
    }
    setBusy(true);
    setError("");
    try {
      if (!file.name.toLowerCase().endsWith(".jar")) throw new Error("请选择 JAR 文件");
      const magic = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      if (magic[0] !== 0x50 || magic[1] !== 0x4b || !((magic[2] === 3 && magic[3] === 4) || (magic[2] === 5 && magic[3] === 6))) {
        throw new Error("JAR 文件格式无效");
      }
      const { sha256 } = await hashBlob(file);
      const objectKey = `cas/sha256/${sha256.slice(0, 2)}/${sha256}.jar`;
      await uploadBlob(file, { profileName: "cas", objectKey }, "application/java-archive");
      onAdd([{ id, resource: { target: file.name, sha256, size: file.size, source: { type: "oss", key: objectKey } } }]);
      onClose();
    } catch (cause) {
      setError(commonError(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog title="添加资源" description={`${loader} ${gameVersion}`} size="lg" onClose={onClose}>
      <div className="space-y-4">
        <form
          noValidate
          className="space-y-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <div className="flex gap-2">
            <Input
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="名称或 https:// 链接"
              aria-label="资源名称或链接"
              icon={<SearchIcon className="size-3.5" />}
              onClear={() => setQuery("")}
            />
            <Button variant="solid" disabled={busy || !query.trim()} type="submit">
              搜索
            </Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Checkbox
              checked={adjacent}
              onCheckedChange={(checked) => {
                setAdjacent(checked);
                setResolution(undefined);
              }}
              label={<span className="text-xs">允许相邻 Minecraft 版本</span>}
            />
            <Button variant="text" onClick={() => setPrivateOpen((value) => !value)} aria-expanded={privateOpen}>
              <UploadIcon className="size-3.5" />
              上传私有 JAR
            </Button>
          </div>
        </form>

        {privateOpen && (
          <form
            className="flex gap-2 rounded-lg border border-border bg-surface/60 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (privateId.trim()) pickJar(privateId);
            }}
          >
            <Input
              className="font-mono text-xs"
              value={privateId}
              onChange={(event) => setPrivateId(event.target.value)}
              placeholder="资源 ID"
              aria-label="私有资源 ID"
            />
            <Button type="submit" variant="outline" disabled={busy || !privateId.trim()}>
              选择 JAR
            </Button>
          </form>
        )}

        {unavailable.length > 0 && <Alert tone="neutral">暂不可用：{unavailable.join("、")}</Alert>}

        {items.length > 0 && (
          <div className="max-h-60 space-y-1 overflow-auto rounded-lg border border-border p-1.5">
            {items.map((candidate) => {
              const active = selected?.id === candidate.id && selected.provider === candidate.provider;
              return (
                <button
                  type="button"
                  key={`${candidate.provider}:${candidate.id}`}
                  aria-current={active ? "true" : undefined}
                  disabled={busy}
                  onClick={() => void resolve(candidate)}
                  className={cn(
                    "flex w-full flex-col gap-0.5 rounded-md px-3 py-2 text-left transition-colors disabled:cursor-wait",
                    active ? "bg-primary text-primary-foreground" : "enabled:hover:bg-accent",
                  )}
                >
                  <span className="flex items-center justify-between gap-2">
                    <strong className="text-sm font-medium">{candidate.title}</strong>
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 font-mono text-[10px]",
                        active ? "bg-primary-foreground/15 text-primary-foreground" : "bg-secondary text-muted-foreground",
                      )}
                    >
                      {candidate.provider}
                    </span>
                  </span>
                  {candidate.description && (
                    <span className={cn("line-clamp-2 text-xs", active ? "text-primary-foreground/75" : "text-muted-foreground")}>
                      {candidate.description}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {resolution && (
          <section className="space-y-3 rounded-xl border border-border bg-surface/60 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-foreground">
                {resolution.resource ? (resolution.version ? resolution.version : "已找到兼容文件") : resolution.requiresUpload || "没有兼容文件"}
              </span>
              {selected && <Badge tone="neutral" className="font-mono">{selected.id}</Badge>}
            </div>

            {resolution.dependencies.length > 0 && (
              <div className="space-y-2 border-t border-border pt-3">
                <p className="text-xs font-medium text-muted-foreground">依赖</p>
                <div className="grid gap-2">
                  {resolution.dependencies.map((dependency) => (
                    <Checkbox
                      key={dependency.id}
                      checked={dependencies.has(dependency.id)}
                      onCheckedChange={(checked) =>
                        setDependencies((current) => {
                          const next = new Set(current);
                          if (checked) next.add(dependency.id);
                          else next.delete(dependency.id);
                          return next;
                        })
                      }
                      label={dependency.title}
                    />
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              {resolution.requiresUpload && (
                <Button variant="outline" disabled={busy || !selected} onClick={() => pickJar(selected?.id)}>
                  <UploadIcon className="size-3.5" />
                  <span>上传 JAR</span>
                </Button>
              )}
              {resolution.resource && (
                <Button variant="solid" disabled={busy} onClick={() => void add()}>
                  添加{dependencies.size > 0 ? `（含 ${dependencies.size} 个依赖）` : ""}
                </Button>
              )}
            </div>
          </section>
        )}

        <input
          ref={uploadInput}
          className="sr-only"
          type="file"
          accept=".jar,application/java-archive"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void upload(file);
          }}
        />

        {busy && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
            <LoaderIcon className="size-3.5" />
          </div>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Dialog>
  );
}
