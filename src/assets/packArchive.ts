import { unzipSync, zipSync } from "fflate";

export type PackMetadata = { pack: { pack_format: number; supported_formats?: number | { min_inclusive: number; max_inclusive: number } }; [key: string]: unknown };
export type PreparedPack = { bytes: Uint8Array; metadata: PackMetadata; packFormat: number };

function safeName(name: string): boolean {
  return !name.startsWith("/") && !name.includes("\\") && name.split("/").every((part) => part !== ".." && part !== ".");
}

export function preparePackArchive(input: Uint8Array): PreparedPack {
  if (input.length > 500 * 1024 * 1024) throw new Error("资源包不能超过 500 MB");
  let expanded = 0; const seen = new Set<string>();
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(input, { filter: (file) => {
      if (!safeName(file.name)) throw new Error("资源包包含不安全路径");
      const name = file.name.replace(/\/$/, "");
      if (seen.has(name)) throw new Error(`资源包包含重复路径：${name}`);
      seen.add(name);
      expanded += file.originalSize;
      if (expanded > 1024 * 1024 * 1024 || file.originalSize > 500 * 1024 * 1024 || (file.size > 0 && file.originalSize / file.size > 200)) throw new Error("资源包展开后过大");
      return !file.name.endsWith("/");
    } });
  } catch (error) { if (error instanceof Error && /不安全|过大/.test(error.message)) throw error; throw new Error("不是有效的 ZIP 资源包"); }
  const names = Object.keys(files).filter((name) => !name.endsWith("/"));
  if (!names.length || names.some((name) => !safeName(name))) throw new Error("资源包包含不安全路径");
  const roots = new Set(names.map((name) => name.split("/")[0]));
  const prefix = roots.size === 1 && names.every((name) => name.includes("/")) ? `${names[0]!.split("/")[0]}/` : "";
  const metadataBytes = files[`${prefix}pack.mcmeta`];
  if (!metadataBytes) throw new Error("资源包缺少 pack.mcmeta");
  let metadata: PackMetadata;
  try { metadata = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(metadataBytes)) as PackMetadata; } catch { throw new Error("pack.mcmeta 不是有效的 UTF-8 JSON"); }
  const packFormat = metadata?.pack?.pack_format;
  if (!Number.isInteger(packFormat) || packFormat < 1) throw new Error("pack.mcmeta 缺少有效的 pack_format");
  const supported = metadata.pack.supported_formats;
  if (supported !== undefined) {
    const valid = typeof supported === "number"
      ? Number.isInteger(supported) && supported > 0
      : Array.isArray(supported)
        ? supported.length === 2 && supported.every((value) => Number.isInteger(value) && value > 0) && supported[0]! <= supported[1]!
        : Number.isInteger(supported.min_inclusive) && Number.isInteger(supported.max_inclusive) && supported.min_inclusive > 0 && supported.min_inclusive <= supported.max_inclusive;
    if (!valid) throw new Error("pack.mcmeta 的 supported_formats 无效");
  }
  const bytes = prefix ? zipSync(Object.fromEntries(names.map((name) => [name.slice(prefix.length), files[name]!]))) : input;
  return { bytes, metadata, packFormat };
}
