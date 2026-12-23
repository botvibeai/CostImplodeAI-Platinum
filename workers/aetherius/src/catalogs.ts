import type { D1Database, KVNamespace } from "@ci/cf";
import type { CatalogModel, ModelCapabilities, ModelCatalog, ProviderId } from "@ci/core";

interface CatalogRow {
  model_id: string;
  display_name: string;
  input_usd_per_mtok: number | null;
  output_usd_per_mtok: number | null;
  cached_input_usd_per_mtok: number | null;
  context_window: number | null;
  max_output: number | null;
  capabilities: string;
  non_sla: number;
  raw: string | null;
  fetched_at: number;
}

interface CatalogExtras {
  freeWeight: number | null;
  subscriptionWeight: number | null;
  freeDaily: boolean | null;
  modality: string | null;
}

function parseExtras(raw: string | null): CatalogExtras {
  const empty: CatalogExtras = {
    freeWeight: null,
    subscriptionWeight: null,
    freeDaily: null,
    modality: null,
  };
  if (!raw) return empty;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return empty;
    return {
      freeWeight:
        typeof parsed.freeWeight === "number" && parsed.freeWeight > 0 ? parsed.freeWeight : null,
      subscriptionWeight:
        typeof parsed.subscriptionWeight === "number" && parsed.subscriptionWeight > 0
          ? parsed.subscriptionWeight
          : null,
      freeDaily: typeof parsed.freeDaily === "boolean" ? parsed.freeDaily : null,
      modality: typeof parsed.modality === "string" ? parsed.modality : null,
    };
  } catch {
    return empty;
  }
}

const NO_CAPABILITIES: ModelCapabilities = {
  tools: false,
  structuredOutput: false,
  reasoning: false,
  vision: false,
};

function parseCapabilities(raw: string): ModelCapabilities {
  try {
    const parsed = JSON.parse(raw) as Partial<ModelCapabilities> | null;
    if (parsed && typeof parsed === "object") {
      return {
        tools: parsed.tools === true,
        structuredOutput: parsed.structuredOutput === true,
        reasoning: parsed.reasoning === true,
        vision: parsed.vision === true,
        ...(parsed.chat === false ? { chat: false } : {}),
      };
    }
  } catch {
    // Fall through to defaults.
  }
  return { ...NO_CAPABILITIES };
}

function emptyCatalog(provider: ProviderId): ModelCatalog {
  return { provider, models: [], fetchedAt: 0 };
}

function isValidCatalog(value: unknown, provider: ProviderId): value is ModelCatalog {
  if (value === null || typeof value !== "object") return false;
  const catalog = value as Partial<ModelCatalog>;
  return catalog.provider === provider && Array.isArray(catalog.models);
}

/**
 * Load a provider catalog: KV cache first, then D1 `provider_catalog` as the
 * fallback (and refill KV). Any failure returns an empty catalog; the Router
 * then reports `no_candidates` / `model_not_found` honestly.
 */
export async function loadCatalog(
  provider: ProviderId,
  configKv: KVNamespace,
  db: D1Database | null,
): Promise<ModelCatalog> {
  try {
    const cached = await configKv.get<unknown>(`catalog:${provider}`, "json");
    if (isValidCatalog(cached, provider)) return cached;
  } catch {
    // KV unavailable: fall back to D1.
  }

  if (!db) return emptyCatalog(provider);
  try {
    const rows = await db
      .prepare(
        `SELECT model_id, display_name, input_usd_per_mtok, output_usd_per_mtok,
                cached_input_usd_per_mtok, context_window, max_output, capabilities,
                non_sla, raw, fetched_at
           FROM provider_catalog WHERE provider = ?`,
      )
      .bind(provider)
      .all<CatalogRow>();
    if (rows.results.length === 0) return emptyCatalog(provider);

    let fetchedAt = 0;
    const models: CatalogModel[] = rows.results.map((row) => {
      fetchedAt = Math.max(fetchedAt, row.fetched_at);
      const sentinel =
        (row.input_usd_per_mtok !== null && row.input_usd_per_mtok < 0) ||
        (row.output_usd_per_mtok !== null && row.output_usd_per_mtok < 0);
      const pricingKnown =
        !sentinel && row.input_usd_per_mtok !== null && row.output_usd_per_mtok !== null;
      return {
        provider,
        modelId: row.model_id,
        displayName: row.display_name,
        inputUsdPerMtok: pricingKnown ? row.input_usd_per_mtok : null,
        outputUsdPerMtok: pricingKnown ? row.output_usd_per_mtok : null,
        cachedInputUsdPerMtok:
          pricingKnown && row.cached_input_usd_per_mtok !== null && row.cached_input_usd_per_mtok >= 0
            ? row.cached_input_usd_per_mtok
            : null,
        contextWindow:
          row.context_window !== null && row.context_window > 0 ? row.context_window : null,
        maxOutput: row.max_output !== null && row.max_output > 0 ? row.max_output : null,
        capabilities: parseCapabilities(row.capabilities),
        nonSla: row.non_sla === 1 || sentinel,
        pricingKnown,
        ...parseExtras(row.raw),
      };
    });

    const catalog: ModelCatalog = { provider, models, fetchedAt };
    try {
      await configKv.put(`catalog:${provider}`, JSON.stringify(catalog));
    } catch {
      // Refilling KV is best effort.
    }
    return catalog;
  } catch {
    return emptyCatalog(provider);
  }
}
