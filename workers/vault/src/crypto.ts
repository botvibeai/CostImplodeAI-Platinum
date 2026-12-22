/**
 * Envelope encryption for provider keys.
 *
 * - KEK: 32 random bytes, stored in Secrets Store, bound only to Vault.
 * - DEK: fresh 32 random bytes per saved provider key.
 * - Provider key: AES-256-GCM under the DEK.
 * - DEK: AES-256-GCM under the KEK ("wrapped").
 * - AAD on both layers is `${workspaceId}:${provider}`, so a row copied to
 *   another workspace (or another provider column) fails to decrypt.
 */

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const IV_BYTES = 12;
const KEY_BYTES = 32;

export interface EncryptedKeyRecord {
  ciphertext: string;
  iv: string;
  wrappedDek: string;
  dekIv: string;
}

function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(length));
  crypto.getRandomValues(bytes);
  return bytes;
}

export function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += BASE64.charAt(b0 >> 2);
    out += BASE64.charAt(((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4));
    out += b1 === undefined ? "=" : BASE64.charAt(((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6));
    out += b2 === undefined ? "=" : BASE64.charAt(b2 & 0x3f);
  }
  return out;
}

function charValue(char: string): number {
  const index = BASE64.indexOf(char);
  if (index < 0) throw new Error("Invalid base64 character");
  return index;
}

export function fromBase64(value: string): Uint8Array<ArrayBuffer> {
  const clean = value.replace(/\s+/g, "");
  if (clean.length === 0) return new Uint8Array(new ArrayBuffer(0));
  if (clean.length % 4 !== 0) throw new Error("Invalid base64 length");
  const out: number[] = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = charValue(clean.charAt(i));
    const c1 = charValue(clean.charAt(i + 1));
    const p2 = clean.charAt(i + 2);
    const p3 = clean.charAt(i + 3);
    const c2 = p2 === "=" ? -1 : charValue(p2);
    const c3 = p3 === "=" ? -1 : charValue(p3);
    out.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) out.push(((c1 & 0x0f) << 4) | (c2 >> 2));
    if (c2 >= 0 && c3 >= 0) out.push(((c2 & 0x03) << 6) | c3);
  }
  return new Uint8Array(out);
}

export function aadFor(workspaceId: string, provider: string): string {
  return `${workspaceId}:${provider}`;
}

export async function importKek(kekBase64: string): Promise<CryptoKey> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = fromBase64(kekBase64.trim());
  } catch {
    throw new Error("VAULT_KEK is not valid base64");
  }
  if (raw.length !== KEY_BYTES) {
    throw new Error("VAULT_KEK must decode to exactly 32 bytes");
  }
  return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function encryptProviderKey(
  apiKey: string,
  kek: CryptoKey,
  aad: string,
): Promise<EncryptedKeyRecord> {
  const encoder = new TextEncoder();
  const additionalData = encoder.encode(aad);

  const dekRaw = randomBytes(KEY_BYTES);
  const dek = await crypto.subtle.importKey("raw", dekRaw, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);

  const iv = randomBytes(IV_BYTES);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData },
    dek,
    encoder.encode(apiKey),
  );

  const dekIv = randomBytes(IV_BYTES);
  const wrapped = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: dekIv, additionalData },
    kek,
    dekRaw,
  );

  return {
    ciphertext: toBase64(new Uint8Array(ciphertext)),
    iv: toBase64(iv),
    wrappedDek: toBase64(new Uint8Array(wrapped)),
    dekIv: toBase64(dekIv),
  };
}

export async function decryptProviderKey(
  record: EncryptedKeyRecord,
  kek: CryptoKey,
  aad: string,
): Promise<string> {
  const additionalData = new TextEncoder().encode(aad);

  let dekRaw: Uint8Array<ArrayBuffer>;
  try {
    const unwrapped = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(record.dekIv), additionalData },
      kek,
      fromBase64(record.wrappedDek),
    );
    dekRaw = new Uint8Array(unwrapped);
  } catch {
    throw new Error("Failed to unwrap data key");
  }

  let dek: CryptoKey;
  try {
    dek = await crypto.subtle.importKey("raw", dekRaw, { name: "AES-GCM" }, false, [
      "decrypt",
    ]);
  } catch {
    throw new Error("Failed to import data key");
  }

  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(record.iv), additionalData },
      dek,
      fromBase64(record.ciphertext),
    );
    return new TextDecoder().decode(plain);
  } catch {
    throw new Error("Failed to decrypt provider key");
  }
}
