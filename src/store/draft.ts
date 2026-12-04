import { useEffect, useMemo, useState } from "react";
import { mergeFileContent, type MergeConflict } from "../../shared/merge.ts";
import { validateSnapshot } from "../../shared/schema.ts";
import type { Snapshot } from "../contracts.ts";
export type { Snapshot } from "../contracts.ts";
export type { MergeConflict } from "../../shared/merge.ts";
export type FileChanges = Record<string, string | null>;
export type Draft = {
  snapshot: Snapshot;
  files: Snapshot["files"];
  changes: FileChanges;
  errors: string[];
  patch: (changes: FileChanges) => void;
  revert: (path: string) => void;
  discard: () => void;
  baseText: (path: string, signal?: AbortSignal) => Promise<string | undefined>;
  storageError?: string;
  /** 基准更新时 3-way merge 产生冲突的文件（不再直接丢弃） */
  conflicts: MergeConflict[];
  resolveConflict: (path: string, content: string | null) => void;
  dismissConflicts: () => void;
};
type Saved = {
  revision: string;
  accountId: string;
  changes: FileChanges;
  bases?: Record<string, string | null>;
  baseTexts?: Record<string, string | null>;
};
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

function fingerprint(snapshot: Snapshot, path: string): string | null {
  if (Object.hasOwn(snapshot.files, path)) return snapshot.files[path];
  const attachment = snapshot.attachments[path];
  if (attachment) return `sha256:${attachment.sha256 ?? "?"}:${attachment.size}`;
  return null;
}

function restored(snapshot: Snapshot, accountId: string): { changes: FileChanges; conflicts: MergeConflict[] } {
  try {
    const raw = sessionStorage.getItem(storageKey);
    if (!raw) return { changes: {}, conflicts: [] };
    const saved = JSON.parse(raw) as Saved;
    if (saved.accountId !== accountId) return { changes: {}, conflicts: [] };
    if (saved.revision === snapshot.revision) return { changes: saved.changes, conflicts: [] };

    const changes: FileChanges = {};
    const conflicts: MergeConflict[] = [];
    for (const [path, incoming] of Object.entries(saved.changes)) {
      const beforeFp = saved.bases?.[path];
      const afterFp = fingerprint(snapshot, path);

      // Untouched upstream -> keep local change cleanly
      if (beforeFp !== undefined && beforeFp === afterFp && !beforeFp?.startsWith("sha256:?:")) {
        if (afterFp !== incoming) changes[path] = incoming;
        continue;
      }

      // Attempt 3-way merge when we have text content for base & current
      const baseContent = saved.baseTexts?.[path] ?? (beforeFp && !beforeFp.startsWith("sha256:") ? beforeFp : null);
      const currentContent = Object.hasOwn(snapshot.files, path) ? snapshot.files[path] : null;
      const canMergeText = Object.hasOwn(snapshot.files, path) || !snapshot.attachments[path];

      if (canMergeText) {
        const merged = mergeFileContent(path, baseContent, currentContent, incoming, {
          current: snapshot.version ? `当前线上 v${snapshot.version}` : "当前线上版本",
          incoming: "本地草稿",
        });
        if (merged.ok) {
          if (merged.content !== currentContent) changes[path] = merged.content;
        } else {
          // Preserve local draft in changes until resolved, and surface conflict UI
          changes[path] = incoming;
          conflicts.push(merged.conflict);
        }
      } else {
        changes[path] = incoming;
        conflicts.push({
          path,
          base: baseContent,
          current: null,
          incoming,
          merged: incoming,
          reason: "线上附件已更新，请确认保留本地草稿或放弃更改",
        });
      }
    }
    return { changes, conflicts };
  } catch {
    return { changes: {}, conflicts: [] };
  }
}

export function useDraft(snapshot: Snapshot, accountId: string): Draft {
  const [initial] = useState(() => restored(snapshot, accountId));
  const [changes, setChanges] = useState(initial.changes);
  const [conflicts, setConflicts] = useState<MergeConflict[]>(initial.conflicts);
  const [storageError, setStorageError] = useState<string>();

  useEffect(() => {
    try {
      if (Object.keys(changes).length === 0) sessionStorage.removeItem(storageKey);
      else {
        const bases = Object.fromEntries(Object.keys(changes).map((path) => [path, fingerprint(snapshot, path)]));
        const baseTexts = Object.fromEntries(
          Object.keys(changes).map((path) => [
            path,
            snapshot.files[path] ?? fileCache.get(`${snapshot.revision}\0${path}`) ?? null,
          ]),
        );
        sessionStorage.setItem(
          storageKey,
          JSON.stringify({ revision: snapshot.revision, accountId, changes, bases, baseTexts } satisfies Saved),
        );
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

  const inheritedAttachments = useMemo(
    () => Object.keys(snapshot.attachments).filter((path) => !Object.hasOwn(files, path) && changes[path] !== null),
    [changes, files, snapshot.attachments],
  );
  const errors = useMemo(() => validateSnapshot(files, inheritedAttachments), [files, inheritedAttachments]);
  const cached = (path: string) => snapshot.files[path] ?? fileCache.get(`${snapshot.revision}\0${path}`);

  const patch = (batch: FileChanges) => {
    setChanges((prev) => {
      const next = { ...prev };
      for (const [path, value] of Object.entries(batch)) {
        const inBase = Object.hasOwn(snapshot.files, path) || Object.hasOwn(snapshot.attachments, path);
        const base = cached(path);
        const unchanged = value === null ? !inBase : base !== undefined && base === value;
        if (unchanged) delete next[path];
        else next[path] = value;
      }
      return next;
    });
  };

  return {
    snapshot,
    changes,
    files,
    errors,
    storageError,
    conflicts,
    resolveConflict(path, content) {
      patch({ [path]: content });
      setConflicts((prev) => prev.filter((item) => item.path !== path));
    },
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
    patch,
    revert(path) {
      setChanges((prev) => {
        if (!Object.hasOwn(prev, path)) return prev;
        const next = { ...prev };
        delete next[path];
        return next;
      });
      setConflicts((prev) => prev.filter((item) => item.path !== path));
    },
    discard: () => {
      setChanges({});
      setConflicts([]);
    },
  };
}
