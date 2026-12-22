import type { ModelPrice, TokenUsage } from "./types";

/** Round to 6 decimal places (micro-dollars). */
export function roundUsd(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

export interface CostOptions {
  /** Prompt tokens served from the provider's prompt cache (billed at the cached rate when known). */
  cachedPromptTokens?: number;
  /** Default true: reasoning tokens are billed at the output rate. */
  reasoningBilledAsOutput?: boolean;
}

/**
 * Cost of one request from token counts and per-million prices.
 * `usage.completionTokens` excludes reasoning tokens; reasoning tokens are added separately.
 */
export function computeCostUsd(
  usage: TokenUsage,
  price: ModelPrice,
  options: CostOptions = {},
): number {
  const promptTokens = Math.max(usage.promptTokens, 0);
  const cachedLimit = Math.max(options.cachedPromptTokens ?? 0, 0);
  const cachedTokens =
    price.cachedInputUsdPerMtok !== null ? Math.min(cachedLimit, promptTokens) : 0;
  const uncachedPromptTokens = promptTokens - cachedTokens;
  const reasoningTokens =
    options.reasoningBilledAsOutput === false ? 0 : Math.max(usage.reasoningTokens, 0);
  const outputTokens = Math.max(usage.completionTokens, 0) + reasoningTokens;
  const cachedRate = price.cachedInputUsdPerMtok ?? price.inputUsdPerMtok;

  const cost =
    (uncachedPromptTokens * price.inputUsdPerMtok +
      cachedTokens * cachedRate +
      outputTokens * price.outputUsdPerMtok) /
    1_000_000;

  return roundUsd(cost);
}

/** Saved dollars = baseline cost minus actual cost. Negative when a request costs more than the baseline. */
export function computeSavingsUsd(baselineUsd: number, costUsd: number): number {
  return roundUsd(baselineUsd - costUsd);
}
