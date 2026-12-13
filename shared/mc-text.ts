export type MinecraftTextStyle = { color?: string; bold?: boolean; italic?: boolean; underlined?: boolean; strikethrough?: boolean; obfuscated?: boolean };
export type MinecraftTextSegment = { text: string; style: MinecraftTextStyle };

const colors: Record<string, string> = { "0": "#000000", "1": "#0000aa", "2": "#00aa00", "3": "#00aaaa", "4": "#aa0000", "5": "#aa00aa", "6": "#ffaa00", "7": "#aaaaaa", "8": "#555555", "9": "#5555ff", a: "#55ff55", b: "#55ffff", c: "#ff5555", d: "#ff55ff", e: "#ffff55", f: "#ffffff" };

export function parseMinecraftText(input: string): MinecraftTextSegment[] {
  const segments: MinecraftTextSegment[] = [], style: MinecraftTextStyle = {};
  let text = "";
  const flush = () => { if (text) segments.push({ text, style: { ...style } }); text = ""; };
  for (let index = 0; index < input.length; index++) {
    if ((input[index] === "&" || input[index] === "§") && index + 1 < input.length) {
      const code = input[index + 1]!.toLowerCase();
      if (colors[code] || "klmnor".includes(code)) {
        flush(); index++;
        if (colors[code]) { for (const key of Object.keys(style) as (keyof MinecraftTextStyle)[]) delete style[key]; style.color = colors[code]; }
        else if (code === "k") style.obfuscated = true;
        else if (code === "l") style.bold = true;
        else if (code === "m") style.strikethrough = true;
        else if (code === "n") style.underlined = true;
        else if (code === "o") style.italic = true;
        else for (const key of Object.keys(style) as (keyof MinecraftTextStyle)[]) delete style[key];
        continue;
      }
    }
    text += input[index];
  }
  flush();
  return segments;
}

export type TemplateVariables = Record<"SERVER_ID" | "INSTANCE_ID" | "SERVER_PORT" | "POSTGRES_HOST" | "POSTGRES_PORT" | "POSTGRES_USER" | "POSTGRES_PASSWORD" | "POSTGRES_SSLMODE" | "RESOURCE_PACK_URL" | "RESOURCE_PACK_SHA1", string>;
export function renderVariables(text: string, variables: Partial<TemplateVariables>): string {
  return text.replace(/\$\{([A-Z0-9_]+)\}/g, (placeholder, name: string) => variables[name as keyof TemplateVariables] ?? placeholder);
}
export function unknownPlaceholders(text: string): { line: number; name: string }[] {
  const known: Record<keyof TemplateVariables, true> = { SERVER_ID: true, INSTANCE_ID: true, SERVER_PORT: true, POSTGRES_HOST: true, POSTGRES_PORT: true, POSTGRES_USER: true, POSTGRES_PASSWORD: true, POSTGRES_SSLMODE: true, RESOURCE_PACK_URL: true, RESOURCE_PACK_SHA1: true };
  const unknown: { line: number; name: string }[] = [];
  for (const [index, line] of text.split("\n").entries()) for (const match of line.matchAll(/\$\{([^}]+)\}/g)) if (!known[match[1] as keyof TemplateVariables]) unknown.push({ line: index + 1, name: match[1]! });
  return unknown;
}
