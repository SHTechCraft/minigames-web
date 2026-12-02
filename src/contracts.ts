import type { Draft } from "./store/draft.ts";

export type PageProps = {
  draft: Draft;
  primaryAllowed: boolean;
  navigate: (path: string) => void;
  search: URLSearchParams;
};
