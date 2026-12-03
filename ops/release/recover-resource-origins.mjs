import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { manifestKinds, manifestSchema } from "../../shared/schema.ts";

export function recoverResourceOrigins(current, original) {
  const changes = {};
  for (const kind of manifestKinds) {
    const path = `${kind}.json`;
    const manifest = manifestSchema.parse(current[path]);
    const beforeImport = manifestSchema.parse(original[path]);
    let changed = false;
    for (const [key, bundle] of Object.entries(manifest.artifacts)) {
      for (const file of bundle.files) {
        if (file.origin || file.source.type !== "file" || file.source.path !== `depend/snapshot/${kind}/${key}/${file.target}`) continue;
        const prior = beforeImport.artifacts[key]?.files.find((candidate) => candidate.target === file.target);
        if (!prior || (prior.sha256 && prior.sha256 !== file.sha256)) continue;
        file.origin = prior.origin ?? prior.source;
        changed = true;
      }
    }
    if (changed) changes[path] = `${JSON.stringify(manifest, null, 2)}\n`;
  }
  return changes;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [revision, approvedPath, originalDir] = process.argv.slice(2);
  if (!revision || !approvedPath || !originalDir) throw new Error("usage: node recover-resource-origins.mjs <approved UUID> <approved configs.json> <original pre-import manifests directory>");
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const original = Object.fromEntries(manifestKinds.map((kind) => [`${kind}.json`, json(join(originalDir, `${kind}.json`))]));
  const changes = recoverResourceOrigins(json(approvedPath), original);
  if (!Object.keys(changes).length) throw new Error("没有找到可恢复来源的快照资源");
  console.log(JSON.stringify({ revision: z.uuid().parse(revision), title: "恢复历史资源来源", changes }, null, 2));
}
