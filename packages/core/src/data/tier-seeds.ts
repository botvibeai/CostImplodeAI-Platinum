import type { AutoTier, ProviderId } from "../types";

export interface TierSeedSource {
  source: string;
  date: string;
}

/**
 * Preferred auto-tier model IDs, seeded from live catalog discovery.
 *
 * A preferred entry applies only when that model is in the live catalog, is
 * auto-eligible (paid chat model with a known price and context), and meets the
 * tier's minimum context. If none of the entries apply, the price-band rule is
 * used instead.
 *
 * CometAPI seeds (2026-12-23) pick priced chat models that answered a live
 * request cleanly during the CometAPI-only smoke. Native1API seeds stay empty
 * until its wallet is funded and its live catalog is checked again.
 *
 * First seed gate: owner review is required before launch is flipped to Live.
 */
export const TIER_PREFERRED_SEEDS: Record<
  ProviderId,
  Partial<Record<AutoTier, string[]>>
> = {
  native1api: {},
  cometapi: {
    economy: [
      "mimo-v2.6-pro",
      "glm-5-turbo",
      "claude-haiku-4-5-20251001",
      "gpt-4.1-2025-04-14",
      "gpt-5-nano",
    ],
    balanced: [
      "claude-haiku-4-5-20251001",
      "claude-sonnet-4-5",
      "glm-5-turbo",
      "claude-sonnet-5",
      "mimo-v2.6-pro",
    ],
    frontier: [
      "claude-opus-4-8",
      "claude-sonnet-5",
      "claude-opus-4-5-20251101",
      "claude-sonnet-4-5",
    ],
  },
};

export const TIER_SEED_SOURCE: TierSeedSource = {
  source: "https://api.cometapi.com/api/models and https://api.cometapi.com/v1/models",
  date: "2026-12-23",
};
