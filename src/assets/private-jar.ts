import { unzipSync } from "fflate";

const metadataNames: Record<string, true> = { "fabric.mod.json": true, "paper-plugin.yml": true, "plugin.yml": true };
const validId = /^[A-Za-z0-9_-]{1,64}$/;
const decoder = new TextDecoder("utf-8", { fatal: true });

function yamlName(bytes: Uint8Array): string | undefined {
  const match = decoder.decode(bytes).match(/^name\s*:\s*(?:["']([^"']+)["']|([^#\r\n]+?))\s*(?:#.*)?$/m);
  return (match?.[1] ?? match?.[2])?.trim();
}

export function privateJarId(bytes: Uint8Array | undefined, filename: string, sha256: string): string {
  if (bytes) {
    try {
      const files = unzipSync(bytes, {
        filter: (entry) => metadataNames[entry.name] === true && entry.originalSize <= 64 * 1024,
      });
      const fabric = files["fabric.mod.json"];
      if (fabric) {
        const metadata: unknown = JSON.parse(decoder.decode(fabric));
        const id = metadata && typeof metadata === "object" && "id" in metadata ? metadata.id : undefined;
        if (typeof id === "string" && validId.test(id)) return id;
      }
      for (const name of ["paper-plugin.yml", "plugin.yml"]) {
        const value = files[name] && yamlName(files[name]);
        if (value && validId.test(value)) return value;
      }
    } catch {
      // Invalid metadata is not a reason to reject an otherwise valid JAR.
    }
  }
  const stem = filename.replace(/\.jar$/i, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 47) || "private-jar";
  return `${stem}-${sha256.slice(0, 16)}`;
}
