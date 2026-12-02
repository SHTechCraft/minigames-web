import { createHash, timingSafeEqual } from "node:crypto";

export const playerSecretFormat = /^[0-9a-f]{32}$/;

export function verifyPlayerSecret(salt: string, name: string, secret: string) {
  if (!playerSecretFormat.test(secret)) return false;
  // SHTCSecret uses the exact, case-sensitive Minecraft name and the first 16 digest bytes.
  const expected = createHash("sha256").update(name).update(salt).digest().subarray(0, 16);
  return timingSafeEqual(expected, Buffer.from(secret, "hex"));
}
