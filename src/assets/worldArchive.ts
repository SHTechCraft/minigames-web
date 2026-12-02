import { Gunzip, gzipSync, unzipSync } from "fflate";
import { Decompress } from "fzstd";

export type WorldEntry = { name: string; data: Uint8Array };
const MAX_ARCHIVE = 500 * 1024 * 1024, MAX_EXPANDED = 1024 * 1024 * 1024;
const ignored = /^(?:playerdata|stats|advancements)(?:\/|$)|^(?:session\.lock|uid\.dat|\.DS_Store|\._[^/]*)$/;

function clean(name: string): string {
  const value = name.replace(/^\.\//, "");
  if (!value || value.startsWith("/") || value.includes("\\") || value.split("/").some((part) => part === ".." || part === ".")) throw new Error("世界包含不安全路径");
  return value.replace(/\/$/, "");
}

function tarEntries(bytes: Uint8Array): WorldEntry[] {
  const entries: WorldEntry[] = [], seen = new Set<string>();
  for (let offset = 0; offset + 512 <= bytes.length;) {
    const header = bytes.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const text = (start: number, length: number) => new TextDecoder().decode(header.subarray(start, start + length)).replace(/\0.*$/, "");
    const name = clean(`${text(345, 155) ? `${text(345, 155)}/` : ""}${text(0, 100)}`);
    const size = Number.parseInt(text(124, 12).trim() || "0", 8), type = header[156];
    if (!Number.isSafeInteger(size) || size < 0 || offset + 512 + size > bytes.length) throw new Error("TAR 文件已损坏");
    if (seen.has(name)) throw new Error(`世界包含重复路径：${name}`);
    seen.add(name);
    if (type === 0 || type === 48) entries.push({ name, data: bytes.slice(offset + 512, offset + 512 + size) });
    else if (type !== 53) throw new Error(`世界包含非普通文件：${name}`);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return entries;
}

function normalized(entries: WorldEntry[]): WorldEntry[] {
  if (!entries.length) throw new Error("世界归档为空");
  const names = entries.map((entry) => clean(entry.name));
  const allLevels = names.filter((name) => name === "level.dat" || name.endsWith("/level.dat"));
  const namedWorld = allLevels.filter((name) => name === "world/level.dat" || name.endsWith("/world/level.dat"));
  const levels = namedWorld.length === 1 ? namedWorld : allLevels;
  if (levels.length !== 1) throw new Error(levels.length ? "世界包含多个 level.dat" : "未找到世界根目录 level.dat");
  const root = levels[0]!.slice(0, -"level.dat".length), result: WorldEntry[] = [], seen = new Set<string>();
  entries.forEach((entry, index) => {
    const name = names[index]!;
    if (!name.startsWith(root)) return;
    const relative = name.slice(root.length);
    if (!relative || ignored.test(relative) || /(?:^|\/)(?:\.DS_Store|\._[^/]*)$/.test(relative) || /^(?:world_nether|world_the_end)(?:\/|$)/.test(relative)) return;
    const output = `world/${relative}`;
    if (seen.has(output)) throw new Error(`世界包含重复路径：${output}`);
    seen.add(output); result.push({ name: output, data: entry.data });
  });
  return result;
}

function writeOctal(target: Uint8Array, offset: number, length: number, value: number) {
  target.set(new TextEncoder().encode(value.toString(8).padStart(length - 1, "0") + "\0"), offset);
}

function encodeTar(entries: WorldEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const entry of entries) {
    if (new TextEncoder().encode(entry.name).length > 100) throw new Error(`世界路径过长：${entry.name}`);
    const header = new Uint8Array(512); header.set(new TextEncoder().encode(entry.name));
    writeOctal(header, 100, 8, 0o644); writeOctal(header, 108, 8, 0); writeOctal(header, 116, 8, 0); writeOctal(header, 124, 12, entry.data.length); writeOctal(header, 136, 12, 0);
    header.fill(32, 148, 156); header[156] = 48; header.set(new TextEncoder().encode("ustar\0"), 257); header.set(new TextEncoder().encode("00"), 263);
    writeOctal(header, 148, 8, header.reduce((sum, byte) => sum + byte, 0));
    chunks.push(header, entry.data, new Uint8Array((512 - entry.data.length % 512) % 512));
  }
  chunks.push(new Uint8Array(1024));
  const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0), output = new Uint8Array(size);
  let offset = 0; for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}

function zipEntries(bytes: Uint8Array): WorldEntry[] {
  let expanded = 0;
  const seen = new Set<string>();
  const files = unzipSync(bytes, { filter: (file) => {
    const name = clean(file.name);
    if (seen.has(name)) throw new Error(`世界包含重复路径：${name}`);
    seen.add(name); expanded += file.originalSize;
    if (expanded > MAX_EXPANDED || file.originalSize > MAX_ARCHIVE || (file.size > 0 && file.originalSize / file.size > 200)) throw new Error("ZIP 展开后过大");
    return !file.name.endsWith("/");
  } });
  return Object.entries(files).map(([name, data]) => ({ name: clean(name), data }));
}

async function zstdBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []; let size = 0;
  const decoder = new Decompress((chunk) => { size += chunk.length; if (size > MAX_EXPANDED) throw new Error("Zstandard 展开后过大"); chunks.push(chunk.slice()); });
  for (let offset = 0; offset < bytes.length; offset += 1024 * 1024) decoder.push(bytes.subarray(offset, offset + 1024 * 1024), offset + 1024 * 1024 >= bytes.length);
  const output = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}

async function gunzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const chunks: Uint8Array[] = []; let size = 0;
  const decoder = new Gunzip((chunk) => { size += chunk.length; if (size > MAX_EXPANDED) throw new Error("Gzip 展开后过大"); chunks.push(chunk.slice()); });
  for (let offset = 0; offset < bytes.length; offset += 1024 * 1024) decoder.push(bytes.subarray(offset, offset + 1024 * 1024), offset + 1024 * 1024 >= bytes.length);
  const output = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
  return output;
}

export async function prepareWorldFile(file: File): Promise<Blob> {
  if (file.size > MAX_ARCHIVE) throw new Error("世界归档不能超过 500 MB");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let entries: WorldEntry[];
  if (file.name.endsWith(".zip")) entries = zipEntries(bytes);
  else if (file.name.endsWith(".tar.gz")) entries = tarEntries(await gunzipBytes(bytes));
  else if (file.name.endsWith(".tar.zst")) entries = tarEntries(await zstdBytes(bytes));
  else throw new Error("仅支持 .zip、.tar.gz 或 .tar.zst");
  return new Blob([gzipSync(encodeTar(normalized(entries)), { level: 6, mtime: 0 }) as Uint8Array<ArrayBuffer>], { type: "application/gzip" });
}

export async function prepareWorldDirectory(files: File[]): Promise<Blob> {
  if (files.reduce((size, file) => size + file.size, 0) > MAX_EXPANDED) throw new Error("世界目录不能超过 1 GiB");
  const entries = await Promise.all(files.map(async (file) => ({ name: clean(file.webkitRelativePath || file.name), data: new Uint8Array(await file.arrayBuffer()) })));
  return new Blob([gzipSync(encodeTar(normalized(entries)), { level: 6, mtime: 0 }) as Uint8Array<ArrayBuffer>], { type: "application/gzip" });
}
