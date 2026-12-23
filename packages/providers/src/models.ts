import type { ProviderId } from "@ci/core";
import { modelsUrl, providerAuthHeaders, publicCatalogUrl } from "./endpoints";
import { parseRetryAfterSeconds } from "./rate-limit";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type ListModelsResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; status: number; message: string; retryAfterSeconds: number | null };

const MAX_ERROR_TEXT = 300;

function toRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Copy pricing, context size, display name, and model type from a provider's
 * public catalog into the `/v1/models` list. Accepts `{ models: [...] }`
 * (Native1API) and `{ data: [...] }` (CometAPI). Only models already in the
 * key's list are kept; models without a public match stay as they are.
 */
function mergePublicCatalog(body: unknown, publicBody: unknown): unknown {
  const list = toRecord(body);
  const publicRoot = toRecord(publicBody);
  const publicModels = publicRoot
    ? Array.isArray(publicRoot.models)
      ? publicRoot.models
      : Array.isArray(publicRoot.data)
        ? publicRoot.data
        : null
    : Array.isArray(publicBody)
      ? publicBody
      : null;
  if (!list || !Array.isArray(list.data) || !publicModels) return body;

  const details = new Map<string, Record<string, unknown>>();
  for (const item of publicModels) {
    const record = toRecord(item);
    if (record && typeof record.id === "string") details.set(record.id, record);
  }
  if (details.size === 0) return body;

  const metadataKeys = [
    "name",
    "contextWindow",
    "context_length",
    "inputDollarsPer1M",
    "outputDollarsPer1M",
    "pricing",
    "model_type",
    "features",
    "provider",
  ];
  const data = list.data.map((item) => {
    const record = toRecord(item);
    if (!record || typeof record.id !== "string") return item;
    const extra = details.get(record.id);
    if (!extra) return item;
    const merged: Record<string, unknown> = { ...record };
    for (const key of metadataKeys) {
      const current = merged[key];
      if ((current === undefined || current === null) && extra[key] !== undefined) {
        merged[key] = extra[key];
      }
    }
    return merged;
  });
  return { ...list, data };
}

/** Best effort: a failed public catalog read leaves the `/v1/models` list unchanged. */
async function fetchPublicCatalog(
  provider: ProviderId,
  fetchImpl: FetchLike,
): Promise<unknown | null> {
  const url = publicCatalogUrl(provider);
  if (!url) return null;
  try {
    const response = await fetchImpl(url, { method: "GET" });
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

/** Fetch and parse a provider's `/v1/models` list. Never throws. */
export async function listProviderModels(
  provider: ProviderId,
  apiKey: string,
  fetchImpl: FetchLike = fetch,
): Promise<ListModelsResult> {
  try {
    const response = await fetchImpl(modelsUrl(provider), {
      method: "GET",
      headers: providerAuthHeaders(apiKey),
    });
    if (!response.ok) {
      let text = "";
      try {
        text = await response.text();
      } catch {
        text = "";
      }
      return {
        ok: false,
        status: response.status,
        message: text.slice(0, MAX_ERROR_TEXT) || `HTTP ${response.status}`,
        retryAfterSeconds: parseRetryAfterSeconds(response.headers),
      };
    }
    let body: unknown = await response.json();
    if (publicCatalogUrl(provider)) {
      const publicBody = await fetchPublicCatalog(provider, fetchImpl);
      if (publicBody !== null) body = mergePublicCatalog(body, publicBody);
    }
    return { ok: true, status: response.status, body };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      message: error instanceof Error ? error.message : "Network error",
      retryAfterSeconds: null,
    };
  }
}
