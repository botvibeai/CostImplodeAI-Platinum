import type { ProviderId } from "../types";

export interface PrefixCacheRegime {
  writeMultiplier: number;
  readMultiplier: number;
  storageUsdPerMtokHour: number;
  minTokens: number;
  ttlSeconds: number;
}

export interface ContextCliff {
  aboveTokens: number;
  inputMultiplier: number;
  outputMultiplier: number;
}

export interface ProviderRuleOverride {
  /** Where the fact came from (provider docs URL). */
  source: string;
  /** ISO date the fact was checked. */
  date: string;
  reasoningBilledAsOutput?: boolean;
  zdrEligible?: boolean;
  /** Prompt-cache multipliers, or null when the provider has no automatic prompt cache. */
  prefixCache?: PrefixCacheRegime | null;
  contextCliffs?: ContextCliff[];
}

/**
 * Facts that live model discovery does not return. Seeded from the first live
 * catalog in Phase 4, with owner approval.
 * No entry = passive behavior: no extra cache fields and no cliff estimates.
 */
export const PROVIDER_RULE_OVERRIDES: Record<
  ProviderId,
  Record<string, ProviderRuleOverride>
> = {
  native1api: {},
  cometapi: {},
};

export function getProviderRuleOverride(
  provider: ProviderId,
  modelId: string,
): ProviderRuleOverride | null {
  return PROVIDER_RULE_OVERRIDES[provider][modelId] ?? null;
}
