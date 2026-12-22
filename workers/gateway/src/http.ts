import { CiError } from "@ci/core";

export const MAX_BODY_BYTES = 1_048_576;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Extract the token from an `Authorization: Bearer <token>` header. */
export function bearerToken(header: string | null | undefined): string | null {
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match ? (match[1] ?? null) : null;
}

function parseObject(text: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new CiError("invalid_request", "Request body must be valid JSON.");
  }
  if (!isRecord(parsed)) {
    throw new CiError("invalid_request", "Request body must be a JSON object.");
  }
  return parsed;
}

/** Read a JSON object body with an optional byte limit (1 MB message when exceeded). */
export async function readJsonObject(
  request: Request,
  options: { maxBytes?: number } = {},
): Promise<Record<string, unknown>> {
  const maxBytes = options.maxBytes;
  if (maxBytes !== undefined) {
    const declared = Number(request.headers.get("content-length"));
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new CiError("payload_too_large", "Request body is larger than 1 MB.");
    }
  }
  const text = await request.text();
  if (maxBytes !== undefined && new TextEncoder().encode(text).byteLength > maxBytes) {
    throw new CiError("payload_too_large", "Request body is larger than 1 MB.");
  }
  return parseObject(text);
}

/** Read a JSON object body; an empty body becomes `{}`. */
export async function readOptionalJsonObject(
  request: Request,
): Promise<Record<string, unknown>> {
  const text = await request.text();
  if (text.trim().length === 0) return {};
  return parseObject(text);
}
