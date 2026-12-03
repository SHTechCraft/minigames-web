import { useEffect, useMemo, useState } from "react";
import { validateSnapshot } from "../../shared/schema.ts";
import type { Snapshot } from "../contracts.ts";
export type { Snapshot } from "../contracts.ts";
export type FileChanges = Record<string, string | null>;
export type Draft = {
  snapshot: Snapshot;
  files: Snapshot["files"];
  changes: FileChanges;
  errors: string[];
  patch: (changes: FileChanges) => void;
  discard: () => void;
  baseText: (path: string, signal?: AbortSignal) => Promise<string | undefined>;
  storageError?: string;
  /** 基准更新时被他人改动、因而从草稿中移除的文件 */
  conflicts: string[];
  dismissConflicts: () => void;
};
type Saved = { revision: string; accountId: string; changes: FileChanges; bases?: Record<string, string | null> };
const storageKey = "shtc:draft";
const fileCache = new Map<string, string>();

export function jsonFile<T>(files: Snapshot["files"], path: string): T | undefined {
  const text = files[path];
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}

export function jsonText(value: unknown) {
  return JSON.stringify(value, null, 2) + "\n";
}

/** 文件在某个基准中的指纹：配置取正文，附件取哈希，不存在为 null。 */
function fingerprint(snapshot: Snapshot, path: string): string | null {
  if (Object.hasOwn(snapshot.files, path)) return snapshot.files[path];
  const attachment = snapshot.attachments[path];
  if (attachment) return `sha256:${attachment.sha256 ?? "?"}:${attachment.size}`;
  return null;
}

function restored(snapshot: Snapshot, accountId: string): { changes: FileChanges; conflicts: string[] } {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return { changes: {}, conflicts: [] };
    const saved = JSON.parse(raw) as Saved;
    if (saved.accountId !== accountId) return { changes: {}, conflicts: [] };
    if (saved.revision === snapshot.revision) return { changes: saved.changes, conflicts: [] };
    if (!saved.bases) return { changes: {}, conflicts: Object.keys(saved.changes) };
    // 基准已更新：仅保留他人未改动过的文件。
    const changes: FileChanges = {};
    const conflicts: string[] = [];
    for (const [path, value] of Object.entries(saved.changes)) {
      const before = saved.bases[path];
      const after = fingerprint(snapshot, path);
      if (before === undefined || before !== after || before?.startsWith("sha256:?:")) conflicts.push(path);
      else if (after !== value) changes[path] = value;
    }
    return { changes, conflicts };
  } catch {
    return { changes: {}, conflicts: [] };
  }
}

export function useDraft(snapshot: Snapshot, accountId: string): Draft {
  const [initial] = useState(() => restored(snapshot, accountId));
  const [changes, setChanges] = useState(initial.changes);
  const [conflicts, setConflicts] = useState(initial.conflicts);
  const [storageError, setStorageError] = useState<string>();
  useEffect(() => {
    try {
      if (Object.keys(changes).length === 0) sessionStorage.removeItem(storageKey);
      else {
        const bases = Object.fromEntries(Object.keys(changes).map((path) => [path, fingerprint(snapshot, path)]));
        sessionStorage.setItem(storageKey, JSON.stringify({ revision: snapshot.revision, accountId, changes, bases } satisfies Saved));
      }
      setStorageError(undefined);
    } catch {
      setStorageError("草稿无法保存到浏览器，刷新页面后将丢失");
    }
  }, [changes, snapshot, accountId]);
  const files = useMemo(() => {
    if (Object.keys(changes).length === 0) return snapshot.files;
    const next = { ...snapshot.files };
    for (const [path, value] of Object.entries(changes)) {
      if (value === null) delete next[path];
      else next[path] = value;
    }
    return next;
  }, [changes, snapshot.files]);
  const readOnly = Object.entries(snapshot.attachments)
    .filter(([, file]) => !file.editable)
    .map(([path]) => path);
  const errors = useMemo(() => validateSnapshot(files, readOnly), [files, readOnly.join("\n")]);
  const cached = (path: string) => snapshot.files[path] ?? fileCache.get(`${snapshot.revision}\0${path}`);
  return {
    snapshot,
    changes,
    files,
    errors,
    storageError,
    conflicts,
    dismissConflicts: () => setConflicts([]),
    async baseText(path, signal) {
      const existing = cached(path);
      if (existing !== undefined) return existing;
      if (!snapshot.attachments[path]?.editable) return undefined;
      const response = await fetch(
        `/api/snapshot/file?revision=${encodeURIComponent(snapshot.revision)}&path=${encodeURIComponent(path)}`,
        { signal },
      );
      if (!response.ok) {
        const result = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(result?.error || `请求失败（${response.status}）`);
      }
      const { text } = (await response.json()) as { text: string };
      fileCache.set(`${snapshot.revision}\0${path}`, text);
      return text;
    },
    patch(batch) {
      setChanges((prev) => {
        const next = { ...prev };
        for (const [path, value] of Object.entries(batch)) {
          const inBase = Object.hasOwn(snapshot.files, path) || Object.hasOwn(snapshot.attachments, path);
          const base = cached(path);
          // 未加载的附件无法比较内容，保留改动；删除只要基准里存在即有效。
          const unchanged = value === null ? !inBase : base !== undefined && base === value;
          if (unchanged) delete next[path];
          else next[path] = value;
        }
        return next;
      });
    },
    discard: () => setChanges({}),
  };
}
