import type { TokenUsage } from "@ci/core";

export const EMPTY_USAGE: TokenUsage = {
  promptTokens: 0,
  completionTokens: 0,
  reasoningTokens: 0,
};

export interface ExtractedUsage {
  usage: TokenUsage;
  cachedPromptTokens: number;
}

function positiveInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0;
}

/**
 * Normalize an OpenAI-style usage object.
 * OpenAI `completion_tokens` includes reasoning tokens; we store completion
 * tokens excluding reasoning plus reasoning tokens separately, so the cost
 * formula (prompt × input + completion × output + reasoning × output) adds up.
 */
export function extractUsageFromRecord(
  record: { usage?: unknown } | null | undefined,
): ExtractedUsage {
  const usage = record?.usage;
  if (usage === null || usage === undefined || typeof usage !== "object") {
    return { usage: { ...EMPTY_USAGE }, cachedPromptTokens: 0 };
  }
  const rec = usage as Record<string, unknown>;
  const promptTokens = positiveInt(rec.prompt_tokens);
  const totalCompletion = positiveInt(rec.completion_tokens);

  const completionDetails = rec.completion_tokens_details;
  const reasoningRaw =
    completionDetails !== null && typeof completionDetails === "object"
      ? (completionDetails as Record<string, unknown>).reasoning_tokens
      : 0;
  const reasoningTokens = Math.min(positiveInt(reasoningRaw), totalCompletion);

  const promptDetails = rec.prompt_tokens_details;
  const cachedRaw =
    promptDetails !== null && typeof promptDetails === "object"
      ? (promptDetails as Record<string, unknown>).cached_tokens
      : 0;
  const cachedPromptTokens = Math.min(positiveInt(cachedRaw), promptTokens);

  return {
    usage: {
      promptTokens,
      completionTokens: totalCompletion - reasoningTokens,
      reasoningTokens,
    },
    cachedPromptTokens,
  };
}
