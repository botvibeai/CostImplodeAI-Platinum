const CLIENT_KEY_PREFIX = "ci_live_";
const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += BASE64URL_ALPHABET.charAt(b0 >> 2);
    out += BASE64URL_ALPHABET.charAt(((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4));
    if (b1 !== undefined) {
      out += BASE64URL_ALPHABET.charAt(((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6));
    }
    if (b2 !== undefined) {
      out += BASE64URL_ALPHABET.charAt(b2 & 0x3f);
    }
  }
  return out;
}

/** Random id with a readable prefix, e.g. `req_3f9a...`. */
export function newId(prefix: string): string {
  return `${prefix}_${bytesToHex(randomBytes(12))}`;
}

export interface GeneratedClientKey {
  key: string;
  prefix: string;
}

/** `ci_live_` + 32 random bytes, URL-safe. Show `key` once; store only its hash. */
export function generateClientKey(): GeneratedClientKey {
  const key = `${CLIENT_KEY_PREFIX}${bytesToBase64Url(randomBytes(32))}`;
  return { key, prefix: displayKeyPrefix(key) };
}

/** First 12 characters, safe to show in lists: `ci_live_` + 4 characters. */
export function displayKeyPrefix(key: string): string {
  return key.slice(0, CLIENT_KEY_PREFIX.length + 4);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return bytesToHex(new Uint8Array(digest));
}

/** Hash a client API key for storage and lookup. */
export async function hashClientKey(key: string): Promise<string> {
  return sha256Hex(key);
}

/** Constant-time string compare for tokens. */
export function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  const length = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < length; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}
