import { Hono, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { unwrapRpc } from "@ci/cf";
import {
  AUTO_MODEL,
  CiError,
  effectiveMode,
  effectiveWorkspaceMode,
  hashClientKey,
  isAutoEligible,
  LANE_FOR_PROVIDER,
  newId,
  PLANS,
  selectTierCandidates,
  timingSafeEqual,
  type AutoTier,
  type Lane,
  type ModelCapabilities,
  type ModelCatalog,
  type PlanId,
  type ProviderId,
} from "@ci/core";
import { registerAdminRoutes } from "./admin";
import { readCatalog } from "./catalogs";
import { bearerToken, MAX_BODY_BYTES, readJsonObject } from "./http";
import { registerPublicRoutes } from "./public";
import type {
  ControlStateView,
  GatewayDeps,
  RouteEnvelope,
  WorkspaceSummaryView,
} from "./types";

export type GatewayHonoEnv = { Variables: { requestId: string } };
type GatewayApp = Hono<GatewayHonoEnv>;

const ALLOWED_ORIGINS = new Set([
  "https://costimplodeai.com",
  "https://www.costimplodeai.com",
  "https://app.costimplodeai.com",
  "https://dash.costimplodeai.com",
  "https://console.costimplodeai.com",
]);
const EXPOSED_HEADERS =
  "x-request-id, x-ci-provider, x-ci-model, x-ci-lane, x-ci-failover, x-ci-cache, x-ci-tier";
const ALLOWED_REQUEST_HEADERS =
  "authorization, content-type, x-ci-cache, x-ci-latency-tolerance, x-ci-session-id, x-request-id";

const TIERS: readonly AutoTier[] = ["economy", "balanced", "frontier"];

interface KeyAuthRow {
  key_id: string;
  workspace_id: string;
  key_status: string;
  revoked_at: number | null;
  plan: string;
  workspace_status: string;
  public_stats_enabled: number;
}

interface AuthedKey {
  keyId: string;
  workspaceId: string;
  plan: PlanId;
  isPublic: boolean;
}

interface ModelListing {
  id: string;
  object: "model";
  created: number;
  owned_by: string;
  ci: {
    lanes: Lane[];
    providers: ProviderId[];
    prices: {
      input_usd_per_mtok: number | null;
      output_usd_per_mtok: number | null;
      cached_input_usd_per_mtok: number | null;
    } | null;
    context_window: number | null;
    capabilities: ModelCapabilities;
    tier_band: AutoTier[];
    non_sla: boolean;
    /** Free-pool weight (free models only). Paid models have no weight. */
    free_weight: number | null;
    subscription_weight: number | null;
    free_daily: boolean | null;
  };
}

function cfColo(request: Request): string | null {
  const cf = (request as unknown as { cf?: { colo?: unknown } }).cf;
  return cf !== undefined && typeof cf.colo === "string" ? cf.colo : null;
}

function invalidApiKey(): CiError {
  return new CiError(
    "invalid_api_key",
    "Missing or invalid API key. Send Authorization: Bearer ci_live_...",
  );
}

async function authenticateClient(deps: GatewayDeps, request: Request): Promise<AuthedKey> {
  const token = bearerToken(request.headers.get("authorization"));
  if (!token || !token.startsWith("ci_live_")) throw invalidApiKey();
  const hash = await hashClientKey(token);
  const row = await deps.db
    .prepare(
      `SELECT k.id AS key_id, k.workspace_id AS workspace_id, k.status AS key_status,
              k.revoked_at AS revoked_at, w.plan AS plan, w.status AS workspace_status,
              w.public_stats_enabled AS public_stats_enabled
         FROM api_keys k
         JOIN workspaces w ON w.id = k.workspace_id
        WHERE k.key_hash = ?`,
    )
    .bind(hash)
    .first<KeyAuthRow>();
  if (
    !row ||
    row.key_status !== "active" ||
    row.revoked_at !== null ||
    row.workspace_status !== "active"
  ) {
    throw invalidApiKey();
  }
  const plan: PlanId = row.plan === "pro" || row.plan === "team" ? row.plan : "free";
  return {
    keyId: row.key_id,
    workspaceId: row.workspace_id,
    plan,
    isPublic: row.public_stats_enabled === 1,
  };
}

/** Launch gate. Standby and maintenance refuse; a control error fails closed as standby. */
async function requireLive(deps: GatewayDeps): Promise<ControlStateView> {
  let control: ControlStateView;
  try {
    control = unwrapRpc(await deps.control.getControl());
  } catch {
    throw new CiError(
      "gateway_standby",
      "The gateway is starting up. Requests open when the operator flips it to Live.",
    );
  }
  if (control.launchState === "maintenance") {
    throw new CiError(
      "gateway_maintenance",
      control.maintenanceMessage || "The gateway is under maintenance. Try again shortly.",
    );
  }
  if (control.launchState !== "live") {
    throw new CiError(
      "gateway_standby",
      "The gateway is in Standby. Requests open when the operator flips it to Live.",
    );
  }
  return control;
}

function keysFromStatuses(
  statuses: Array<{ provider: ProviderId; status: string }>,
): { native1api: boolean; cometapi: boolean } {
  return {
    native1api: statuses.some((s) => s.provider === "native1api" && s.status === "verified"),
    cometapi: statuses.some((s) => s.provider === "cometapi" && s.status === "verified"),
  };
}

function buildModels(
  mode: ReturnType<typeof effectiveMode>,
  native: ModelCatalog,
  comet: ModelCatalog,
): ModelListing[] {
  const laneProviders: ProviderId[] =
    mode === "auto"
      ? ["native1api", "cometapi"]
      : mode === "native1api_only"
        ? ["native1api"]
        : ["cometapi"];
  const catalogBy: Record<ProviderId, ModelCatalog> = { native1api: native, cometapi: comet };

  const autoItem: ModelListing = {
    id: AUTO_MODEL,
    object: "model",
    created: 0,
    owned_by: "costimplodeai",
    ci: {
      lanes: laneProviders.map((provider) => LANE_FOR_PROVIDER[provider]),
      providers: [...laneProviders],
      prices: null,
      context_window: null,
      capabilities: { tools: true, structuredOutput: true, reasoning: true, vision: false },
      tier_band: [...TIERS],
      non_sla: false,
      free_weight: null,
      subscription_weight: null,
      free_daily: null,
    },
  };

  const items: ModelListing[] = [autoItem];
  const seen = new Map<string, ModelListing>();
  for (const provider of laneProviders) {
    const catalog = catalogBy[provider];
    const lane = LANE_FOR_PROVIDER[provider];
    for (const model of catalog.models) {
      const existing = seen.get(model.modelId);
      if (existing) {
        if (!existing.ci.lanes.includes(lane)) existing.ci.lanes.push(lane);
        if (!existing.ci.providers.includes(provider)) existing.ci.providers.push(provider);
        continue;
      }
      const tierBand: AutoTier[] = [];
      if (isAutoEligible(model)) {
        for (const tier of TIERS) {
          if (selectTierCandidates(tier, catalog.models).some((m) => m.modelId === model.modelId)) {
            tierBand.push(tier);
          }
        }
      }
      const listing: ModelListing = {
        id: model.modelId,
        object: "model",
        created: Math.floor((catalog.fetchedAt || 0) / 1000),
        owned_by: provider,
        ci: {
          lanes: [lane],
          providers: [provider],
          prices: model.pricingKnown
            ? {
                input_usd_per_mtok: model.inputUsdPerMtok,
                output_usd_per_mtok: model.outputUsdPerMtok,
                cached_input_usd_per_mtok: model.cachedInputUsdPerMtok,
              }
            : null,
          context_window: model.contextWindow,
          capabilities: model.capabilities,
          tier_band: tierBand,
          non_sla: model.nonSla,
          free_weight: model.freeWeight ?? null,
          subscription_weight: model.subscriptionWeight ?? null,
          free_daily: model.freeDaily ?? null,
        },
      };
      seen.set(model.modelId, listing);
      items.push(listing);
    }
  }
  return items;
}

/** Build the Gateway Hono app with injected dependencies (testable in-process). */
export function createGatewayApp(deps: GatewayDeps): GatewayApp {
  const app = new Hono<GatewayHonoEnv>();
  const now = () => (deps.now ?? Date.now)();

  // Every response carries x-request-id. Incoming ids are never trusted.
  app.use("*", async (c, next) => {
    const requestId = newId("req");
    c.set("requestId", requestId);
    await next();
    if (!c.res.headers.has("x-request-id")) {
      try {
        c.res.headers.set("x-request-id", requestId);
      } catch {
        // Finalized headers on a proxied response already carry the Router's id.
      }
    }
  });

  // No wildcard CORS: only the project's own site origins get CORS headers; other
  // browser origins are refused. Server-side calls (no Origin header) always work.
  const originMiddleware: MiddlewareHandler<GatewayHonoEnv> = async (c, next) => {
    const origin = c.req.header("origin");
    if (!origin) {
      await next();
      return;
    }
    const requestId = c.get("requestId");
    if (!ALLOWED_ORIGINS.has(origin)) {
      return c.json(
        {
          error: {
            message: "Browser requests from this origin are not allowed. Call the API from a server.",
            type: "ci_error",
            code: "invalid_request",
            param: null,
          },
        },
        403,
        { "x-request-id": requestId },
      );
    }
    if (c.req.method === "OPTIONS") {
      return c.body(null, 204, {
        "x-request-id": requestId,
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": ALLOWED_REQUEST_HEADERS,
        "Access-Control-Max-Age": "600",
        Vary: "Origin",
      });
    }
    await next();
    try {
      c.res.headers.set("Access-Control-Allow-Origin", origin);
      c.res.headers.append("Vary", "Origin");
      c.res.headers.set("Access-Control-Expose-Headers", EXPOSED_HEADERS);
    } catch {
      // Headers already finalized; the browser then treats the response as opaque.
    }
  };
  app.use("/v1/*", originMiddleware);
  app.use("/admin/*", originMiddleware);

  app.get("/health", (c) =>
    c.json({ ok: true, service: "gateway" }, 200, { "x-request-id": c.get("requestId") }),
  );

  registerPublicRoutes(app, deps);
  registerAdminRoutes(app, deps);

  // ----- Authenticated user API -----

  app.post("/v1/chat/completions", async (c) => {
    const requestId = c.get("requestId");
    const request = c.req.raw;
    const key = await authenticateClient(deps, request);
    await requireLive(deps);

    const tolerance = request.headers.get("x-ci-latency-tolerance");
    if (tolerance !== null) {
      if (tolerance === "async-24h") {
        throw new CiError("not_enabled", "Async 24h requests are not enabled yet.");
      }
      if (tolerance !== "realtime") {
        throw new CiError(
          "invalid_request",
          'x-ci-latency-tolerance must be "realtime" or "async-24h".',
          { param: "x-ci-latency-tolerance" },
        );
      }
    }

    const body = await readJsonObject(request, { maxBytes: MAX_BODY_BYTES });
    const model = body.model;
    if (typeof model !== "string" || model.trim().length === 0) {
      throw new CiError("invalid_request", '"model" is required and must be a non-empty string.', {
        param: "model",
      });
    }
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      throw new CiError("invalid_request", '"messages" is required and must be a non-empty array.', {
        param: "messages",
      });
    }
    if (body.stream !== undefined && typeof body.stream !== "boolean") {
      throw new CiError("invalid_request", '"stream" must be a boolean.', { param: "stream" });
    }
    const stream = body.stream === true;
    const cacheBypass = (request.headers.get("x-ci-cache") ?? "").toLowerCase() === "bypass";

    const ts = now();
    const admitted = unwrapRpc(
      await deps.workspace(key.workspaceId).admitRequest({
        now: ts,
        keyId: key.keyId,
        planMonthlyRequests: PLANS[key.plan].monthlyRequests,
      }),
    );
    if (!admitted.allowed) {
      const status = admitted.code === "budget_exceeded" ? 402 : 429;
      const headers: Record<string, string> = { "x-request-id": requestId };
      if (admitted.retryAfterSeconds !== null) {
        headers["Retry-After"] = String(admitted.retryAfterSeconds);
      }
      const error = new CiError(admitted.code, admitted.message, { status });
      return c.json(error.toBody(), status as ContentfulStatusCode, headers);
    }

    // Lazy last-used update: at most one D1 write per key per minute, off the response path.
    const touch = deps.db
      .prepare(
        "UPDATE api_keys SET last_used_at = ? WHERE id = ? AND (last_used_at IS NULL OR last_used_at < ?)",
      )
      .bind(ts, key.keyId, ts - 60_000)
      .run()
      .catch(() => undefined);
    if (deps.waitUntil) deps.waitUntil(touch);
    else void touch;

    const envelope: RouteEnvelope = {
      requestId,
      workspaceId: key.workspaceId,
      keyId: key.keyId,
      plan: key.plan,
      isPublic: key.isPublic,
      requestedModel: model.trim(),
      body,
      stream,
      cacheBypass,
      colo: deps.colo ? deps.colo(request) : cfColo(request),
    };
    let response: Response;
    try {
      response = await deps.route(envelope);
    } catch {
      throw new CiError(
        "providers_unavailable",
        "The gateway is temporarily unavailable. Try again shortly.",
      );
    }
    return response;
  });

  app.get("/v1/models", async (c) => {
    const requestId = c.get("requestId");
    const key = await authenticateClient(deps, c.req.raw);
    const control = await requireLive(deps);
    const ts = now();
    const [summary, statuses, native, comet] = await Promise.all([
      (async () => unwrapRpc(await deps.workspace(key.workspaceId).getSummary({ now: ts })))(),
      (async () => unwrapRpc(await deps.vault.getProviderStatus(key.workspaceId)))(),
      readCatalog("native1api", deps.configKv, deps.db),
      readCatalog("cometapi", deps.configKv, deps.db),
    ]);
    const keys = keysFromStatuses(statuses);
    const mode = effectiveMode(
      control.masterMode,
      effectiveWorkspaceMode(summary.settings.mode, keys),
    );
    const data = buildModels(mode, native, comet);
    return c.json(
      { object: "list", data },
      200,
      { "x-request-id": requestId, "Cache-Control": "no-store" },
    );
  });

  app.get("/v1/health/gateways", async (c) => {
    const requestId = c.get("requestId");
    const key = await authenticateClient(deps, c.req.raw);
    const control = await requireLive(deps);
    const ts = now();
    const [summary, statuses, native, comet] = await Promise.all([
      (async () => unwrapRpc(await deps.workspace(key.workspaceId).getSummary({ now: ts })))(),
      (async () => unwrapRpc(await deps.vault.getProviderStatus(key.workspaceId)))(),
      readCatalog("native1api", deps.configKv, deps.db),
      readCatalog("cometapi", deps.configKv, deps.db),
    ]);
    const keys = keysFromStatuses(statuses);
    const workspaceMode = effectiveWorkspaceMode(summary.settings.mode, keys);
    const effectiveWorkspace = workspaceMode;
    const effective = effectiveMode(control.masterMode, workspaceMode);
    const statusOf = (provider: ProviderId): string =>
      statuses.find((s) => s.provider === provider)?.status ?? "missing";
    const lane = (provider: ProviderId, catalog: ModelCatalog) => ({
      key_status: statusOf(provider),
      models: catalog.models.length,
      catalog_updated_at: catalog.fetchedAt > 0 ? catalog.fetchedAt : null,
    });
    return c.json(
      {
        launch_state: control.launchState,
        master_mode: control.masterMode,
        workspace_mode: summary.settings.mode,
        effective_workspace_mode: effectiveWorkspace,
        effective_mode: effective,
        lanes: {
          native1api: lane("native1api", native),
          cometapi: lane("cometapi", comet),
        },
        cooldowns: {
          native1api: cooldownJson(summary, "native1api"),
          cometapi: cooldownJson(summary, "cometapi"),
        },
        updated_at: summary.updatedAt,
      },
      200,
      { "x-request-id": requestId, "Cache-Control": "no-store" },
    );
  });

  // ----- Internal Tail -> Async ingest -----

  app.post("/__internal/ingest", async (c) => {
    const requestId = c.get("requestId");
    const token = c.req.header("x-ci-tail-token");
    if (!token || deps.tailIngestToken.length === 0 || !timingSafeEqual(token, deps.tailIngestToken)) {
      return c.json(
        {
          error: {
            message: "Invalid tail token.",
            type: "ci_error",
            code: "invalid_api_key",
            param: null,
          },
        },
        401,
        { "x-request-id": requestId },
      );
    }
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new CiError("invalid_request", "Request body must be valid JSON.");
    }
    let forwarded: Response;
    try {
      forwarded = await deps.ingestBatch(body);
    } catch {
      throw new CiError("internal_error", "Log ingest is unavailable.");
    }
    let text = "";
    try {
      text = await forwarded.text();
    } catch {
      // Empty body from Async.
    }
    return new Response(text, {
      status: forwarded.status,
      headers: { "Content-Type": "application/json", "x-request-id": requestId },
    });
  });

  app.notFound((c) =>
    c.json(
      { error: { message: "Not found.", type: "ci_error", code: "invalid_request", param: null } },
      404,
      { "x-request-id": c.get("requestId") },
    ),
  );

  app.onError((error, c) => {
    const requestId = c.get("requestId");
    if (error instanceof CiError) {
      return c.json(error.toBody(), error.status as ContentfulStatusCode, {
        "x-request-id": requestId,
      });
    }
    return c.json(
      { error: { message: "Internal error", type: "ci_error", code: "internal_error", param: null } },
      500,
      { "x-request-id": requestId },
    );
  });

  return app;
}

function cooldownJson(summary: WorkspaceSummaryView, provider: ProviderId) {
  const row = summary.cooldowns[provider];
  return {
    provider: row.provider,
    failures: row.failures,
    cooldown_until: row.cooldownUntil,
    last_failure_at: row.lastFailureAt,
    cooling: row.cooling,
  };
}

