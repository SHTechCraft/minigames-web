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
  storageError?: string;
};
const storageKey = "shtc:draft";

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
  const errors = useMemo(() => validateSnapshot(files, snapshot.readOnly), [files, snapshot.readOnly]);
  return {
    snapshot, changes, files, errors, storageError,
    patch(batch) {
      setChanges((prev) => {
        const next = { ...prev };
        for (const [path, value] of Object.entries(batch)) {
          if ((snapshot.files[path] ?? null) === value) delete next[path];
          else next[path] = value;
        }
        return next;
      });
    },
    discard: () => setChanges({}),
  };
}
