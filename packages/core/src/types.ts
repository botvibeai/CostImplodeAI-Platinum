export type ProviderId = "native1api" | "cometapi";

export type GatewayMode = "auto" | "native1api_only" | "cometapi_only";

export type MasterMode = "normal" | "force_native1api_only" | "force_cometapi_only";

export type LaunchState = "standby" | "live" | "maintenance";

export type PlanId = "free" | "pro" | "team";

export type AutoTier = "economy" | "balanced" | "frontier";

export type Lane = "primary" | "backup";

export interface ModelCapabilities {
  tools: boolean;
  structuredOutput: boolean;
  reasoning: boolean;
  vision: boolean;
  /** False when the model is not usable on /v1/chat/completions (for example decisions-only models). Missing means true. */
  chat?: boolean;
}

/** One normalized model from a provider catalog. `null` prices mean "pricing unknown". */
export interface CatalogModel {
  provider: ProviderId;
  modelId: string;
  displayName: string;
  inputUsdPerMtok: number | null;
  outputUsdPerMtok: number | null;
  cachedInputUsdPerMtok: number | null;
  contextWindow: number | null;
  maxOutput: number | null;
  capabilities: ModelCapabilities;
  /** True for $0 free models, -1 sentinels, and explicit non-SLA lanes. Paid auto tiers never pick them. */
  nonSla: boolean;
  pricingKnown: boolean;
  /** Free-pool weight. Free models only: paid models have no weight. A request spends input+output times this. */
  freeWeight?: number | null;
  /** Separate subscription-pool weight when the provider publishes one. */
  subscriptionWeight?: number | null;
  /** Free models: true = daily free allowance, false = subscription only, null = not stated. */
  freeDaily?: boolean | null;
  /** Provider modality (text, image, video, voice, decision) when stated. */
  modality?: string | null;
}

export interface ModelCatalog {
  provider: ProviderId;
  models: CatalogModel[];
  fetchedAt: number;
}

export interface ModelPrice {
  inputUsdPerMtok: number;
  outputUsdPerMtok: number;
  cachedInputUsdPerMtok: number | null;
}

/**
 * Token counts used for pricing.
 * `completionTokens` excludes reasoning tokens; `reasoningTokens` are billed
 * separately at the output rate (unless a rule says otherwise).
 */
export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
}
