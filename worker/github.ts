import { HTTPException } from "hono/http-exception";
import { editablePath, validateSnapshot } from "../shared/schema.ts";
import { fetchSnapshot, type Snapshot } from "./snapshot.ts";

export interface GithubEnv { GITHUB_REPOSITORY: string }
export interface Repository { owner: string; name: string; token: string; branch: string; revision: string; tree: string }
export interface ChangeSummary { number: number; title: string; state: "open" | "closed"; merged: boolean; head: string; updatedAt: string }
export interface ChangeDetail extends ChangeSummary { check: string | null; files: { path: string; patch: string }[]; summary: string | null; canApprove: boolean; canMerge: boolean; url: string }
interface Pull { number: number; title: string; state: "open" | "closed"; merged: boolean; merge_commit_sha: string | null; head: { sha: string; ref: string; repo: { full_name: string } | null }; base: { ref: string }; updated_at: string; html_url: string; user: { login: string } }

export class GithubError extends HTTPException {
  constructor(status: 400 | 401 | 403 | 404 | 409 | 422 | 502, message: string) { super(status, { message }); }
}

const requestHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "minigames-web", "X-GitHub-Api-Version": "2022-11-28" });

async function api<T>(repo: Pick<Repository, "token">, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`https://api.github.com${path}`, { ...init, redirect: "error", signal: AbortSignal.timeout(15_000), headers: { ...requestHeaders(repo.token), ...init.headers } });
  const data = await response.json().catch(() => null) as (T & { message?: string }) | null;
  if (!response.ok) throw new GithubError(response.status === 401 ? 401 : response.status === 403 ? 403 : response.status === 404 ? 404 : response.status === 409 ? 409 : response.status === 422 ? 422 : 502, data?.message ?? `GitHub request failed (${response.status})`);
  return data as T;
}


async function validationRun(repo: Repository, head: string) {
  const result = await api<{ workflow_runs: { id: number; path: string; event: string; head_sha: string; run_attempt: number; status: string; conclusion: string | null }[] }>(repo, `/repos/${repo.owner}/${repo.name}/actions/runs?event=pull_request&head_sha=${encodeURIComponent(head)}&per_page=100`);
  return result.workflow_runs.filter((run) => run.path === ".github/workflows/validate.yml" && run.event === "pull_request" && run.head_sha === head).sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt)[0];
}

export async function authorize(env: GithubEnv, token: string): Promise<Repository> {
  const match = /^([^/]+)\/([^/]+)$/.exec(env.GITHUB_REPOSITORY);
  if (!match) throw new GithubError(502, "GITHUB_REPOSITORY must be owner/name");
  const query = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){viewerPermission defaultBranchRef{name target{... on Commit{oid tree{oid}}}}}}`;
  const response = await fetch("https://api.github.com/graphql", { method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000), headers: requestHeaders(token), body: JSON.stringify({ query, variables: { owner: match[1], name: match[2] } }) });
  const result = await response.json() as { data?: { repository?: { viewerPermission: string; defaultBranchRef?: { name: string; target: { oid: string; tree: { oid: string } } } } }; errors?: { message: string }[] };
  if (!response.ok || result.errors?.length) throw new GithubError(response.status === 401 ? 401 : response.status === 403 ? 403 : 502, result.errors?.[0]?.message ?? "GitHub authorization failed");
  const repository = result.data?.repository;
  if (!repository?.defaultBranchRef) throw new GithubError(404, "Repository or default branch not found");
  if (!new Set(["ADMIN", "MAINTAIN"]).has(repository.viewerPermission)) throw new GithubError(403, "Repository maintainer permission required");
  return { owner: match[1], name: match[2], token, branch: repository.defaultBranchRef.name, revision: repository.defaultBranchRef.target.oid, tree: repository.defaultBranchRef.target.tree.oid };
}

export async function getSnapshot(repo: Repository): Promise<Snapshot & { branch: string; revision: string }> {
  return { branch: repo.branch, revision: repo.revision, ...await fetchSnapshot(repo) };
}

export async function listChanges(repo: Repository): Promise<{ changes: ChangeSummary[] }> {
  const fullName = `${repo.owner}/${repo.name}`.toLowerCase();
  const pulls = await api<{ number: number; title: string; state: "open" | "closed"; merged_at: string | null; head: { sha: string; ref: string; repo: { full_name: string } | null }; updated_at: string }[]>(repo, `/repos/${repo.owner}/${repo.name}/pulls?state=all&per_page=100`);
  return { changes: pulls.filter((item) => item.head.ref.startsWith("console/") && item.head.repo?.full_name.toLowerCase() === fullName).map((item) => ({ number: item.number, title: item.title, state: item.state, merged: item.merged_at !== null, head: item.head.sha, updatedAt: item.updated_at })) };
}

async function pull(repo: Repository, number: number) {
  return api<Pull>(repo, `/repos/${repo.owner}/${repo.name}/pulls/${number}`);
}

function eligible(repo: Repository, item: Pull) {
  return item.base.ref === repo.branch && item.head.ref.startsWith("console/") && item.head.repo?.full_name.toLowerCase() === `${repo.owner}/${repo.name}`.toLowerCase();
}

export async function getChange(repo: Repository, number: number, login?: string): Promise<ChangeDetail> {
  const item = await pull(repo, number);
  const [files, check, reviews, comments] = await Promise.all([
    api<{ filename: string; patch?: string }[]>(repo, `/repos/${repo.owner}/${repo.name}/pulls/${number}/files?per_page=100`), validationRun(repo, item.head.sha),
    api<{ user: { login: string }; state: string }[]>(repo, `/repos/${repo.owner}/${repo.name}/pulls/${number}/reviews?per_page=100`),
    api<{ body: string }[]>(repo, `/repos/${repo.owner}/${repo.name}/issues/${number}/comments?per_page=100`),
  ]);
  const marker = "<!-- shtechcraft-validation -->";
  const summary = comments.findLast((comment) => comment.body.includes(marker))?.body.replace(marker, "").trim() || null;
  const allowed = eligible(repo, item);
  return { number, title: item.title, state: item.state, merged: item.merged, head: item.head.sha, updatedAt: item.updated_at, check: check ? check.conclusion ?? check.status : null, files: files.map((file) => ({ path: file.filename, patch: file.patch ?? "" })), summary, canApprove: allowed && item.state === "open" && !!login && login !== item.user.login && !reviews.some((review) => review.user.login === login && review.state === "APPROVED"), canMerge: allowed && item.state === "open" && check?.status === "completed" && check.conclusion === "success", url: item.html_url };
}

async function current(repo: Repository) { return authorize({ GITHUB_REPOSITORY: `${repo.owner}/${repo.name}` }, repo.token); }

export async function openChange(repo: Repository, input: { revision: string; title: string; changes: Record<string, string | null> }, existing?: Snapshot): Promise<number> {
  const latest = await current(repo);
  if (input.revision !== latest.revision) throw new GithubError(409, "Snapshot is stale");
  const entries = Object.entries(input.changes);
  if (!entries.length || entries.some(([path]) => !editablePath(path))) throw new GithubError(422, "Change contains a non-editable path");
  const snapshot = existing ?? await getSnapshot(latest);
  if (entries.some(([path, value]) => snapshot.readOnly.includes(path) || value === null && (!(path in snapshot.files) || /^servers\/(?:Proxy|Lobby)\.json$/i.test(path)))) {
    throw new GithubError(422, "Cannot modify a read-only or missing file, or delete a core entry server");
  }
  for (const [path, value] of entries) {
    if (value === null) delete snapshot.files[path];
    else snapshot.files[path] = value;
  }
  const errors = validateSnapshot(snapshot.files, snapshot.readOnly);
  if (errors.length) throw new GithubError(422, errors.join("\n"));
  const branch = `console/${crypto.randomUUID()}`;
  await api(repo, `/repos/${repo.owner}/${repo.name}/git/refs`, { method: "POST", body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: latest.revision }) });
  try {
    const tree = await api<{ sha: string }>(repo, `/repos/${repo.owner}/${repo.name}/git/trees`, { method: "POST", body: JSON.stringify({ base_tree: latest.tree, tree: entries.map(([path, value]) => value === null ? { path, mode: "100644", type: "blob", sha: null } : { path, mode: "100644", type: "blob", content: value }) }) });
    const commit = await api<{ sha: string }>(repo, `/repos/${repo.owner}/${repo.name}/git/commits`, { method: "POST", body: JSON.stringify({ message: input.title, tree: tree.sha, parents: [latest.revision] }) });
    if ((await current(repo)).revision !== latest.revision) throw new GithubError(409, "Snapshot became stale while creating the change");
    const updated = await api<{ object: { sha: string } }>(repo, `/repos/${repo.owner}/${repo.name}/git/refs/heads/${encodeURIComponent(branch)}`, { method: "PATCH", body: JSON.stringify({ sha: commit.sha, force: false }) });
    if (updated.object.sha !== commit.sha) throw new GithubError(409, "GitHub did not update the change branch");
    const created = await api<{ number: number }>(repo, `/repos/${repo.owner}/${repo.name}/pulls`, { method: "POST", body: JSON.stringify({ title: input.title, head: branch, base: latest.branch, body: "Created by the minigames console." }) });
    return created.number;
  } catch (error) {
    await api(repo, `/repos/${repo.owner}/${repo.name}/git/refs/heads/${encodeURIComponent(branch)}`, { method: "DELETE" }).catch(() => undefined);
    throw error;
  }
}

export async function reviewChange(repo: Repository, number: number, action: "approve" | "close" | "merge", head: string): Promise<{ ok: true }> {
  const item = await pull(repo, number);
  if (item.state !== "open" || item.head.sha !== head || !eligible(repo, item)) throw new GithubError(409, "Pull request changed or is not eligible");
  if (action === "approve") {
    const result = await api<{ state: string }>(repo, `/repos/${repo.owner}/${repo.name}/pulls/${number}/reviews`, { method: "POST", body: JSON.stringify({ event: "APPROVE", commit_id: head }) });
    if (result.state !== "APPROVED") throw new GithubError(409, "GitHub did not approve the pull request");
  } else if (action === "close") {
    const result = await api<{ state: string }>(repo, `/repos/${repo.owner}/${repo.name}/pulls/${number}`, { method: "PATCH", body: JSON.stringify({ state: "closed" }) });
    if (result.state !== "closed") throw new GithubError(409, "GitHub did not close the pull request");
  } else {
    const validate = await validationRun(repo, head);
    if (!validate || validate.status !== "completed" || validate.conclusion !== "success") throw new GithubError(409, "validate.yml has not succeeded for this revision");
    const result = await api<{ merged: boolean; message: string }>(repo, `/repos/${repo.owner}/${repo.name}/pulls/${number}/merge`, { method: "PUT", body: JSON.stringify({ sha: head }) });
    if (!result.merged) throw new GithubError(409, result.message || "GitHub did not merge the pull request");
  }
  return { ok: true };
}

export async function rollbackChange(repo: Repository, number: number, input: { revision: string }): Promise<number> {
  const latest = await current(repo);
  if (latest.revision !== input.revision) throw new GithubError(409, "Snapshot is stale");
  const item = await pull(repo, number);
  if (!item.merged || !item.merge_commit_sha || !eligible(repo, item)) throw new GithubError(422, "Only eligible merged changes can be rolled back");
  const commit = await api<{ tree: { sha: string }; parents: { sha: string }[] }>(repo, `/repos/${repo.owner}/${repo.name}/git/commits/${item.merge_commit_sha}`);
  if (!commit.parents[0]) throw new GithubError(422, "Merge commit has no parent");
  const parent = await api<{ tree: { sha: string } }>(repo, `/repos/${repo.owner}/${repo.name}/git/commits/${commit.parents[0].sha}`);
  const changed = await api<{ filename: string }[]>(repo, `/repos/${repo.owner}/${repo.name}/pulls/${number}/files?per_page=100`);
  const paths = new Set(changed.map((file) => file.filename));
  if (!paths.size || [...paths].some((path) => !editablePath(path))) throw new GithubError(422, "Pull request contains paths that cannot be rolled back");
  const [before, merged, now] = await Promise.all([
    fetchSnapshot({ ...repo, tree: parent.tree.sha, paths }),
    fetchSnapshot({ ...repo, tree: commit.tree.sha, paths }),
    getSnapshot(latest),
  ]);
  if ([...paths].some((path) => merged.files[path] !== now.files[path] || before.readOnly.includes(path) || merged.readOnly.includes(path) || now.readOnly.includes(path))) throw new GithubError(409, "Changed files no longer match the merged revision");
  return openChange(latest, { revision: latest.revision, title: `Rollback #${number}: ${item.title}`, changes: Object.fromEntries([...paths].map((path) => [path, before.files[path] ?? null])) }, now);
}
