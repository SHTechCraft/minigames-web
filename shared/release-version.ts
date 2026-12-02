export const versionBumps = ["major", "minor", "patch"] as const;
export type ReleaseBump = (typeof versionBumps)[number];

export function nextReleaseVersion(version: string | null, bump: ReleaseBump): string {
  const [major, minor, patch] = version?.split(".").map(Number) ?? [0, 0, 0];
  if (![major, minor, patch].every(Number.isSafeInteger)) throw new Error("版本号无效");
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return version === null ? "1.0.0" : `${major}.${minor}.${patch + 1}`;
}
