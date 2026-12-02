import { editablePath } from "../shared/schema.ts";

export interface Snapshot {
  files: Record<string, string>;
  readOnly: string[];
}

interface TreeEntry {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
  size?: number;
}

interface BlobValue {
  oid: string;
  byteSize: number;
  isBinary: boolean;
  text: string | null;
}

export interface SnapshotRepository {
  owner: string;
  name: string;
  token: string;
  tree: string;
  paths?: ReadonlySet<string>;
}

const MAX_TREE_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 2_000;
const MAX_TEXT_BYTES = 512 * 1024;
const MAX_RETAINED_BYTES = 12 * 1024 * 1024;
const MAX_GRAPHQL_BYTES = 16 * 1024 * 1024;
const BLOBS_PER_QUERY = 125;
const decoder = new TextDecoder("utf-8", { fatal: true });

const headers = (token: string) => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "Content-Type": "application/json",
  "User-Agent": "minigames-web",
  "X-GitHub-Api-Version": "2022-11-28",
});

async function json<T>(response: Response, limit: number, message: string): Promise<T> {
  if (!response.ok) throw new Error(`${message} (${response.status})`);
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new Error(`${message}: payload is too large`);
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > limit) throw new Error(`${message}: payload is too large`);
  try {
    return JSON.parse(decoder.decode(buffer)) as T;
  } catch {
    throw new Error(`${message}: invalid JSON`);
  }
}

function safePath(path: string) {
  return path.length > 0 && !path.startsWith("/") && !path.includes("\\") && path.split("/").every((part) => part && part !== "." && part !== "..");
}

function secretPath(path: string) {
  return /(?:^|\/)(?:secret|secrets|private|credentials?|id_rsa)(?:[./_-]|$)|\.(?:secret|key|pem|p12|pfx)$/i.test(path);
}

function managed(path: string) {
  return editablePath(path) && !secretPath(path);
}

function priority(path: string) {
  return /^(?:cores|plugins|mods|worlds|resourcepacks)\.json$/.test(path) || /^servers\/[^/]+\.json$/.test(path) ? 0 : 1;
}

async function blobs(repo: SnapshotRepository, oids: string[]): Promise<Map<string, BlobValue>> {
  const values = new Map<string, BlobValue>();
  for (let offset = 0; offset < oids.length; offset += BLOBS_PER_QUERY) {
    const batch = oids.slice(offset, offset + BLOBS_PER_QUERY);
    const fields = batch.map((_, index) => `b${index}:object(oid:$o${index}){... on Blob{oid byteSize isBinary text}}`).join(" ");
    const variables = Object.fromEntries(batch.map((oid, index) => [`o${index}`, oid]));
    const declarations = batch.map((_, index) => `$o${index}:GitObjectID!`).join(",");
    const query = `query(${declarations},$owner:String!,$name:String!){repository(owner:$owner,name:$name){${fields}}}`;
    const response = await fetch("https://api.github.com/graphql", {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: headers(repo.token),
      body: JSON.stringify({ query, variables: { ...variables, owner: repo.owner, name: repo.name } }),
    });
    const result = await json<{ data?: { repository?: Record<string, BlobValue | null> }; errors?: { message: string }[] }>(response, MAX_GRAPHQL_BYTES, "GitHub blob query failed");
    if (result.errors?.length || !result.data?.repository) throw new Error(result.errors?.[0]?.message ?? "GitHub blob query failed");
    for (const value of Object.values(result.data.repository)) if (value) values.set(value.oid, value);
  }
  return values;
}

export async function fetchSnapshot(repo: SnapshotRepository): Promise<Snapshot> {
  if (!/^[0-9a-f]{40}$/i.test(repo.tree)) throw new Error("Invalid Git tree SHA");
  const response = await fetch(`https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}/git/trees/${repo.tree}?recursive=1`, {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    headers: headers(repo.token),
  });
  const result = await json<{ truncated?: boolean; tree?: TreeEntry[] }>(response, MAX_TREE_BYTES, "GitHub tree request failed");
  if (result.truncated || !result.tree) throw new Error("GitHub tree response is incomplete");
  if (result.tree.length > MAX_FILES) throw new Error("Repository has too many files");

  const readOnly = new Set<string>();
  const candidates: TreeEntry[] = [];
  for (const entry of result.tree) {
    if (entry.type !== "blob" || entry.mode === "120000" || !safePath(entry.path) || repo.paths && !repo.paths.has(entry.path) || entry.path.startsWith("depend/") || secretPath(entry.path)) continue;
    if (!managed(entry.path)) {
      if (entry.path.startsWith("files/")) readOnly.add(entry.path);
    } else if (!Number.isSafeInteger(entry.size) || entry.size! < 0 || entry.size! > MAX_TEXT_BYTES) {
      readOnly.add(entry.path);
    } else candidates.push(entry);
  }
  candidates.sort((a, b) => priority(a.path) - priority(b.path) || a.path.localeCompare(b.path));
  let retained = 0;
  const selected = candidates.filter((entry) => {
    if (retained + entry.size! <= MAX_RETAINED_BYTES) {
      retained += entry.size!;
      return true;
    }
    readOnly.add(entry.path);
    return false;
  });
  const values = await blobs(repo, [...new Set(selected.map(({ sha }) => sha))]);
  const files: Record<string, string> = {};
  const encoder = new TextEncoder();
  for (const entry of selected) {
    const value = values.get(entry.sha);
    if (!value || value.oid !== entry.sha || value.byteSize !== entry.size || value.isBinary || value.text === null || encoder.encode(value.text).byteLength !== entry.size || value.text.includes("\0")) {
      readOnly.add(entry.path);
      continue;
    }
    files[entry.path] = value.text;
  }
  return { files, readOnly: [...readOnly].sort() };
}
