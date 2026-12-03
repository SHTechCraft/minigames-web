import type { Draft } from "./store/draft.ts";

export type Permissions = {
  canView: boolean;
  canEdit: boolean;
  canApprove: boolean;
  canManagePermissions: boolean;
};

export type Snapshot = {
  revision: string;
  version: string | null;
  files: Record<string, string>;
  attachments: Record<string, { size: number; sha256?: string; editable: boolean }>;
};

export type PageProps = {
  draft: Draft;
  canEdit: boolean;
  canApprove: boolean;
  navigate: (path: string, options?: { replace?: boolean }) => void;
  search: URLSearchParams;
};
