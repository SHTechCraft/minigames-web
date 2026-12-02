import type { Draft } from "./store/draft.ts";

export type Permissions = {
  canView: boolean;
  canEdit: boolean;
  canApprove: boolean;
  canManagePermissions: boolean;
};

export type Snapshot = {
  revision: string;
  files: Record<string, string>;
  readOnly: string[];
};

export type PageProps = {
  draft: Draft;
  canEdit: boolean;
  canApprove: boolean;
  navigate: (path: string) => void;
  search: URLSearchParams;
};
