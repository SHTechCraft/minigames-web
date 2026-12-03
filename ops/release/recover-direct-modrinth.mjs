import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { manifestSchema } from "../../shared/schema.ts";

const API = "https://api.modrinth.com/v2";
const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;

function timedSignal() {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}

async function json(fetcher, url) {
  const response = await fetcher(url, { signal: timedSignal(), headers: { "User-Agent": "minigames-web/recover-direct-modrinth" } });
  if (!response.ok) throw new Error(`Modrinth request failed (${response.status})`);
  return response.json();
}

function validDownloadUrl(value, project, version, filename) {
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    return url.protocol === "https:" && url.hostname === "cdn.modrinth.com" && !url.username && !url.password && !url.port && !url.search && !url.hash &&
      parts.length === 5 && parts[0] === "data" && parts[1] === project && parts[2] === "versions" &&
      parts[3] === version && parts[4] === filename;
  } catch {
    return false;
  }
}

async function verifiedSha256(fetcher, url, expectedSize) {
  if (expectedSize > MAX_DOWNLOAD_BYTES) return undefined;
  const streamTimeout = REQUEST_TIMEOUT_MS + 1_000 * Math.ceil(expectedSize / (512 * 1024));
  const response = await fetcher(url, { signal: AbortSignal.timeout(streamTimeout), redirect: "error", headers: { "User-Agent": "minigames-web/recover-direct-modrinth" } });
  if (!response.ok || !response.body) return undefined;
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) !== expectedSize) { await response.body.cancel(); return undefined; }
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > expectedSize || size > MAX_DOWNLOAD_BYTES) {
      await response.body.cancel();
      return undefined;
    }
    hash.update(chunk);
  }
  return size === expectedSize ? hash.digest("hex") : undefined;
}

async function resolveFile(fetcher, file) {
  const origin = file.origin;
  const params = new URLSearchParams({ game_versions: JSON.stringify([origin.game_version]), loaders: JSON.stringify([origin.loader]) });
  let versions;
  try {
    versions = await json(fetcher, `${API}/project/${encodeURIComponent(origin.project)}/version?${params}`);
  } catch {
    return undefined;
  }
  if (!Array.isArray(versions)) return undefined;
  for (const version of versions) {
    if (!/^[A-Za-z0-9]{8}$/.test(version?.id ?? "") || !/^[A-Za-z0-9]{8}$/.test(version?.project_id ?? "") || !Array.isArray(version.files)) continue;
    for (const candidate of version.files) {
      if (candidate?.size !== file.size || typeof candidate?.filename !== "string" ||
          !validDownloadUrl(candidate?.url, version.project_id, version.id, candidate.filename)) continue;
      try {
        if (await verifiedSha256(fetcher, candidate.url, file.size) === file.sha256) {
          return { type: "modrinth", project: version.project_id, version: version.id, filename: candidate.filename };
        }
      } catch {
        // A failed public candidate is left mapped to its existing immutable snapshot.
      }
    }
  }
}

export async function recoverDirectModrinth(approved, originsDraft, fetcher = fetch) {
  const current = manifestSchema.parse(approved["mods.json"]);
  const prior = manifestSchema.parse(JSON.parse(originsDraft.changes?.["mods.json"]));
  let mapped = 0;
  let eligible = 0;
  for (const [key, bundle] of Object.entries(current.artifacts)) {
    for (const file of bundle.files) {
      const old = prior.artifacts[key]?.files.find((candidate) => candidate.target === file.target && candidate.sha256 === file.sha256);
      if (!old || old.origin?.type !== "modrinth_latest" || file.source.type !== "file" || !file.sha256 || !file.size) continue;
      eligible++;
      const source = await resolveFile(fetcher, old);
      if (!source) { file.origin ??= old.origin; continue; }
      file.source = source;
      delete file.origin;
      mapped++;
    }
  }
  return {
    draft: {
      revision: z.uuid().parse(originsDraft.revision),
      title: "将公开 Modrinth 模组改为上游直连",
      changes: { "mods.json": `${JSON.stringify(current, null, 2)}\n` },
    },
    counts: { eligible, mapped, unmapped: eligible - mapped },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [approvedPath, originsDraftPath] = process.argv.slice(2);
  if (!approvedPath || !originsDraftPath) throw new Error("usage: node recover-direct-modrinth.mjs <approved configs.json> <prepared origins draft.json>");
  const result = await recoverDirectModrinth(
    JSON.parse(readFileSync(approvedPath, "utf8")),
    JSON.parse(readFileSync(originsDraftPath, "utf8")),
  );
  console.error(JSON.stringify(result.counts));
  console.log(JSON.stringify(result.draft, null, 2));
}
