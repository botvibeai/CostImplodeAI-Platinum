import type { CatalogModel, ModelCapabilities, ModelCatalog, ProviderId } from "./types";

/**
 * Normalizes provider `/v1/models` payloads into a `ModelCatalog`.
 *
 * Accepted shapes (tolerant on purpose; the live catalogs are confirmed in Phase 3):
 * - list at top level, or under `data`, or under `models`
 * - id in `id`, `model`, `model_id`, or `name`
 * - prices per 1M tokens on the item or in a nested `pricing` object
 * - a price of `-1` marks a non-SLA sentinel; `$0` / `$0` marks a free model
 */
const ID_KEYS = ["id", "model", "model_id", "name"];
const DISPLAY_KEYS = ["display_name", "displayName", "title", "name"];
const INPUT_PRICE_KEYS = [
  "input_per_million",
  "input_usd_per_mtok",
  "prompt_per_million",
  "prompt_per_mtok",
  "input_price_per_million",
  "input_price",
  "prompt_price",
  "input",
  "prompt",
  "inputDollarsPer1M",
  "dollarsPer1M",
];
const OUTPUT_PRICE_KEYS = [
  "output_per_million",
  "output_usd_per_mtok",
  "completion_per_million",
  "completion_per_mtok",
  "output_price_per_million",
  "output_price",
  "completion_price",
  "output",
  "completion",
  "outputDollarsPer1M",
];
const CACHED_PRICE_KEYS = [
  "cached_input_per_million",
  "cached_input_usd_per_mtok",
  "cached_input",
  "cache_read_per_million",
  "cache_read",
];
const CONTEXT_KEYS = [
  "context_window",
  "context_length",
  "max_context_tokens",
  "max_context",
  "max_input_tokens",
  "context",
  "contextWindow",
];
const MAX_OUTPUT_KEYS = ["max_output_tokens", "max_completion_tokens", "max_output"];

function toRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(record: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return value.trim();
    }
  }
  return null;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const cleaned = value.replace(/[$,\s]/g, "");
    if (cleaned.length === 0 || !/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
      return null;
    }
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Parse a token count that may be a number or a short string such as "1M" or "131K". */
function toTokenCount(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/,/g, "").toUpperCase();
  const match = /^(\d+(?:\.\d+)?)\s*([KM])?$/.exec(text);
  if (!match) return null;
  const base = Number(match[1]);
  if (!Number.isFinite(base)) return null;
  const scale = match[2] === "M" ? 1_000_000 : match[2] === "K" ? 1_000 : 1;
  return Math.round(base * scale);
}

function pickTokenCount(record: Record<string, unknown>, keys: string[]): number | null {
  for (const key of keys) {
    if (key in record) {
      const parsed = toTokenCount(record[key]);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

function pickNumber(
  primary: Record<string, unknown> | null,
  fallback: Record<string, unknown>,
  keys: string[],
): number | null {
  for (const source of [primary, fallback]) {
    if (!source) continue;
    for (const key of keys) {
      if (key in source) {
        const parsed = toNumber(source[key]);
        if (parsed !== null) return parsed;
      }
    }
  }
  return null;
}

/** True for provider families that are decisions-only; those models reject /v1/chat/completions. */
function isDecisionsProvider(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const name = value.trim().toLowerCase();
  return name === "jev group" || name === "jev" || name === "jev-group" || name === "decisions";
}

function readCapabilities(record: Record<string, unknown>): ModelCapabilities {
  const nested = toRecord(record.capabilities) ?? {};
  const features = Array.isArray(record.features) ? record.features.map(String) : [];
  const params = Array.isArray(record.supported_parameters)
    ? record.supported_parameters.map(String)
    : [];
  const has = (names: string[], boolKeys: string[]): boolean => {
    if (boolKeys.some((key) => nested[key] === true || record[key] === true)) return true;
    return names.some((name) => features.includes(name) || params.includes(name));
  };
  return {
    tools: has(["tools", "tool_calling", "function_calling"], ["tools", "supports_tools", "supportsTools"]),
    structuredOutput: has(
      ["structured_output", "structured_outputs", "json_schema", "response_format"],
      ["structured_output", "structured_outputs", "supports_structured_output"],
    ),
    reasoning: has(["reasoning", "thinking"], ["reasoning", "supports_reasoning"]),
    vision: has(["vision", "image_input", "images"], ["vision", "supports_vision", "supportsVision"]),
  };
}

export function normalizeModel(raw: unknown, provider: ProviderId): CatalogModel | null {
  const record = toRecord(raw);
  if (!record) return null;
  const modelId = pickString(record, ID_KEYS);
  if (!modelId) return null;

  const pricing = toRecord(record.pricing);
  const input = pickNumber(pricing, record, INPUT_PRICE_KEYS);
  const output = pickNumber(pricing, record, OUTPUT_PRICE_KEYS);
  const cached = pickNumber(pricing, record, CACHED_PRICE_KEYS);
  const context = pickTokenCount(record, CONTEXT_KEYS);
  const maxOutput = pickNumber(null, record, MAX_OUTPUT_KEYS);

  const isSentinel = (input !== null && input < 0) || (output !== null && output < 0);
  const pricingKnown = !isSentinel && input !== null && output !== null;
  const isFree = pricingKnown && input === 0 && output === 0;
  const nonSla = isSentinel || isFree || modelId.startsWith("free/") || record.non_sla === true;
  const capabilities = readCapabilities(record);
  const modelType = typeof record.model_type === "string" ? record.model_type.trim().toLowerCase() : "";
  const modalityRaw = pickString(record, ["modality", "model_type"]);
  const modality = modalityRaw ? modalityRaw.toLowerCase() : null;
  const nonChatModality = modality !== null && modality !== "text" && modality !== "chat";
  const nonChatType = modelType !== "" && modelType !== "text" && modelType !== "chat";
  // Decisions-only models (Jev Group and their free/ aliases) reject chat completions.
  const decisionsId = /(^|\/)(drex|jev)-/i.test(modelId) || /-decisions$/i.test(modelId);
  if (isDecisionsProvider(record.provider) || nonChatType || nonChatModality || decisionsId) {
    capabilities.chat = false;
  }

  // Free models carry a pool weight; paid models have none even when the field is present.
  const freeLike = !isSentinel && (isFree || modelId.startsWith("free/") || record.levelWeight === true);
  const weight = toNumber(record.weight);
  const subWeight = toNumber(record.subscriptionWeight);
  const freeWeight = freeLike && weight !== null && weight > 0 ? weight : null;
  const subscriptionWeight = freeLike && subWeight !== null && subWeight > 0 ? subWeight : null;
  const freeDaily = freeLike && typeof record.allowFree === "boolean" ? record.allowFree : null;

  return {
    provider,
    modelId,
    displayName: pickString(record, DISPLAY_KEYS) ?? modelId,
    inputUsdPerMtok: pricingKnown ? input : null,
    outputUsdPerMtok: pricingKnown ? output : null,
    cachedInputUsdPerMtok:
      cached !== null && cached >= 0 && pricingKnown ? cached : null,
    contextWindow: context !== null && context > 0 ? context : null,
    maxOutput: maxOutput !== null && maxOutput > 0 ? maxOutput : null,
    capabilities,
    nonSla,
    pricingKnown,
    freeWeight,
    subscriptionWeight,
    freeDaily,
    modality,
  };
}

export function normalizeCatalog(
  raw: unknown,
  provider: ProviderId,
  fetchedAt: number,
): ModelCatalog {
  const root = toRecord(raw);
  let items: unknown[] = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (root) {
    const data = root.data ?? root.models;
    if (Array.isArray(data)) items = data;
  }

  const models: CatalogModel[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const model = normalizeModel(item, provider);
    if (!model || seen.has(model.modelId)) continue;
    seen.add(model.modelId);
    models.push(model);
  }
  return { provider, models, fetchedAt };
}
