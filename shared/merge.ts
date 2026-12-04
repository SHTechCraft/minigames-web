export type MergeConflict = {
  path: string;
  base: string | null;
  current: string | null;
  incoming: string | null;
  merged: string | null;
  reason: string;
};

export type MergeResult =
  | { ok: true; content: string | null }
  | { ok: false; conflict: MergeConflict };

type Hunk = {
  baseStart: number;
  baseEnd: number;
  replacement: string[];
};

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function joinLines(lines: string[], trailingNewline: boolean): string {
  if (lines.length === 0) return "";
  return lines.join("\n") + (trailingNewline ? "\n" : "");
}

function extractHunks(base: string, target: string): Hunk[] {
  const a = splitLines(base);
  const b = splitLines(target);

  // Trim identical prefix and suffix for speed on large config files
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  if (aMid.length === 0 && bMid.length === 0) return [];

  // Guard against extreme pathological sizes: fall back to a single replacement hunk
  if (aMid.length * bMid.length > 4_000_000) {
    return [{ baseStart: prefix, baseEnd: a.length - suffix, replacement: bMid }];
  }

  const n = aMid.length;
  const m = bMid.length;
  const dp: Int32Array[] = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (aMid[i] === bMid[j]) dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      else dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }

  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  let pendingStart: number | null = null;
  let pendingEnd = 0;
  let pendingReplacement: string[] = [];

  const flush = () => {
    if (pendingStart !== null) {
      hunks.push({ baseStart: pendingStart, baseEnd: pendingEnd, replacement: pendingReplacement });
      pendingStart = null;
      pendingReplacement = [];
    }
  };

  while (i < n || j < m) {
    if (i < n && j < m && aMid[i] === bMid[j]) {
      flush();
      i++;
      j++;
    } else if (i < n && (j === m || dp[i + 1]![j]! >= dp[i]![j + 1]!)) {
      if (pendingStart === null) {
        pendingStart = prefix + i;
        pendingEnd = prefix + i;
      }
      i++;
      pendingEnd = prefix + i;
    } else {
      if (pendingStart === null) {
        pendingStart = prefix + i;
        pendingEnd = prefix + i;
      }
      pendingReplacement.push(bMid[j]!);
      j++;
    }
  }
  flush();
  return hunks;
}

function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

function hunksOverlap(a: Hunk, b: Hunk): boolean {
  if (a.baseStart === a.baseEnd && b.baseStart === b.baseEnd) {
    return a.baseStart === b.baseStart;
  }
  if (a.baseStart === a.baseEnd) {
    return a.baseStart >= b.baseStart && a.baseStart <= b.baseEnd;
  }
  if (b.baseStart === b.baseEnd) {
    return b.baseStart >= a.baseStart && b.baseStart <= a.baseEnd;
  }
  return a.baseStart < b.baseEnd && b.baseStart < a.baseEnd;
}

function applyHunkRange(baseLines: string[], start: number, end: number, hunks: Hunk[]): string[] {
  const out: string[] = [];
  let cursor = start;
  for (const hunk of hunks) {
    if (hunk.baseStart > cursor) out.push(...baseLines.slice(cursor, hunk.baseStart));
    out.push(...hunk.replacement);
    cursor = hunk.baseEnd;
  }
  if (end > cursor) out.push(...baseLines.slice(cursor, end));
  return out;
}

export function mergeTextThreeWay(
  base: string,
  current: string,
  incoming: string,
  labels = { current: "当前线上版本", incoming: "待合并版本" },
): { ok: boolean; text: string } {
  if (current === incoming) return { ok: true, text: current };
  if (base === current) return { ok: true, text: incoming };
  if (base === incoming) return { ok: true, text: current };

  const baseLines = splitLines(base);
  const currentHunks = extractHunks(base, current);
  const incomingHunks = extractHunks(base, incoming);
  const trailingNewline = current.endsWith("\n") || incoming.endsWith("\n");

  const out: string[] = [];
  let cursor = 0;
  let ci = 0;
  let ii = 0;
  let hasConflict = false;

  while (ci < currentHunks.length || ii < incomingHunks.length) {
    const ch = currentHunks[ci];
    const ih = incomingHunks[ii];

    if (ch && (!ih || (ch.baseEnd < ih.baseStart && !hunksOverlap(ch, ih)))) {
      if (ch.baseStart > cursor) out.push(...baseLines.slice(cursor, ch.baseStart));
      out.push(...ch.replacement);
      cursor = ch.baseEnd;
      ci++;
      continue;
    }

    if (ih && (!ch || (ih.baseEnd < ch.baseStart && !hunksOverlap(ch, ih)))) {
      if (ih.baseStart > cursor) out.push(...baseLines.slice(cursor, ih.baseStart));
      out.push(...ih.replacement);
      cursor = ih.baseEnd;
      ii++;
      continue;
    }

    // Collect maximal overlapping cluster of hunks from both sides
    const cCluster: Hunk[] = [ch!];
    const iCluster: Hunk[] = [ih!];
    let clusterStart = Math.min(ch!.baseStart, ih!.baseStart);
    let clusterEnd = Math.max(ch!.baseEnd, ih!.baseEnd);
    ci++;
    ii++;

    let expanded = true;
    while (expanded) {
      expanded = false;
      while (ci < currentHunks.length && currentHunks[ci]!.baseStart <= clusterEnd) {
        const next = currentHunks[ci++]!;
        cCluster.push(next);
        clusterStart = Math.min(clusterStart, next.baseStart);
        clusterEnd = Math.max(clusterEnd, next.baseEnd);
        expanded = true;
      }
      while (ii < incomingHunks.length && incomingHunks[ii]!.baseStart <= clusterEnd) {
        const next = incomingHunks[ii++]!;
        iCluster.push(next);
        clusterStart = Math.min(clusterStart, next.baseStart);
        clusterEnd = Math.max(clusterEnd, next.baseEnd);
        expanded = true;
      }
    }

    if (clusterStart > cursor) out.push(...baseLines.slice(cursor, clusterStart));
    const currentChunk = applyHunkRange(baseLines, clusterStart, clusterEnd, cCluster);
    const incomingChunk = applyHunkRange(baseLines, clusterStart, clusterEnd, iCluster);

    if (sameLines(currentChunk, incomingChunk)) {
      out.push(...currentChunk);
    } else {
      hasConflict = true;
      out.push(`<<<<<<< ${labels.current}`);
      out.push(...currentChunk);
      out.push("=======");
      out.push(...incomingChunk);
      out.push(`>>>>>>> ${labels.incoming}`);
    }
    cursor = clusterEnd;
  }

  if (cursor < baseLines.length) out.push(...baseLines.slice(cursor));
  return { ok: !hasConflict, text: joinLines(out, trailingNewline) };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeJsonValue(
  base: unknown,
  current: unknown,
  incoming: unknown,
): { ok: true; value: unknown } | { ok: false } {
  if (deepEqual(current, incoming)) return { ok: true, value: current };
  if (deepEqual(base, current)) return { ok: true, value: incoming };
  if (deepEqual(base, incoming)) return { ok: true, value: current };

  if (isPlainObject(base) && isPlainObject(current) && isPlainObject(incoming)) {
    const keys = new Set([...Object.keys(base), ...Object.keys(current), ...Object.keys(incoming)]);
    const merged: Record<string, unknown> = {};
    for (const key of keys) {
      const inBase = Object.hasOwn(base, key);
      const inCurrent = Object.hasOwn(current, key);
      const inIncoming = Object.hasOwn(incoming, key);

      if (!inCurrent && !inIncoming) continue;
      if (inBase && !inCurrent && deepEqual(base[key], incoming[key])) continue;
      if (inBase && !inIncoming && deepEqual(base[key], current[key])) continue;
      if (!inBase && inCurrent && !inIncoming) {
        merged[key] = current[key];
        continue;
      }
      if (!inBase && !inCurrent && inIncoming) {
        merged[key] = incoming[key];
        continue;
      }
      if (!inCurrent || !inIncoming) return { ok: false };

      const child = mergeJsonValue(inBase ? base[key] : undefined, current[key], incoming[key]);
      if (!child.ok) return { ok: false };
      merged[key] = child.value;
    }
    return { ok: true, value: merged };
  }

  return { ok: false };
}

export function mergeFileContent(
  path: string,
  base: string | null,
  current: string | null,
  incoming: string | null,
  labels?: { current: string; incoming: string },
): MergeResult {
  if (current === incoming) return { ok: true, content: current };
  if (base === current) return { ok: true, content: incoming };
  if (base === incoming) return { ok: true, content: current };

  if (current === null || incoming === null) {
    return {
      ok: false,
      conflict: {
        path,
        base,
        current,
        incoming,
        merged: incoming ?? current,
        reason: current === null ? "当前线上已删除此文件，但待合并版本对其有修改" : "待合并版本删除了此文件，但当前线上对其有修改",
      },
    };
  }

  // Try structured JSON 3-way merge first for .json files
  if (path.endsWith(".json") && base !== null) {
    try {
      const parsedBase = JSON.parse(base);
      const parsedCurrent = JSON.parse(current);
      const parsedIncoming = JSON.parse(incoming);
      const jsonMerged = mergeJsonValue(parsedBase, parsedCurrent, parsedIncoming);
      if (jsonMerged.ok) {
        return { ok: true, content: `${JSON.stringify(jsonMerged.value, null, 2)}\n` };
      }
    } catch {
      // Fall through to line-level merge
    }
  }

  const textMerged = mergeTextThreeWay(base ?? "", current, incoming, labels);
  if (textMerged.ok) return { ok: true, content: textMerged.text };

  return {
    ok: false,
    conflict: {
      path,
      base,
      current,
      incoming,
      merged: textMerged.text,
      reason: "同一位置在两个版本中均有不同修改",
    },
  };
}
