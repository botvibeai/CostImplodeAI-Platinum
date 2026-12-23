import { unwrapRpc, type D1Database } from "@ci/cf";
import {
  AUTO_MODEL,
  buildExactCacheKey,
  CiError,
  computeCostUsd,
  computeSavingsUsd,
  effectiveMode,
  effectiveWorkspaceMode,
  EXACT_CACHE_TTL_SECONDS,
  isExactCacheEligible,
  LANE_FOR_PROVIDER,
  newId,
  planRoute,
  redactValue,
  ROUTING_POLICY_VERSION,
  type AutoTier,
  type CatalogModel,
  type GatewayMode,
  type Lane,
  type LaunchState,
  type ModelCatalog,
  type ModelPrice,
  type ProviderId,
  type ProviderKeysState,
  type RequestEventAttempt,
  type RequestEventV1,
  type RouteCandidate,
  type RoutePlan,
  type TokenUsage,
} from "@ci/core";
import {
  buildUpstreamChatBody,
  chatCompletionsUrl,
  detectSoftErrorInBody,
  parseRetryAfterSeconds,
  providerAuthHeaders,
  type FetchLike,
} from "@ci/providers";
import { loadCatalog } from "./catalogs";
import { gateUpstreamStream, type StreamGateResult } from "./stream";
import type {
  ControlStateView,
  FreeAdmitView,
  RouteEnvelope,
  RouterDeps,
} from "./types";
import { classifyHttpError, classifyInvalidResponse, classifyNetworkError, classifySoftError, providerLabel, type FailureInfo } from "./upstream";
import { extractUsageFromRecord } from "./usage";

export interface HandleOutput {
  response: Response;
  /** Resolves when post-response bookkeeping finishes (events, spend, cache writes). */
  completion: Promise<void>;
}

interface CachedAnswer {
  v: 1;
  body: unknown;
  provider: ProviderId;
  model: string;
  lane: Lane;
  tier: AutoTier | null;
  usage: TokenUsage;
  cachedPromptTokens: number;
  createdAt: number;
}

type NonStreamResult =
  | { ok: true; body: unknown; usage: TokenUsage; cachedPromptTokens: number }
  | { ok: false; failure: FailureInfo };

type StreamAttemptResult =
  | { ok: true; gate: Extract<StreamGateResult, { kind: "committed" }> }
  | { ok: false; failure: FailureInfo };

interface Money {
  costUsd: number;
  baselineUsd: number;
  savedUsd: number;
  pricingUnknown: boolean;
}

const TIERS: readonly AutoTier[] = ["economy", "balanced", "frontier"];
const ZERO_USAGE: TokenUsage = { promptTokens: 0, completionTokens: 0, reasoningTokens: 0 };

function toCiError(error: unknown): CiError {
  if (error instanceof CiError) return error;
  return new CiError("internal_error", "Internal error");
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function seedValue(value: unknown): number | string | null {
  return typeof value === "number" || typeof value === "string" ? value : null;
}

function scoreInputFromBody(body: Record<string, unknown>) {
  const maxTokens = numberOrNull(body.max_tokens);
  return {
    messages: body.messages,
    tools: body.tools,
    response_format: body.response_format,
    ...(maxTokens !== null ? { max_tokens: maxTokens } : {}),
  };
}

function laneAllowed(mode: GatewayMode, provider: ProviderId): boolean {
  if (mode === "auto") return true;
  return provider === "native1api" ? mode === "native1api_only" : mode === "cometapi_only";
}

function launchError(control: { launchState: LaunchState; maintenanceMessage: string }): CiError {
  if (control.launchState === "maintenance") {
    return new CiError(
      "gateway_maintenance",
      control.maintenanceMessage ||
        "The gateway is under maintenance. Try again shortly.",
    );
  }
  return new CiError(
    "gateway_standby",
    "The gateway is in Standby. Requests open when the operator flips it to Live.",
  );
}

function isValidCachedAnswer(value: unknown): value is CachedAnswer {
  if (value === null || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  if (rec.v !== 1) return false;
  if (rec.provider !== "native1api" && rec.provider !== "cometapi") return false;
  if (typeof rec.model !== "string" || rec.model.length === 0) return false;
  if (rec.body === null || rec.body === undefined) return false;
  const usage = rec.usage;
  if (usage === null || typeof usage !== "object") return false;
  const u = usage as Record<string, unknown>;
  return (
    typeof u.promptTokens === "number" &&
    typeof u.completionTokens === "number" &&
    typeof u.reasoningTokens === "number"
  );
}

function ciHeaders(input: {
  requestId: string;
  provider?: ProviderId | null;
  model?: string | null;
  lane?: Lane | null;
  failover?: boolean;
  cache?: "miss" | "hit" | "bypass";
  tier?: AutoTier | null;
  contentType: string;
  cacheControl?: string;
}): Headers {
  const headers = new Headers();
  headers.set("Content-Type", input.contentType);
  headers.set("x-request-id", input.requestId);
  if (input.provider) headers.set("x-ci-provider", input.provider);
  if (input.model) headers.set("x-ci-model", input.model);
  if (input.lane) headers.set("x-ci-lane", input.lane);
  if (input.failover !== undefined) headers.set("x-ci-failover", input.failover ? "1" : "0");
  if (input.cache) headers.set("x-ci-cache", input.cache);
  if (input.tier) headers.set("x-ci-tier", input.tier);
  if (input.cacheControl) headers.set("Cache-Control", input.cacheControl);
  return headers;
}

async function safeText(response: Response): Promise<string> {
  try {
    return (await response.text()).slice(0, 2000);
  } catch {
    return "";
  }
}

function priceFor(
  provider: ProviderId,
  modelId: string,
  catalogs: { native1api: ModelCatalog; cometapi: ModelCatalog },
): CatalogModel | null {
  return catalogs[provider].models.find((model) => model.modelId === modelId) ?? null;
}

/** Free models (free/* or non-SLA) spend the shared free pool and have their own limits. */
function isFreeCandidate(
  provider: ProviderId,
  modelId: string,
  catalogs: { native1api: ModelCatalog; cometapi: ModelCatalog },
): boolean {
  if (modelId.startsWith("free/")) return true;
  return priceFor(provider, modelId, catalogs)?.nonSla === true;
}

function priceOf(model: CatalogModel | null): ModelPrice | null {
  if (!model || !model.pricingKnown) return null;
  if (model.inputUsdPerMtok === null || model.outputUsdPerMtok === null) return null;
  return {
    inputUsdPerMtok: model.inputUsdPerMtok,
    outputUsdPerMtok: model.outputUsdPerMtok,
    cachedInputUsdPerMtok: model.cachedInputUsdPerMtok,
  };
}

function finalError(failure: FailureInfo | null, requestedModel: string, isAuto: boolean): CiError {
  if (!failure) {
    return new CiError(
      "providers_unavailable",
      isAuto
        ? "No allowed gateway was available for this request."
        : `No allowed gateway could serve "${requestedModel}".`,
    );
  }
  if (failure.errorCode === "invalid_request") {
    return new CiError("invalid_request", failure.message, {
      status: failure.status ?? 400,
    });
  }
  if (failure.errorCode === "model_not_found") {
    return new CiError("model_not_found", failure.message, {
      status: 404,
      param: "model",
    });
  }
  if (failure.errorCode === "provider_key_invalid") {
    return new CiError("provider_key_invalid", failure.message);
  }
  if (failure.errorCode === "provider_insufficient_balance") {
    return new CiError("provider_insufficient_balance", failure.message);
  }
  if (failure.errorCode === "provider_key_missing") {
    return new CiError("provider_key_missing", failure.message);
  }
  return new CiError(
    "providers_unavailable",
    "All allowed gateways failed. Try again shortly.",
  );
}

/**
 * Router core: plans the route, checks the Level 1 cache, calls providers in
 * order, fails over once, tracks cooldowns and spend, and queues one event per
 * finished request. All dependencies are injected so it runs in-process in tests.
 */
export class RouterCore {
  private readonly now: () => number;
  private readonly firstByteMs: number;
  private readonly stallMs: number;
  private readonly fetchImpl: FetchLike;

  constructor(private readonly deps: RouterDeps) {
    this.now = deps.now ?? Date.now;
    this.firstByteMs = deps.timeouts?.firstByteMs ?? 20_000;
    this.stallMs = deps.timeouts?.stallMs ?? 60_000;
    this.fetchImpl = deps.fetchImpl;
  }

  async handle(envelope: RouteEnvelope): Promise<HandleOutput> {
    const startedAt = this.now();
    try {
      return await this.run(envelope, startedAt);
    } catch (error) {
      const ci = toCiError(error);
      await this.emitEvent(
        this.baseEvent(envelope, startedAt, {
          outcome: "failed",
          statusCode: ci.status,
          meta: { errorCode: ci.code },
        }),
      );
      return this.jsonOutput(ci, envelope.requestId);
    }
  }

  private async run(envelope: RouteEnvelope, startedAt: number): Promise<HandleOutput> {
    const control0 = unwrapRpc(await this.deps.control.getControl());
    if (control0.launchState !== "live") {
      const error = launchError(control0);
      await this.emitEvent(
        this.baseEvent(envelope, startedAt, {
          outcome: "failed",
          statusCode: error.status,
          meta: { errorCode: error.code },
        }),
      );
      return this.jsonOutput(error, envelope.requestId);
    }

    const summary = unwrapRpc(await this.deps.workspace.getSummary({ now: startedAt }));
    const statuses = unwrapRpc(await this.deps.vault.getProviderStatus(envelope.workspaceId));
    const keys: ProviderKeysState = {
      native1api: statuses.some((s) => s.provider === "native1api" && s.status === "verified"),
      cometapi: statuses.some((s) => s.provider === "cometapi" && s.status === "verified"),
    };
    const workspaceMode = effectiveWorkspaceMode(summary.settings.mode, keys);

    const catalogs = {
      native1api: await loadCatalog("native1api", this.deps.configKv, this.deps.db),
      cometapi: await loadCatalog("cometapi", this.deps.configKv, this.deps.db),
    };
    const body = envelope.body;
    const requestedModel = envelope.requestedModel;
    const isAuto = requestedModel === AUTO_MODEL;

    let plan: RoutePlan;
    try {
      plan = planRoute({
        requestedModel,
        mode: effectiveMode(control0.masterMode, workspaceMode),
        keys,
        catalogs: {
          native1api: catalogs.native1api.models,
          cometapi: catalogs.cometapi.models,
        },
        cooldowns: {
          native1api: summary.cooldowns.native1api.cooling,
          cometapi: summary.cooldowns.cometapi.cooling,
        },
        prompt: isAuto ? scoreInputFromBody(body) : undefined,
        preferred: this.deps.preferred,
      });
    } catch (error) {
      const ci = toCiError(error);
      await this.emitEvent(
        this.baseEvent(envelope, startedAt, {
          outcome: "failed",
          statusCode: ci.status,
          meta: { errorCode: ci.code },
        }),
      );
      return this.jsonOutput(ci, envelope.requestId);
    }

    // Level 1 exact cache (non-stream only, temperature <= 0.2 or unset).
    const temperature = numberOrNull(body.temperature);
    const cacheEligible = isExactCacheEligible({
      stream: envelope.stream,
      temperature,
      bypass: envelope.cacheBypass,
      workspaceCacheEnabled: summary.settings.cacheEnabled,
    });
    const cacheHeader: "miss" | "bypass" = envelope.cacheBypass ? "bypass" : "miss";

    let cacheKey: string | null = null;
    if (cacheEligible) {
      try {
        cacheKey = await buildExactCacheKey({
          workspaceId: envelope.workspaceId,
          requestedModel,
          messages: body.messages,
          tools: body.tools,
          settings: {
            temperature,
            top_p: numberOrNull(body.top_p),
            seed: seedValue(body.seed),
            max_tokens: numberOrNull(body.max_tokens),
            response_format: body.response_format ?? null,
          },
          routingPolicyVersion: ROUTING_POLICY_VERSION,
        });
        const cached = await this.deps.cacheKv.get<unknown>(cacheKey, "json");
        if (isValidCachedAnswer(cached)) {
          return await this.serveCacheHit(envelope, plan, cached, catalogs, startedAt);
        }
      } catch {
        // A cache read problem never blocks the request.
        cacheKey = null;
      }
    }

    const candidates = plan.candidates.slice(0, 3);
    const attempts: RequestEventAttempt[] = [];
    let lastFailure: FailureInfo | null = null;
    let failureReason: string | null = null;
    let failedBefore = false;

    for (let index = 0; index < candidates.length; index++) {
      const candidate = candidates[index]!;

      // Mode guard: re-read the ControlPlane and re-apply the master switch before every upstream call.
      let control: ControlStateView;
      try {
        control = unwrapRpc(await this.deps.control.getControl());
      } catch {
        const ci = new CiError(
          "providers_unavailable",
          "Gateway control state is unavailable. Try again shortly.",
        );
        return this.finishFailure(
          envelope,
          startedAt,
          plan,
          candidates[index - 1] ?? null,
          attempts,
          ci,
          failedBefore,
          failureReason,
        );
      }
      if (control.launchState !== "live") {
        const ci = launchError(control);
        return this.finishFailure(
          envelope,
          startedAt,
          plan,
          candidates[index - 1] ?? null,
          attempts,
          ci,
          failedBefore,
          failureReason,
        );
      }
      const freshMode = effectiveMode(
        control.masterMode,
        effectiveWorkspaceMode(summary.settings.mode, keys),
      );
      if (!laneAllowed(freshMode, candidate.provider)) {
        attempts.push({
          provider: candidate.provider,
          model: candidate.model,
          outcome: "blocked",
          errorCode: "mode_blocked",
          status: null,
          latencyMs: 0,
          retryAfterSec: null,
        });
        failedBefore = true;
        failureReason = failureReason ?? "mode_blocked";
        lastFailure = null;
        continue;
      }

      // Provider key: decrypted in memory by Vault, never logged.
      let apiKey: string;
      try {
        apiKey = unwrapRpc(
          await this.deps.vault.decryptProviderKey(envelope.workspaceId, candidate.provider),
        );
      } catch (error) {
        const ci = toCiError(error);
        attempts.push({
          provider: candidate.provider,
          model: candidate.model,
          outcome: "failed",
          status: null,
          errorCode: ci.code,
          latencyMs: 0,
          retryAfterSec: null,
        });
        lastFailure = {
          reason: "key_unavailable",
          cool: false,
          failover: false,
          final: true,
          status: null,
          retryAfterSeconds: null,
          errorCode: ci.code,
          message: ci.message,
        };
        failedBefore = true;
        failureReason = failureReason ?? ci.code;
        break;
      }

      // Free models use a shared pool with a tight RPM. When the free budget is
      // spent, skip the free candidate and use the next (paid) candidate.
      const freeAttempt = isFreeCandidate(candidate.provider, candidate.model, catalogs);
      if (freeAttempt) {
        let freeAdmit: FreeAdmitView;
        try {
          freeAdmit = unwrapRpc(await this.deps.workspace.admitFreeRequest({ now: this.now() }));
        } catch {
          freeAdmit = { allowed: false, reason: "cooldown", retryAfterSeconds: null };
        }
        if (!freeAdmit.allowed) {
          attempts.push({
            provider: candidate.provider,
            model: candidate.model,
            outcome: "blocked",
            errorCode: "free_limit",
            status: null,
            latencyMs: 0,
            retryAfterSec: freeAdmit.retryAfterSeconds,
          });
          failedBefore = true;
          failureReason = failureReason ?? "free_limit";
          continue;
        }
      }

      const attemptStart = this.now();

      if (envelope.stream) {
        const result = await this.attemptStream(
          candidate.provider,
          candidate.model,
          body,
          apiKey,
          attemptStart,
          isAuto,
        );
        if (!result.ok) {
          const failure = result.failure;
          attempts.push({
            provider: candidate.provider,
            model: candidate.model,
            outcome: "failed",
            status: failure.status,
            errorCode: failure.errorCode,
            latencyMs: this.now() - attemptStart,
            retryAfterSec: failure.retryAfterSeconds,
          });
          if (freeAttempt && failure.reason === "rate_limited") {
            // A free-pool 429 pauses free candidates only; the paid lane stays open.
            await this.safeState(() =>
              this.deps.workspace.noteFreeRateLimit({
                now: this.now(),
                retryAfterSeconds: failure.retryAfterSeconds,
              }),
            );
          } else if (failure.cool) {
            await this.safeState(() =>
              this.deps.workspace.noteFailure({
                now: this.now(),
                provider: candidate.provider,
                cool: true,
                retryAfterSeconds: failure.retryAfterSeconds,
              }),
            );
          }
          lastFailure = failure;
          failedBefore = true;
          failureReason = failureReason ?? failure.reason;
          if (failure.final || !failure.failover) break;
          continue;
        }

        attempts.push({
          provider: candidate.provider,
          model: candidate.model,
          outcome: "ok",
          status: 200,
          latencyMs: this.now() - attemptStart,
          retryAfterSec: null,
        });
        return this.serveStream(
          envelope,
          plan,
          candidate,
          result.gate,
          catalogs,
          startedAt,
          attempts,
          failedBefore,
          failureReason,
        );
      }

      const result = await this.attemptNonStream(
        candidate.provider,
        candidate.model,
        body,
        apiKey,
        isAuto,
      );
      if (!result.ok) {
        const failure = result.failure;
        attempts.push({
          provider: candidate.provider,
          model: candidate.model,
          outcome: "failed",
          status: failure.status,
          errorCode: failure.errorCode,
          latencyMs: this.now() - attemptStart,
          retryAfterSec: failure.retryAfterSeconds,
        });
        if (freeAttempt && failure.reason === "rate_limited") {
          // A free-pool 429 pauses free candidates only; the paid lane stays open.
          await this.safeState(() =>
            this.deps.workspace.noteFreeRateLimit({
              now: this.now(),
              retryAfterSeconds: failure.retryAfterSeconds,
            }),
          );
        } else if (failure.cool) {
          await this.safeState(() =>
            this.deps.workspace.noteFailure({
              now: this.now(),
              provider: candidate.provider,
              cool: true,
              retryAfterSeconds: failure.retryAfterSeconds,
            }),
          );
        }
        lastFailure = failure;
        failedBefore = true;
        failureReason = failureReason ?? failure.reason;
        if (failure.final || !failure.failover) break;
        continue;
      }

      // Non-stream success.
      const finishedAt = this.now();
      attempts.push({
        provider: candidate.provider,
        model: candidate.model,
        outcome: "ok",
        status: 200,
        latencyMs: finishedAt - attemptStart,
        retryAfterSec: null,
      });
      const money = this.computeMoney(
        plan,
        requestedModel,
        isAuto,
        candidate.provider,
        candidate.model,
        catalogs,
        result.usage,
        result.cachedPromptTokens,
      );
      const failover = failedBefore;

      await this.safeState(() =>
        this.deps.workspace.recordSpend({ now: finishedAt, costUsd: money.costUsd }),
      );
      await this.safeState(() =>
        this.deps.workspace.noteSuccess({ now: finishedAt, provider: candidate.provider }),
      );
      await this.emitEvent(
        this.baseEvent(envelope, startedAt, {
          tier: plan.tier,
          baselineModel: plan.baselineModel,
          finalProvider: candidate.provider,
          finalModel: candidate.model,
          lane: candidate.lane,
          outcome: "ok",
          statusCode: 200,
          usage: result.usage,
          costUsd: money.costUsd,
          baselineUsd: money.baselineUsd,
          savedUsd: money.savedUsd,
          latencyMs: finishedAt - startedAt,
          attempts,
          failover,
          failoverReason: failover ? failureReason : null,
          meta: money.pricingUnknown ? { pricing_unknown: true } : null,
        }),
      );

      if (cacheEligible && cacheKey) {
        const answer: CachedAnswer = {
          v: 1,
          body: result.body,
          provider: candidate.provider,
          model: candidate.model,
          lane: candidate.lane,
          tier: plan.tier,
          usage: result.usage,
          cachedPromptTokens: result.cachedPromptTokens,
          createdAt: finishedAt,
        };
        try {
          await this.deps.cacheKv.put(cacheKey, JSON.stringify(answer), {
            expirationTtl: EXACT_CACHE_TTL_SECONDS,
          });
        } catch {
          // A cache write problem never blocks the answer.
        }
      }

      const headers = ciHeaders({
        requestId: envelope.requestId,
        provider: candidate.provider,
        model: candidate.model,
        lane: candidate.lane,
        failover,
        cache: cacheEligible ? "miss" : cacheHeader,
        tier: isAuto ? plan.tier : null,
        contentType: "application/json",
      });
      return {
        response: new Response(JSON.stringify(result.body), { status: 200, headers }),
        completion: Promise.resolve(),
      };
    }

    const lastCandidate = candidates.length > 0 ? candidates[candidates.length - 1]! : null;
    return this.finishFailure(
      envelope,
      startedAt,
      plan,
      lastCandidate,
      attempts,
      finalError(lastFailure, requestedModel, isAuto),
      failedBefore,
      failureReason,
    );
  }

  private async finishFailure(
    envelope: RouteEnvelope,
    startedAt: number,
    plan: RoutePlan | null,
    lastCandidate: RouteCandidate | null,
    attempts: RequestEventAttempt[],
    error: CiError,
    failover: boolean,
    failoverReason: string | null,
  ): Promise<HandleOutput> {
    await this.emitEvent(
      this.baseEvent(envelope, startedAt, {
        tier: plan?.tier ?? null,
        baselineModel: plan?.baselineModel ?? null,
        finalProvider: lastCandidate?.provider ?? null,
        finalModel: lastCandidate?.model ?? null,
        lane: lastCandidate?.lane ?? null,
        outcome: "failed",
        statusCode: error.status,
        latencyMs: this.now() - startedAt,
        attempts,
        failover: failover && attempts.filter((a) => a.outcome === "failed").length > 1,
        failoverReason: failover ? failoverReason : null,
        meta: { errorCode: error.code },
      }),
    );
    return this.jsonOutput(error, envelope.requestId);
  }

  private async serveCacheHit(
    envelope: RouteEnvelope,
    plan: RoutePlan,
    cached: CachedAnswer,
    catalogs: { native1api: ModelCatalog; cometapi: ModelCatalog },
    startedAt: number,
  ): Promise<HandleOutput> {
    const finishedAt = this.now();
    const isAuto = envelope.requestedModel === AUTO_MODEL;
    const usage: TokenUsage = {
      promptTokens: Math.max(cached.usage.promptTokens, 0),
      completionTokens: Math.max(cached.usage.completionTokens, 0),
      reasoningTokens: Math.max(cached.usage.reasoningTokens, 0),
    };
    const provider = cached.provider;
    const lane: Lane =
      cached.lane === "primary" || cached.lane === "backup"
        ? cached.lane
        : LANE_FOR_PROVIDER[provider];
    const tier: AutoTier | null =
      cached.tier && TIERS.includes(cached.tier) ? cached.tier : plan.tier;
    const cachedPromptTokens = Math.max(Math.round(cached.cachedPromptTokens ?? 0), 0);
    const baselineUsd = this.baselineUsd(
      plan,
      envelope.requestedModel,
      isAuto,
      catalogs,
      usage,
      cachedPromptTokens,
    );
    const tokensSaved = usage.promptTokens + usage.completionTokens + usage.reasoningTokens;

    await this.emitEvent(
      this.baseEvent(envelope, startedAt, {
        tier,
        baselineModel: plan.baselineModel,
        finalProvider: provider,
        finalModel: cached.model,
        lane,
        outcome: "ok",
        statusCode: 200,
        usage,
        costUsd: 0,
        baselineUsd,
        savedUsd: baselineUsd,
        latencyMs: finishedAt - startedAt,
        attempts: [],
        failover: false,
        failoverReason: null,
        cacheTier: 1,
        cacheHit: true,
        tokensSaved,
        meta: baselineUsd === 0 ? { pricing_unknown: true } : null,
      }),
    );

    const headers = ciHeaders({
      requestId: envelope.requestId,
      provider,
      model: cached.model,
      lane,
      failover: false,
      cache: "hit",
      tier: isAuto ? tier : null,
      contentType: "application/json",
    });
    return {
      response: new Response(JSON.stringify(cached.body), { status: 200, headers }),
      completion: Promise.resolve(),
    };
  }

  private serveStream(
    envelope: RouteEnvelope,
    plan: RoutePlan,
    candidate: RouteCandidate,
    gate: Extract<StreamGateResult, { kind: "committed" }>,
    catalogs: { native1api: ModelCatalog; cometapi: ModelCatalog },
    startedAt: number,
    attempts: RequestEventAttempt[],
    failover: boolean,
    failoverReason: string | null,
  ): HandleOutput {
    const isAuto = envelope.requestedModel === AUTO_MODEL;
    const headers = ciHeaders({
      requestId: envelope.requestId,
      provider: candidate.provider,
      model: candidate.model,
      lane: candidate.lane,
      failover,
      cache: envelope.cacheBypass ? "bypass" : "miss",
      tier: isAuto ? plan.tier : null,
      contentType: "text/event-stream; charset=utf-8",
      cacheControl: "no-cache",
    });

    const completion = gate.done
      .then(async (streamOutcome) => {
        try {
          const finishedAt = this.now();
          const money = this.computeMoney(
            plan,
            envelope.requestedModel,
            isAuto,
            candidate.provider,
            candidate.model,
            catalogs,
            streamOutcome.usage,
            streamOutcome.cachedPromptTokens,
          );
          const outcome = streamOutcome.outcome;
          const tokenCount =
            streamOutcome.usage.promptTokens +
            streamOutcome.usage.completionTokens +
            streamOutcome.usage.reasoningTokens;
          const recorded = outcome === "ok" || (outcome === "stream_interrupted" && tokenCount > 0);

          if (outcome === "ok") {
            await this.safeState(() =>
              this.deps.workspace.recordSpend({ now: finishedAt, costUsd: money.costUsd }),
            );
            await this.safeState(() =>
              this.deps.workspace.noteSuccess({ now: finishedAt, provider: candidate.provider }),
            );
          } else if (outcome === "stream_interrupted") {
            await this.safeState(() =>
              this.deps.workspace.noteFailure({
                now: finishedAt,
                provider: candidate.provider,
                cool: true,
              }),
            );
          }

          await this.emitEvent(
            this.baseEvent(envelope, startedAt, {
              tier: plan.tier,
              baselineModel: plan.baselineModel,
              finalProvider: candidate.provider,
              finalModel: candidate.model,
              lane: candidate.lane,
              outcome,
              statusCode: 200,
              usage: streamOutcome.usage,
              costUsd: recorded ? money.costUsd : 0,
              baselineUsd: recorded ? money.baselineUsd : 0,
              savedUsd: recorded ? money.savedUsd : 0,
              latencyMs: finishedAt - startedAt,
              attempts,
              failover,
              failoverReason: failover ? failoverReason : null,
              meta: money.pricingUnknown ? { pricing_unknown: true } : null,
            }),
          );
        } catch {
          // Post-stream bookkeeping is best effort.
        }
      })
      .catch(() => undefined);

    return {
      response: new Response(gate.body, { status: 200, headers }),
      completion,
    };
  }

  private async attemptNonStream(
    provider: ProviderId,
    model: string,
    body: Record<string, unknown>,
    apiKey: string,
    isAuto: boolean,
  ): Promise<NonStreamResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.firstByteMs);
    let response: Response;
    try {
      response = await this.fetchImpl(chatCompletionsUrl(provider), {
        method: "POST",
        headers: providerAuthHeaders(apiKey, true),
        body: JSON.stringify(buildUpstreamChatBody(body, model)),
        signal: controller.signal,
      });
    } catch {
      clearTimeout(timer);
      return {
        ok: false,
        failure: classifyNetworkError(provider, controller.signal.aborted),
      };
    }

    if (!response.ok) {
      const text = await safeText(response);
      clearTimeout(timer);
      return {
        ok: false,
        failure: classifyHttpError({
          provider,
          status: response.status,
          text,
          retryAfterSeconds: parseRetryAfterSeconds(response.headers),
          isAutoRequest: isAuto,
        }),
      };
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      clearTimeout(timer);
      return {
        ok: false,
        failure: controller.signal.aborted
          ? classifyNetworkError(provider, true)
          : classifyInvalidResponse(provider),
      };
    }
    clearTimeout(timer);

    const soft = detectSoftErrorInBody(parsed);
    if (soft !== null) {
      return { ok: false, failure: classifySoftError(provider, soft) };
    }
    const extracted = extractUsageFromRecord(parsed as { usage?: unknown });
    return {
      ok: true,
      body: parsed,
      usage: extracted.usage,
      cachedPromptTokens: extracted.cachedPromptTokens,
    };
  }

  private async attemptStream(
    provider: ProviderId,
    model: string,
    body: Record<string, unknown>,
    apiKey: string,
    attemptStart: number,
    isAuto: boolean,
  ): Promise<StreamAttemptResult> {
    const controller = new AbortController();
    const deadline = attemptStart + this.firstByteMs;
    const timer = setTimeout(() => controller.abort(), this.firstByteMs);
    let response: Response;
    try {
      response = await this.fetchImpl(chatCompletionsUrl(provider), {
        method: "POST",
        headers: { ...providerAuthHeaders(apiKey, true), Accept: "text/event-stream" },
        body: JSON.stringify(buildUpstreamChatBody(body, model)),
        signal: controller.signal,
      });
    } catch {
      clearTimeout(timer);
      return {
        ok: false,
        failure: classifyNetworkError(provider, controller.signal.aborted),
      };
    }
    clearTimeout(timer);

    if (!response.ok) {
      const text = await safeText(response);
      return {
        ok: false,
        failure: classifyHttpError({
          provider,
          status: response.status,
          text,
          retryAfterSeconds: parseRetryAfterSeconds(response.headers),
          isAutoRequest: isAuto,
        }),
      };
    }

    const gate = await gateUpstreamStream({
      response,
      abort: () => controller.abort(),
      firstByteDeadlineAt: deadline,
      stallMs: this.stallMs,
      now: this.now,
    });
    if (gate.kind === "failed") {
      const f = gate.failure;
      return {
        ok: false,
        failure: {
          reason: f.reason,
          cool: f.cool,
          failover: true,
          final: false,
          status: null,
          retryAfterSeconds: null,
          errorCode: f.cool ? "providers_unavailable" : "provider_insufficient_balance",
          message: `${providerLabel(provider)} ${f.message}`,
        },
      };
    }
    return { ok: true, gate };
  }

  private computeMoney(
    plan: RoutePlan,
    requestedModel: string,
    isAuto: boolean,
    provider: ProviderId,
    modelId: string,
    catalogs: { native1api: ModelCatalog; cometapi: ModelCatalog },
    usage: TokenUsage,
    cachedPromptTokens: number,
  ): Money {
    const finalPrice = priceOf(priceFor(provider, modelId, catalogs));
    if (!finalPrice) {
      return { costUsd: 0, baselineUsd: 0, savedUsd: 0, pricingUnknown: true };
    }
    const costUsd = computeCostUsd(usage, finalPrice, { cachedPromptTokens });
    const baselineUsd = this.baselineUsd(
      plan,
      requestedModel,
      isAuto,
      catalogs,
      usage,
      cachedPromptTokens,
    );
    return {
      costUsd,
      baselineUsd,
      savedUsd: computeSavingsUsd(baselineUsd, costUsd),
      pricingUnknown: false,
    };
  }

  private baselineUsd(
    plan: RoutePlan,
    requestedModel: string,
    isAuto: boolean,
    catalogs: { native1api: ModelCatalog; cometapi: ModelCatalog },
    usage: TokenUsage,
    cachedPromptTokens: number,
  ): number {
    const baselineModelId = isAuto ? plan.baselineModel : requestedModel;
    if (!baselineModelId) return 0;
    const baselineModel =
      priceFor("native1api", baselineModelId, catalogs) ??
      priceFor("cometapi", baselineModelId, catalogs);
    const price = priceOf(baselineModel);
    if (!price) return 0;
    return computeCostUsd(usage, price, { cachedPromptTokens });
  }

  private baseEvent(
    envelope: RouteEnvelope,
    startedAt: number,
    overrides: Partial<RequestEventV1>,
  ): RequestEventV1 {
    return {
      id: newId("evt"),
      v: 1,
      requestId: envelope.requestId,
      workspaceId: envelope.workspaceId,
      ts: startedAt,
      requestedModel: envelope.requestedModel,
      tier: null,
      baselineModel: null,
      finalProvider: null,
      finalModel: null,
      lane: null,
      outcome: "failed",
      statusCode: null,
      usage: { ...ZERO_USAGE },
      costUsd: 0,
      baselineUsd: 0,
      savedUsd: 0,
      latencyMs: Math.max(this.now() - startedAt, 0),
      attempts: [],
      failover: false,
      failoverReason: null,
      cacheTier: 0,
      cacheHit: false,
      tokensSaved: 0,
      isPublic: envelope.isPublic,
      colo: envelope.colo,
      meta: null,
      ...overrides,
    };
  }

  private async emitEvent(event: RequestEventV1): Promise<void> {
    if (!this.deps.events) return;
    try {
      await this.deps.events.send(redactValue(event));
    } catch {
      // Logging never blocks a request.
    }
  }

  private async safeState(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch {
      // State bookkeeping must not turn a finished answer into an error.
    }
  }

  private jsonOutput(error: CiError, requestId: string): HandleOutput {
    const headers = new Headers({
      "Content-Type": "application/json",
      "x-request-id": requestId,
    });
    return {
      response: new Response(JSON.stringify(error.toBody()), {
        status: error.status,
        headers,
      }),
      completion: Promise.resolve(),
    };
  }
}

export type { D1Database };
