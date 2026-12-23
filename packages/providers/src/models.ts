import type { ProviderId } from "@ci/core";
import {
  modelsUrl,
  providerAuthHeaders,
  publicCatalogUrl,
  SUPPLY_PUBLIC_CATALOG_URL,
} from "./endpoints";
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
    "dollarsPer1M",
    "pricing",
    "model_type",
    "modality",
    "features",
    "provider",
    "supportsTools",
    "supportsVision",
    "weight",
    "subscriptionWeight",
    "allowFree",
    "levelWeight",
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

function listOf(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  const root = toRecord(value);
  if (!root) return null;
  if (Array.isArray(root.models)) return root.models;
  if (Array.isArray(root.data)) return root.data;
  return null;
}

/**
 * Native1API's public catalog sends weight: null for free models. Copy the live
 * free-model weights from the APInex supply catalog (same free pool) onto
 * matching `free/*` entries. Best effort: on any failure the catalog is unchanged.
 */
async function withSupplyFreeWeights(publicBody: unknown, fetchImpl: FetchLike): Promise<unknown> {
  const items = listOf(publicBody);
  if (!items) return publicBody;
  let supplyBody: unknown;
  try {
    const response = await fetchImpl(SUPPLY_PUBLIC_CATALOG_URL, { method: "GET" });
    if (!response.ok) return publicBody;
    supplyBody = await response.json();
  } catch {
    return publicBody;
  }
  const supplyItems = listOf(supplyBody);
  if (!supplyItems) return publicBody;
  const weights = new Map<
    string,
    { weight: number; subscriptionWeight: number | null; allowFree: boolean | null }
  >();
  for (const item of supplyItems) {
    const record = toRecord(item);
    if (!record || typeof record.id !== "string" || !record.id.startsWith("free/")) continue;
    if (typeof record.weight !== "number" || !(record.weight > 0)) continue;
    weights.set(record.id, {
      weight: record.weight,
      subscriptionWeight:
        typeof record.subscriptionWeight === "number" && record.subscriptionWeight > 0
          ? record.subscriptionWeight
          : null,
      allowFree: typeof record.allowFree === "boolean" ? record.allowFree : null,
    });
  }
  if (weights.size === 0) return publicBody;
  const merged = items.map((item) => {
    const record = toRecord(item);
    if (!record || typeof record.id !== "string") return item;
    const extra = weights.get(record.id);
    if (!extra) return item;
    return {
      ...record,
      weight: record.weight ?? extra.weight,
      subscriptionWeight: record.subscriptionWeight ?? extra.subscriptionWeight,
      allowFree: record.allowFree ?? extra.allowFree,
    };
  });
  if (Array.isArray(publicBody)) return merged;
  const root = toRecord(publicBody)!;
  return Array.isArray(root.models) ? { ...root, models: merged } : { ...root, data: merged };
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
      let publicBody = await fetchPublicCatalog(provider, fetchImpl);
      if (publicBody !== null && provider === "native1api") {
        publicBody = await withSupplyFreeWeights(publicBody, fetchImpl);
      }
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
