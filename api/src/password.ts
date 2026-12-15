import { argon2, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Argon2id password hashing with Node's built-in implementation (no native addon). Parameters follow the OWASP
 * minimum (m=19 MiB, t=2, p=1). Hashes are stored as PHC strings so parameters can be raised later; `needsRehash`
 * upgrades a hash transparently at the next successful login.
 */
export const ARGON2_PARAMS = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 } as const;
const SALT_BYTES = 16;

export function deriveKey(password: string, salt: Buffer, p: { memory: number; passes: number; parallelism: number; tagLength: number }): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    argon2("argon2id", { message: Buffer.from(password, "utf8"), nonce: salt, ...p }, (err, key) => (err ? reject(err) : resolve(key))));
}

const b64 = (b: Buffer) => b.toString("base64").replace(/=+$/, "");

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(password, salt, ARGON2_PARAMS);
  const { memory: m, passes: t, parallelism: p } = ARGON2_PARAMS;
  return `$argon2id$v=19$m=${m},t=${t},p=${p}$${b64(salt)}$${b64(key)}`;
}

interface Parsed { memory: number; passes: number; parallelism: number; salt: Buffer; hash: Buffer }
export function parsePhc(phc: string): Parsed | null {
  const m = /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]{16,})\$([A-Za-z0-9+/]{16,})$/.exec(phc);
  if (!m) return null;
  const memory = Number(m[1]), passes = Number(m[2]), parallelism = Number(m[3]);
  // Refuse absurd parameters from a tampered row (DoS) and too-weak ones.
  if (memory < 8_192 || memory > 1_048_576 || passes < 1 || passes > 20 || parallelism < 1 || parallelism > 16) return null;
  return { memory, passes, parallelism, salt: Buffer.from(m[4]!, "base64"), hash: Buffer.from(m[5]!, "base64") };
}

export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  const p = parsePhc(phc);
  if (!p) return false;
  const key = await deriveKey(password, p.salt, { memory: p.memory, passes: p.passes, parallelism: p.parallelism, tagLength: p.hash.length });
  return key.length === p.hash.length && timingSafeEqual(key, p.hash);
}

export function needsRehash(phc: string): boolean {
  const p = parsePhc(phc);
  return !p || p.memory < ARGON2_PARAMS.memory || p.passes < ARGON2_PARAMS.passes || p.hash.length !== ARGON2_PARAMS.tagLength;
}

/** Verifying against this keeps the response time of an unknown username equal to a wrong password. */
let dummy: Promise<string> | null = null;
export async function burnDummyVerify(password: string): Promise<void> {
  dummy ??= hashPassword(randomBytes(24).toString("base64url"));
  await verifyPassword(password, await dummy);
}
