import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

export function createOpaqueToken() {
  return randomBytes(32).toString("base64url");
}

export function createId() {
  return randomUUID();
}

export function hashToken(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function hmacIdentifier(value, key) {
  return createHmac("sha256", key).update(value, "utf8").digest("hex");
}

export function safeTokenHashMatches(token, expectedHash) {
  const actual = Buffer.from(hashToken(token), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
