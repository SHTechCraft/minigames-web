import type { ResourcePack } from "./schema.ts";

export type PackReference = { url: string; sha1: string | null };

export function readPackReference(properties?: Record<string, string>): PackReference | undefined {
  const raw = properties?.["resource-pack"]?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw.replace(/^(https?)\\:/i, "$1:"));
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return undefined;
    url.hash = "";
    const sha1 = properties?.["resource-pack-sha1"]?.trim().toLowerCase();
    return { url: url.href, sha1: sha1 && /^[a-f0-9]{40}$/.test(sha1) ? sha1 : null };
  } catch { return undefined; }
}

export function packReferenceKey(ref: PackReference): string {
  return `${ref.url}\n${ref.sha1 ?? ""}`;
}

export function findRegisteredPack(packs: Record<string, ResourcePack>, ref: PackReference): string | undefined {
  if (!ref.sha1) return undefined;
  return Object.keys(packs).find((id) => packs[id].url === ref.url && packs[id].sha1 === ref.sha1);
}
