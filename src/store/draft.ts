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
};
const storageKey = "shtc:draft";
const fileCache = new Map<string, string>();

export function jsonFile<T>(files: Snapshot["files"], path: string): T | undefined {
  const text = files[path];
  if (text === undefined) return undefined;
  try { return JSON.parse(text) as T; }
  catch { return undefined; }
}

export function jsonText(value: unknown) {
  return JSON.stringify(value, null, 2) + "\n";
}

function restored(revision: string, accountId: string): FileChanges {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return {};
    const saved = JSON.parse(raw) as { revision: string; accountId: string; changes: FileChanges };
    return saved.revision === revision && saved.accountId === accountId ? saved.changes : {};
  } catch { return {}; }
}

export function useDraft(snapshot: Snapshot, accountId: string): Draft {
  const [changes, setChanges] = useState(() => restored(snapshot.revision, accountId));
  const [storageError, setStorageError] = useState<string>();
  useEffect(() => {
    try {
      if (Object.keys(changes).length === 0) sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify({ revision: snapshot.revision, accountId, changes }));
    } catch { setStorageError("草稿无法写入浏览器，刷新后将丢失"); }
  }, [changes, snapshot.revision, accountId]);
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
    snapshot, changes, files, errors, storageError,
    async baseText(path, signal) {
      const existing = cached(path);
      if (existing !== undefined) return existing;
      if (!snapshot.attachments[path]?.editable) return undefined;
      const response = await fetch(`/api/snapshot/file?revision=${encodeURIComponent(snapshot.revision)}&path=${encodeURIComponent(path)}`, { signal });
      if (!response.ok) {
        const result = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(result?.error || `请求失败（${response.status}）`);
      }
      const { text } = await response.json() as { text: string };
      fileCache.set(`${snapshot.revision}\0${path}`, text);
      return text;
    },
    patch(batch) {
      setChanges((prev) => {
        const next = { ...prev };
        for (const [path, value] of Object.entries(batch)) {
          if ((cached(path) ?? null) === value) delete next[path];
          else next[path] = value;
        }
        return next;
      });
    },
    discard: () => setChanges({}),
  };
}
