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
 * Copy pricing, context size, and display name from a provider's public
 * catalog into the `/v1/models` list. Only models already in the key's list
 * are kept; models without a public match stay as they are.
 */
function mergePublicCatalog(body: unknown, publicBody: unknown): unknown {
  const list = toRecord(body);
  const publicModels = toRecord(publicBody)?.models;
  if (!list || !Array.isArray(list.data) || !Array.isArray(publicModels)) return body;

  const details = new Map<string, Record<string, unknown>>();
  for (const item of publicModels) {
    const record = toRecord(item);
    if (record && typeof record.id === "string") details.set(record.id, record);
  }
  if (details.size === 0) return body;

  const data = list.data.map((item) => {
    const record = toRecord(item);
    if (!record || typeof record.id !== "string") return item;
    const extra = details.get(record.id);
    if (!extra) return item;
    return {
      ...record,
      name: record.name ?? extra.name,
      contextWindow: extra.contextWindow,
      inputDollarsPer1M: extra.inputDollarsPer1M,
      outputDollarsPer1M: extra.outputDollarsPer1M,
      ...(typeof extra.provider === "string" ? { provider: extra.provider } : {}),
    };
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
