import type { AutoTier } from "../types";

export interface ScoreInput {
  messages: unknown;
  tools?: unknown;
  response_format?: unknown;
  max_tokens?: number;
}

export interface ScoreSignals {
  chars: number;
  messageCount: number;
  hasCode: boolean;
  hasMath: boolean;
  reasoningHits: number;
  toolCount: number;
  asksForSummary: boolean;
  structuredOutput: boolean;
  longOutput: boolean;
}

export interface PromptScore {
  score: number;
  tier: AutoTier;
  signals: ScoreSignals;
}

/** Score thresholds: below 25 = economy, 25–39 = balanced, 40 and above = frontier. */
export const TIER_THRESHOLDS = { balanced: 25, frontier: 40 } as const;

const REASONING_WORDS = [
  "analyze",
  "analyse",
  "compare",
  "evaluate",
  "why",
  "step by step",
  "architecture",
  "design",
  "debug",
  "optimize",
  "optimise",
  "trade-off",
  "tradeoff",
  "strategy",
  "refactor",
  "root cause",
  "prove",
];
const SUMMARY_PATTERN = /\b(summarize|summarise|summary|tl;?dr)\b/i;
const MATH_PATTERN =
  /\b(prove|derive|integral|derivative|theorem|equation|calculate|solve for|matrix|probability)\b/i;
const CODE_PATTERN =
  /(```|~~~)|\b(function|class|SELECT|INSERT|const |let |def |import |interface |async )/;

function extractText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  const parts: string[] = [];
  for (const message of messages) {
    if (typeof message === "string") {
      parts.push(message);
      continue;
    }
    if (message === null || typeof message !== "object") continue;
    const content = (message as { content?: unknown }).content;
    if (typeof content === "string") {
      parts.push(content);
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (typeof part === "string") {
          parts.push(part);
        } else if (part !== null && typeof part === "object") {
          const text = (part as { text?: unknown }).text;
          if (typeof text === "string") parts.push(text);
        }
      }
    }
  }
  return parts.join("\n");
}

/**
 * Deterministic prompt score (0–100) used by `aetherius/auto` to pick a tier.
 * The score only looks at the request, never at the answer.
 */
export function scorePrompt(input: ScoreInput): PromptScore {
  const text = extractText(input.messages);
  const chars = text.length;
  const messageCount = Array.isArray(input.messages) ? input.messages.length : 0;
  const toolCount = Array.isArray(input.tools) ? input.tools.length : 0;
  const lower = text.toLowerCase();

  const reasoningHits = REASONING_WORDS.filter((word) => lower.includes(word)).length;
  const hasCode = CODE_PATTERN.test(text);
  const hasMath = MATH_PATTERN.test(text);
  const asksForSummary = SUMMARY_PATTERN.test(text);
  const structuredOutput =
    input.response_format !== null &&
    typeof input.response_format === "object" &&
    (input.response_format as { type?: unknown }).type === "json_schema";
  const longOutput =
    typeof input.max_tokens === "number" && input.max_tokens >= 2000;

  let score = 5;
  // Length bands.
  if (chars >= 400) score += 8;
  if (chars >= 1500) score += 10;
  if (chars >= 6000) score += 12;
  // Conversation depth.
  if (messageCount >= 6) score += 5;
  if (messageCount >= 16) score += 10;
  // Task shape.
  if (asksForSummary) score += 10;
  if (hasCode) score += 20;
  if (hasMath) score += 30;
  score += Math.min(reasoningHits * 5, 25);
  // Tools.
  if (toolCount >= 5) score += 20;
  else if (toolCount >= 1) score += 12;
  // Output shape.
  if (structuredOutput) score += 5;
  if (longOutput) score += 5;

  score = Math.min(Math.max(score, 0), 100);
  const tier: AutoTier =
    score >= TIER_THRESHOLDS.frontier
      ? "frontier"
      : score >= TIER_THRESHOLDS.balanced
        ? "balanced"
        : "economy";

  return {
    score,
    tier,
    signals: {
      chars,
      messageCount,
      hasCode,
      hasMath,
      reasoningHits,
      toolCount,
      asksForSummary,
      structuredOutput,
      longOutput,
    },
  };
}
