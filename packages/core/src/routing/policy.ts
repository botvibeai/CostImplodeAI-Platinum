import { TIER_PREFERRED_SEEDS } from "../data/tier-seeds";
import { CiError } from "../errors";
import type {
  AutoTier,
  CatalogModel,
  GatewayMode,
  Lane,
  MasterMode,
  ProviderId,
} from "../types";
import { scorePrompt, type PromptScore, type ScoreInput } from "./score";

/** The virtual model name that turns on auto routing. */
export const AUTO_MODEL = "aetherius/auto";

export interface ProviderKeysState {
  /** True when the key is verified. Missing or failed keys are false. */
  native1api: boolean;
  cometapi: boolean;
}

export interface TierRule {
  minContext: number;
  /** Model IDs to try first (seeded from discovery in a later phase). Empty = use price band. */
  preferred: string[];
  band: "bottom" | "middle" | "top";
}

export const AUTO_TIER_RULES: Record<AutoTier, TierRule> = {
  economy: { minContext: 16_000, preferred: [], band: "bottom" },
  balanced: { minContext: 64_000, preferred: [], band: "middle" },
  frontier: { minContext: 128_000, preferred: [], band: "top" },
};

export const LANE_ORDER: Record<GatewayMode, ProviderId[]> = {
  auto: ["native1api", "cometapi"],
  native1api_only: ["native1api"],
  cometapi_only: ["cometapi"],
};

export const LANE_FOR_PROVIDER: Record<ProviderId, Lane> = {
  native1api: "primary",
  cometapi: "backup",
};

/** Operator master switch overrides the workspace mode. */
export function effectiveMode(master: MasterMode, workspaceMode: GatewayMode): GatewayMode {
  if (master === "force_native1api_only") return "native1api_only";
  if (master === "force_cometapi_only") return "cometapi_only";
  return workspaceMode;
}

/**
 * Two-key rule: Auto needs both keys verified.
 * With one verified key, Auto runs on that lane only. Forced workspace modes are unchanged.
 */
export function effectiveWorkspaceMode(
  workspaceMode: GatewayMode,
  keys: ProviderKeysState,
): GatewayMode {
  if (workspaceMode !== "auto") return workspaceMode;
  if (keys.native1api && keys.cometapi) return "auto";
  if (keys.native1api) return "native1api_only";
  if (keys.cometapi) return "cometapi_only";
  return "auto";
}

export function combinedPrice(model: CatalogModel): number {
  return (model.inputUsdPerMtok ?? 0) + (model.outputUsdPerMtok ?? 0);
}

/** A model can be auto-routed only when it is a chat model with a known paid SLA price and a known context window. */
export function isAutoEligible(model: CatalogModel): boolean {
  return (
    model.pricingKnown &&
    !model.nonSla &&
    model.contextWindow !== null &&
    model.capabilities.chat !== false
  );
}

/** Most expensive paid (SLA) model in the primary catalog at request time. */
export function frontierReference(primaryCatalog: CatalogModel[]): CatalogModel | null {
  let best: CatalogModel | null = null;
  for (const model of primaryCatalog) {
    if (!isAutoEligible(model)) continue;
    if (best === null) {
      best = model;
      continue;
    }
    const diff = combinedPrice(model) - combinedPrice(best);
    if (diff > 0 || (diff === 0 && model.modelId < best.modelId)) {
      best = model;
    }
  }
  return best;
}

/**
 * Ordered candidates for one auto tier.
 * Preferred IDs win when any of them is eligible; otherwise the tier's price band is used.
 * The first element is the pick used for primary; the rest are alternates.
 */
export function selectTierCandidates(
  tier: AutoTier,
  catalog: CatalogModel[],
  preferredOverride?: string[],
): CatalogModel[] {
  const rule = AUTO_TIER_RULES[tier];
  const eligible = catalog.filter(
    (model) =>
      isAutoEligible(model) && (model.contextWindow ?? 0) >= rule.minContext,
  );
  const preferred = preferredOverride ?? rule.preferred;
  if (preferred.length > 0) {
    const byId = new Map(eligible.map((model) => [model.modelId, model]));
    const picked: CatalogModel[] = [];
    for (const id of preferred) {
      const model = byId.get(id);
      if (model) picked.push(model);
    }
    if (picked.length > 0) return picked;
  }

  const sorted = [...eligible].sort(
    (a, b) => combinedPrice(a) - combinedPrice(b) || a.modelId.localeCompare(b.modelId),
  );
  const count = sorted.length;
  if (count === 0) return [];
  if (rule.band === "bottom") return sorted.slice(0, 3);
  if (rule.band === "top") return sorted.slice(-2).reverse();
  // Middle band: ignore the cheapest quarter and the most expensive quarter.
  if (count < 4) return sorted;
  const start = Math.floor(count * 0.25);
  const end = Math.max(Math.ceil(count * 0.75), start + 1);
  return sorted.slice(start, end);
}

/**
 * Free models that can go in an auto route: chat-capable, daily-free, with a
 * known pool weight and enough context. Paid models have no weight and never
 * match. A weight-2 model gives twice the real tokens of a weight-4 model.
 */
export function isFreeAutoEligible(model: CatalogModel): boolean {
  return (
    (model.nonSla || model.modelId.startsWith("free/")) &&
    model.capabilities.chat !== false &&
    model.freeDaily !== false &&
    typeof model.freeWeight === "number" &&
    model.freeWeight > 0 &&
    model.contextWindow !== null
  );
}

/** Free auto picks for one tier: lowest weight first, then largest context, then model id. */
export function selectFreeCandidates(tier: AutoTier, catalog: CatalogModel[]): CatalogModel[] {
  const rule = AUTO_TIER_RULES[tier];
  return catalog
    .filter((model) => isFreeAutoEligible(model) && (model.contextWindow ?? 0) >= rule.minContext)
    .sort(
      (a, b) =>
        (a.freeWeight ?? 0) - (b.freeWeight ?? 0) ||
        (b.contextWindow ?? 0) - (a.contextWindow ?? 0) ||
        a.modelId.localeCompare(b.modelId),
    );
}

export interface RouteCandidate {
  provider: ProviderId;
  model: string;
  lane: Lane;
}

export interface RoutePlan {
  requestedModel: string;
  tier: AutoTier | null;
  /** Model used for the savings baseline, or null when no baseline exists yet. */
  baselineModel: string | null;
  /** Ordered attempts. Up to 3 in Auto (free pick, primary, backup); up to 2 in a forced lane (free pick, paid pick). */
  candidates: RouteCandidate[];
}

export interface PlanRouteInput {
  requestedModel: string;
  /** Effective mode after the operator master switch. */
  mode: GatewayMode;
  keys: ProviderKeysState;
  catalogs: { native1api: CatalogModel[]; cometapi: CatalogModel[] };
  /** True when that provider is in cooldown. */
  cooldowns?: { native1api?: boolean; cometapi?: boolean };
  /** Request used to score `aetherius/auto` when `promptScore` is not given. */
  prompt?: ScoreInput;
  promptScore?: PromptScore;
  preferred?: Partial<Record<AutoTier, string[]>>;
}

function hasModel(catalog: CatalogModel[], modelId: string): boolean {
  return catalog.some((model) => model.modelId === modelId);
}

/**
 * Build the ordered route for one request.
 * - `aetherius/auto` picks a tier, then a primary candidate and a backup candidate.
 * - Explicit model names route primary-first, backup second.
 * - Forced modes never fall back to the other lane.
 * Throws `CiError` with a stable code when no route exists.
 */
export function planRoute(input: PlanRouteInput): RoutePlan {
  const { requestedModel, mode, keys, catalogs } = input;
  const cooling = {
    native1api: input.cooldowns?.native1api === true,
    cometapi: input.cooldowns?.cometapi === true,
  };

  if (requestedModel === AUTO_MODEL) {
    const score = input.promptScore ?? scorePrompt(input.prompt ?? { messages: [] });
    const tier = score.tier;
    const baselineModel = frontierReference(catalogs.native1api)?.modelId ?? null;
    const primaryList = selectTierCandidates(
      tier,
      catalogs.native1api,
      input.preferred?.[tier] ?? TIER_PREFERRED_SEEDS.native1api[tier],
    );
    const backupList = selectTierCandidates(
      tier,
      catalogs.cometapi,
      input.preferred?.[tier] ?? TIER_PREFERRED_SEEDS.cometapi[tier],
    );
    const candidates: RouteCandidate[] = [];

    if (mode === "native1api_only") {
      if (!keys.native1api) {
        throw new CiError(
          "provider_key_missing",
          "Connect your Native1API key to use aetherius/auto on the Native1API-only gateway.",
        );
      }
      const freePick = selectFreeCandidates(tier, catalogs.native1api)[0];
      if (freePick) {
        candidates.push({ provider: "native1api", model: freePick.modelId, lane: "primary" });
      }
      const pick = primaryList[0];
      if (pick) {
        candidates.push({ provider: "native1api", model: pick.modelId, lane: "primary" });
      }
      if (candidates.length === 0) {
        throw new CiError(
          "no_candidates",
          `No usable Native1API model is available for the ${tier} tier.`,
        );
      }
    } else if (mode === "cometapi_only") {
      if (!keys.cometapi) {
        throw new CiError(
          "backup_key_missing",
          "Connect your CometAPI backup key to use aetherius/auto on the CometAPI-only gateway.",
        );
      }
      const freePick = selectFreeCandidates(tier, catalogs.cometapi)[0];
      if (freePick) {
        candidates.push({ provider: "cometapi", model: freePick.modelId, lane: "backup" });
      }
      const pick = backupList[0];
      if (pick) {
        candidates.push({ provider: "cometapi", model: pick.modelId, lane: "backup" });
      }
      if (candidates.length === 0) {
        throw new CiError(
          "no_candidates",
          `No usable CometAPI model is available for the ${tier} tier.`,
        );
      }
    } else {
      // Free first: if a free model fits the tier and the job, use it. Lowest weight wins.
      const freeOptions: Array<{ provider: ProviderId; model: CatalogModel }> = [];
      if (keys.native1api && !cooling.native1api) {
        for (const model of selectFreeCandidates(tier, catalogs.native1api)) {
          freeOptions.push({ provider: "native1api", model });
        }
      }
      if (keys.cometapi && !cooling.cometapi) {
        for (const model of selectFreeCandidates(tier, catalogs.cometapi)) {
          freeOptions.push({ provider: "cometapi", model });
        }
      }
      freeOptions.sort(
        (a, b) =>
          (a.model.freeWeight ?? 0) - (b.model.freeWeight ?? 0) ||
          LANE_ORDER.auto.indexOf(a.provider) - LANE_ORDER.auto.indexOf(b.provider) ||
          a.model.modelId.localeCompare(b.model.modelId),
      );
      const freePick = freeOptions[0];
      if (freePick) {
        candidates.push({
          provider: freePick.provider,
          model: freePick.model.modelId,
          lane: LANE_FOR_PROVIDER[freePick.provider],
        });
      }

      const primary = keys.native1api && !cooling.native1api ? primaryList[0] : undefined;
      if (primary) {
        candidates.push({ provider: "native1api", model: primary.modelId, lane: "primary" });
        if (keys.cometapi) {
          const sameOnBackup =
            catalogs.cometapi.find(
              (model) => model.modelId === primary.modelId && !model.nonSla,
            ) ?? backupList[0];
          if (sameOnBackup) {
            candidates.push({
              provider: "cometapi",
              model: sameOnBackup.modelId,
              lane: "backup",
            });
          }
        }
      } else if (keys.cometapi) {
        const backup = backupList[0];
        if (backup) {
          candidates.push({ provider: "cometapi", model: backup.modelId, lane: "backup" });
        }
      }
      if (candidates.length === 0) {
        if (!keys.native1api && !keys.cometapi) {
          throw new CiError(
            "provider_key_missing",
            "Connect your Native1API and CometAPI keys to use aetherius/auto.",
          );
        }
        throw new CiError(
          "no_candidates",
          `No usable model is available for the ${tier} tier.`,
        );
      }
    }
    return { requestedModel, tier, baselineModel, candidates };
  }

  // Explicit model name.
  const onPrimary = hasModel(catalogs.native1api, requestedModel);
  const onBackup = hasModel(catalogs.cometapi, requestedModel);
  const candidates: RouteCandidate[] = [];

  if (mode === "native1api_only") {
    if (!onPrimary) {
      throw new CiError(
        "model_not_found",
        `Model "${requestedModel}" is not available on the Native1API-only gateway.`,
        { param: "model" },
      );
    }
    if (!keys.native1api) {
      throw new CiError(
        "provider_key_missing",
        "Connect your Native1API key to use this model.",
      );
    }
    candidates.push({ provider: "native1api", model: requestedModel, lane: "primary" });
  } else if (mode === "cometapi_only") {
    if (!onBackup) {
      throw new CiError(
        "model_not_found",
        `Model "${requestedModel}" is not available on the CometAPI-only gateway.`,
        { param: "model" },
      );
    }
    if (!keys.cometapi) {
      throw new CiError(
        "backup_key_missing",
        "Connect your CometAPI backup key to use this model.",
      );
    }
    candidates.push({ provider: "cometapi", model: requestedModel, lane: "backup" });
  } else {
    if (!onPrimary && !onBackup) {
      throw new CiError(
        "model_not_found",
        `Model "${requestedModel}" was not found. Call GET /v1/models for the list.`,
        { param: "model" },
      );
    }
    const primaryAllowed = onPrimary && keys.native1api;
    const backupAllowed = onBackup && keys.cometapi;

    // Sticky backup: while Native1API is cooling, start on CometAPI only.
    if (cooling.native1api && primaryAllowed && backupAllowed) {
      candidates.push({ provider: "cometapi", model: requestedModel, lane: "backup" });
    } else {
      if (primaryAllowed) {
        candidates.push({ provider: "native1api", model: requestedModel, lane: "primary" });
      }
      if (backupAllowed) {
        candidates.push({ provider: "cometapi", model: requestedModel, lane: "backup" });
      }
    }

    if (candidates.length === 0) {
      if (onPrimary && !keys.native1api) {
        throw new CiError(
          "provider_key_missing",
          onBackup && !keys.cometapi
            ? "Connect your Native1API key and CometAPI backup key to use this model."
            : "Connect your Native1API key to use this model.",
        );
      }
      if (onBackup && !keys.cometapi) {
        throw new CiError(
          "backup_key_missing",
          "Connect your CometAPI backup key to use this model.",
        );
      }
      throw new CiError("model_not_found", `Model "${requestedModel}" is not available.`, {
        param: "model",
      });
    }
  }

  return {
    requestedModel,
    tier: null,
    baselineModel: requestedModel,
    candidates,
  };
}
