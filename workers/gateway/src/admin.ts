import type { Hono } from "hono";
import { unwrapRpc } from "@ci/cf";
import {
  CiError,
  generateClientKey,
  hashClientKey,
  newId,
  redactValue,
  roundUsd,
  timingSafeEqual,
  type GatewayMode,
  type LaunchState,
  type MasterMode,
  type PlanId,
  type ProviderId,
} from "@ci/core";
import { readCatalog } from "./catalogs";
import { bearerToken, readJsonObject, readOptionalJsonObject } from "./http";
import type {
  CooldownView,
  ControlStateView,
  GatewayDeps,
  ProviderKeyResultView,
  ProviderStatusView,
  SettingsPatchView,
  WorkspaceCountersView,
  WorkspaceSettingsView,
} from "./types";

type AdminApp = Hono<{ Variables: { requestId: string } }>;

const MODES: readonly GatewayMode[] = ["auto", "native1api_only", "cometapi_only"];
const LAUNCH_STATES: readonly LaunchState[] = ["standby", "live", "maintenance"];
const MASTER_MODES: readonly MasterMode[] = [
  "normal",
  "force_native1api_only",
  "force_cometapi_only",
];
const PLANS_IDS: readonly PlanId[] = ["free", "pro", "team"];
const ADMIN_ACTOR = "admin";

interface WorkspaceRow {
  id: string;
  name: string;
  slug: string;
  plan: string;
  status: string;
  public_stats_enabled: number;
  created_at: number;
}

interface WorkspaceListRow extends WorkspaceRow {
  key_count: number;
  active_key_count: number;
  event_count: number;
  requests: number;
  cost_usd: number;
}

interface KeyRow {
  id: string;
  workspace_id: string;
  label: string;
  prefix: string;
  status: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

interface RecentEventRow {
  request_id: string;
  ts: number;
  requested_model: string;
  tier: string | null;
  final_model: string | null;
  final_provider: string | null;
  lane: string | null;
  outcome: string;
  status_code: number | null;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  cost_usd: number;
  baseline_usd: number;
  saved_usd: number;
  latency_ms: number;
  failover: number;
  failover_reason: string | null;
  cache_tier: number;
  cache_hit: number;
}

const WORKSPACE_COLUMNS =
  "id, name, slug, plan, status, public_stats_enabled, created_at";

function workspaceJson(row: WorkspaceRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    plan: row.plan,
    status: row.status,
    public_stats_enabled: row.public_stats_enabled === 1,
    created_at: row.created_at,
  };
}

function keyJson(row: KeyRow): Record<string, unknown> {
  return {
    id: row.id,
    label: row.label,
    prefix: row.prefix,
    status: row.status,
    created_at: row.created_at,
    last_used_at: row.last_used_at,
    revoked_at: row.revoked_at,
  };
}

function settingsJson(settings: WorkspaceSettingsView): Record<string, unknown> {
  return {
    mode: settings.mode,
    daily_cap_usd: settings.dailyCapUsd,
    monthly_cap_usd: settings.monthlyCapUsd,
    rpm_limit: settings.rpmLimit,
    monthly_request_limit: settings.monthlyRequestLimit,
    cache_enabled: settings.cacheEnabled,
    semantic_cache_enabled: settings.semanticCacheEnabled,
  };
}

function countersJson(counters: WorkspaceCountersView): Record<string, unknown> {
  return {
    day: counters.day,
    month: counters.month,
    day_requests: counters.dayRequests,
    day_spent_usd: roundUsd(counters.daySpentUsd),
    month_requests: counters.monthRequests,
    month_spent_usd: roundUsd(counters.monthSpentUsd),
    minute: counters.minute,
    minute_count: counters.minuteCount,
  };
}

function cooldownJson(cooldown: CooldownView): Record<string, unknown> {
  return {
    provider: cooldown.provider,
    failures: cooldown.failures,
    cooldown_until: cooldown.cooldownUntil,
    last_failure_at: cooldown.lastFailureAt,
    cooling: cooldown.cooling,
  };
}

function cooldownsJson(
  cooldowns: Record<ProviderId, CooldownView>,
): Record<string, unknown> {
  return {
    native1api: cooldownJson(cooldowns.native1api),
    cometapi: cooldownJson(cooldowns.cometapi),
  };
}

function controlJson(control: ControlStateView): Record<string, unknown> {
  return {
    launch_state: control.launchState,
    master_mode: control.masterMode,
    maintenance_message: control.maintenanceMessage,
    updated_at: control.updatedAt,
    updated_by: control.updatedBy,
  };
}

function providerStatusJson(status: ProviderStatusView): Record<string, unknown> {
  return {
    provider: status.provider,
    status: status.status,
    key_hint: status.keyHint,
    verified_at: status.verifiedAt,
    last_error: status.lastError,
  };
}

function providerKeyResultJson(result: ProviderKeyResultView): Record<string, unknown> {
  return {
    ...providerStatusJson(result),
    model_count: result.modelCount,
    catalog_fetched_at: result.catalogFetchedAt,
  };
}

function assertProvider(value: string): ProviderId {
  if (value !== "native1api" && value !== "cometapi") {
    throw new CiError("invalid_request", 'provider must be "native1api" or "cometapi".', {
      param: "provider",
    });
  }
  return value;
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return base.length > 0 ? base : "workspace";
}

async function loadWorkspace(deps: GatewayDeps, id: string): Promise<WorkspaceRow | null> {
  return deps.db
    .prepare(`SELECT ${WORKSPACE_COLUMNS} FROM workspaces WHERE id = ?`)
    .bind(id)
    .first<WorkspaceRow>();
}

async function requireWorkspace(deps: GatewayDeps, id: string): Promise<WorkspaceRow> {
  const row = await loadWorkspace(deps, id);
  if (!row) {
    throw new CiError("invalid_request", "Workspace not found.", { status: 404 });
  }
  return row;
}

async function audit(
  deps: GatewayDeps,
  action: string,
  target: string,
  detail: Record<string, unknown>,
  now: number,
): Promise<void> {
  await deps.db
    .prepare(
      "INSERT INTO audit_log (id, ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      newId("aud"),
      now,
      ADMIN_ACTOR,
      action,
      target,
      JSON.stringify(redactValue(detail)),
    )
    .run();
}

/** Operator-only `/admin/*` routes. Every write adds an `audit_log` row. */
export function registerAdminRoutes(app: AdminApp, deps: GatewayDeps): void {
  const now = () => (deps.now ?? Date.now)();

  app.use("/admin/*", async (c, next) => {
    const token = bearerToken(c.req.header("authorization"));
    if (!token || deps.adminToken.length === 0 || !timingSafeEqual(token, deps.adminToken)) {
      return c.json(
        {
          error: {
            message: "Admin token is missing or invalid.",
            type: "ci_error",
            code: "invalid_api_key",
            param: null,
          },
        },
        401,
        { "x-request-id": c.get("requestId") },
      );
    }
    await next();
  });

  // ----- Workspaces and keys -----

  app.post("/admin/workspaces", async (c) => {
    const body = await readJsonObject(c.req.raw);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (name.length === 0 || name.length > 100) {
      throw new CiError("invalid_request", '"name" is required and must be 1 to 100 characters.', {
        param: "name",
      });
    }
    const planValue = body.plan === undefined ? "free" : body.plan;
    if (typeof planValue !== "string" || !PLANS_IDS.includes(planValue as PlanId)) {
      throw new CiError("invalid_request", 'plan must be "free", "pro", or "team".', {
        param: "plan",
      });
    }
    const plan = planValue as PlanId;
    const ts = now();
    const id = newId("ws");
    const slug = `${slugify(name)}-${newId("s").slice(2, 8)}`;
    await deps.db
      .prepare(
        `INSERT INTO workspaces (id, name, slug, plan, status, public_stats_enabled, created_at)
         VALUES (?, ?, ?, ?, 'active', 1, ?)`,
      )
      .bind(id, name, slug, plan, ts)
      .run();
    const row: WorkspaceRow = {
      id,
      name,
      slug,
      plan,
      status: "active",
      public_stats_enabled: 1,
      created_at: ts,
    };
    await audit(deps, "workspace.create", id, { name, plan }, ts);
    return c.json({ workspace: workspaceJson(row) }, 201, { "x-request-id": c.get("requestId") });
  });

  app.get("/admin/workspaces", async (c) => {
    const rows = await deps.db
      .prepare(
        `SELECT w.id, w.name, w.slug, w.plan, w.status, w.public_stats_enabled, w.created_at,
                (SELECT COUNT(*) FROM api_keys k WHERE k.workspace_id = w.id) AS key_count,
                (SELECT COUNT(*) FROM api_keys k
                  WHERE k.workspace_id = w.id AND k.status = 'active' AND k.revoked_at IS NULL) AS active_key_count,
                (SELECT COUNT(*) FROM request_events e WHERE e.workspace_id = w.id) AS event_count,
                (SELECT COALESCE(SUM(r.requests), 0) FROM rollups_daily r
                  WHERE r.scope = 'workspace' AND r.workspace_id = w.id) AS requests,
                (SELECT COALESCE(SUM(r.cost_usd), 0) FROM rollups_daily r
                  WHERE r.scope = 'workspace' AND r.workspace_id = w.id) AS cost_usd
           FROM workspaces w
          ORDER BY w.created_at DESC, w.id ASC`,
      )
      .all<WorkspaceListRow>();
    return c.json(
      {
        workspaces: rows.results.map((row) => ({
          ...workspaceJson(row),
          key_count: row.key_count,
          active_key_count: row.active_key_count,
          event_count: row.event_count,
          requests: row.requests,
          cost_usd: roundUsd(row.cost_usd ?? 0),
        })),
      },
      200,
      { "x-request-id": c.get("requestId"), "Cache-Control": "no-store" },
    );
  });

  app.get("/admin/workspaces/:id", async (c) => {
    const id = c.req.param("id");
    const row = await requireWorkspace(deps, id);
    const ts = now();
    const [keys, statuses, summary] = await Promise.all([
      deps.db
        .prepare(
          `SELECT id, workspace_id, label, prefix, status, created_at, last_used_at, revoked_at
             FROM api_keys WHERE workspace_id = ? ORDER BY created_at ASC, id ASC`,
        )
        .bind(id)
        .all<KeyRow>(),
      (async () => unwrapRpc(await deps.vault.getProviderStatus(id)))(),
      (async () => unwrapRpc(await deps.workspace(id).getSummary({ now: ts })))(),
    ]);
    return c.json(
      {
        workspace: workspaceJson(row),
        keys: keys.results.map(keyJson),
        providers: statuses.map(providerStatusJson),
        settings: settingsJson(summary.settings),
        counters: countersJson(summary.counters),
        cooldowns: cooldownsJson(summary.cooldowns),
      },
      200,
      { "x-request-id": c.get("requestId"), "Cache-Control": "no-store" },
    );
  });

  app.post("/admin/workspaces/:id/keys", async (c) => {
    const id = c.req.param("id");
    await requireWorkspace(deps, id);
    const body = await readOptionalJsonObject(c.req.raw);
    let label = "Default";
    if (body.label !== undefined) {
      if (typeof body.label !== "string" || body.label.trim().length === 0 || body.label.trim().length > 60) {
        throw new CiError("invalid_request", '"label" must be 1 to 60 characters.', {
          param: "label",
        });
      }
      label = body.label.trim();
    }
    const ts = now();
    const generated = generateClientKey();
    const keyId = newId("key");
    const hash = await hashClientKey(generated.key);
    await deps.db
      .prepare(
        `INSERT INTO api_keys (id, workspace_id, label, prefix, key_hash, status, created_at)
         VALUES (?, ?, ?, ?, ?, 'active', ?)`,
      )
      .bind(keyId, id, label, generated.prefix, hash, ts)
      .run();
    await audit(deps, "key.create", `${id}:${keyId}`, { label, prefix: generated.prefix }, ts);
    return c.json(
      {
        key: {
          id: keyId,
          label,
          prefix: generated.prefix,
          status: "active",
          created_at: ts,
          last_used_at: null,
          revoked_at: null,
        },
        secret: generated.key,
      },
      201,
      { "x-request-id": c.get("requestId"), "Cache-Control": "no-store" },
    );
  });

  app.post("/admin/workspaces/:id/keys/:keyId/revoke", async (c) => {
    const id = c.req.param("id");
    const keyId = c.req.param("keyId");
    await requireWorkspace(deps, id);
    const row = await deps.db
      .prepare(
        `SELECT id, workspace_id, label, prefix, status, created_at, last_used_at, revoked_at
           FROM api_keys WHERE id = ? AND workspace_id = ?`,
      )
      .bind(keyId, id)
      .first<KeyRow>();
    if (!row) {
      throw new CiError("invalid_request", "API key not found.", { status: 404 });
    }
    if (row.revoked_at !== null) {
      return c.json(
        { key: keyJson(row), revoked: false, already_revoked: true },
        200,
        { "x-request-id": c.get("requestId") },
      );
    }
    const ts = now();
    await deps.db
      .prepare("UPDATE api_keys SET status = 'revoked', revoked_at = ? WHERE id = ? AND workspace_id = ?")
      .bind(ts, keyId, id)
      .run();
    await audit(deps, "key.revoke", `${id}:${keyId}`, { label: row.label, prefix: row.prefix }, ts);
    return c.json(
      {
        key: { ...keyJson(row), status: "revoked", revoked_at: ts },
        revoked: true,
        already_revoked: false,
      },
      200,
      { "x-request-id": c.get("requestId") },
    );
  });

  // ----- Provider keys (through Vault RPC) -----

  app.put("/admin/workspaces/:id/providers/:provider", async (c) => {
    const id = c.req.param("id");
    const provider = assertProvider(c.req.param("provider"));
    await requireWorkspace(deps, id);
    const body = await readJsonObject(c.req.raw);
    const apiKey = body.api_key;
    if (typeof apiKey !== "string" || apiKey.trim().length === 0) {
      throw new CiError("invalid_request", '"api_key" is required.', { param: "api_key" });
    }
    const result = unwrapRpc(await deps.vault.saveProviderKey(id, provider, apiKey.trim()));
    const ts = now();
    await audit(
      deps,
      "provider.save",
      `${id}:${provider}`,
      { provider, status: result.status, key_hint: result.keyHint, model_count: result.modelCount },
      ts,
    );
    return c.json(
      { provider: providerKeyResultJson(result) },
      200,
      { "x-request-id": c.get("requestId"), "Cache-Control": "no-store" },
    );
  });

  app.post("/admin/workspaces/:id/providers/:provider/verify", async (c) => {
    const id = c.req.param("id");
    const provider = assertProvider(c.req.param("provider"));
    await requireWorkspace(deps, id);
    const result = unwrapRpc(await deps.vault.verifyProviderKey(id, provider));
    const ts = now();
    await audit(
      deps,
      "provider.verify",
      `${id}:${provider}`,
      { provider, status: result.status, model_count: result.modelCount },
      ts,
    );
    return c.json(
      { provider: providerKeyResultJson(result) },
      200,
      { "x-request-id": c.get("requestId"), "Cache-Control": "no-store" },
    );
  });

  app.delete("/admin/workspaces/:id/providers/:provider", async (c) => {
    const id = c.req.param("id");
    const provider = assertProvider(c.req.param("provider"));
    await requireWorkspace(deps, id);
    const result = unwrapRpc(await deps.vault.removeProviderKey(id, provider));
    const ts = now();
    await audit(deps, "provider.remove", `${id}:${provider}`, { provider, removed: result.removed }, ts);
    return c.json(
      { provider, removed: result.removed },
      200,
      { "x-request-id": c.get("requestId") },
    );
  });

  // ----- Workspace settings -----

  app.post("/admin/workspaces/:id/mode", async (c) => {
    const id = c.req.param("id");
    await requireWorkspace(deps, id);
    const body = await readJsonObject(c.req.raw);
    const mode = body.mode;
    if (typeof mode !== "string" || !MODES.includes(mode as GatewayMode)) {
      throw new CiError(
        "invalid_request",
        'mode must be "auto", "native1api_only", or "cometapi_only".',
        { param: "mode" },
      );
    }
    const ts = now();
    const settings = unwrapRpc(
      await deps.workspace(id).setSettings({ now: ts, mode: mode as GatewayMode }),
    );
    await audit(deps, "workspace.mode", id, { mode }, ts);
    return c.json(
      { settings: settingsJson(settings) },
      200,
      { "x-request-id": c.get("requestId") },
    );
  });

  app.post("/admin/workspaces/:id/budgets", async (c) => {
    const id = c.req.param("id");
    await requireWorkspace(deps, id);
    const body = await readJsonObject(c.req.raw);
    const ts = now();
    const patch: SettingsPatchView = { now: ts };
    const keys = [
      "dailyCapUsd",
      "monthlyCapUsd",
      "rpmLimit",
      "monthlyRequestLimit",
      "cacheEnabled",
      "semanticCacheEnabled",
    ] as const;
    let provided = 0;
    for (const key of keys) {
      if (key in body) {
        (patch as unknown as Record<string, unknown>)[key] = body[key];
        provided += 1;
      }
    }
    if (provided === 0) {
      throw new CiError("invalid_request", "No budget or cache settings were provided.");
    }
    const settings = unwrapRpc(await deps.workspace(id).setSettings(patch));
    const detail: Record<string, unknown> = { ...patch };
    delete detail.now;
    await audit(deps, "workspace.budgets", id, detail, ts);
    return c.json(
      { settings: settingsJson(settings) },
      200,
      { "x-request-id": c.get("requestId") },
    );
  });

  app.post("/admin/workspaces/:id/cache/purge", async (c) => {
    const id = c.req.param("id");
    await requireWorkspace(deps, id);
    const prefix = `c1:${id}:`;
    let cursor: string | undefined;
    let deleted = 0;
    for (;;) {
      const page = await deps.cacheKv.list({ prefix, cursor, limit: 1000 });
      for (const key of page.keys) {
        await deps.cacheKv.delete(key.name);
        deleted += 1;
      }
      if (page.list_complete) break;
      cursor = page.cursor;
    }
    const ts = now();
    await audit(deps, "cache.purge", id, { deleted }, ts);
    return c.json({ deleted }, 200, { "x-request-id": c.get("requestId") });
  });

  app.post("/admin/workspaces/:id/public-stats", async (c) => {
    const id = c.req.param("id");
    await requireWorkspace(deps, id);
    const body = await readJsonObject(c.req.raw);
    if (typeof body.enabled !== "boolean") {
      throw new CiError("invalid_request", '"enabled" is required and must be true or false.', {
        param: "enabled",
      });
    }
    const enabled = body.enabled;
    const ts = now();
    await deps.db
      .prepare("UPDATE workspaces SET public_stats_enabled = ? WHERE id = ?")
      .bind(enabled ? 1 : 0, id)
      .run();
    await audit(deps, "workspace.public_stats", id, { enabled }, ts);
    return c.json(
      { workspace: { id, public_stats_enabled: enabled } },
      200,
      { "x-request-id": c.get("requestId") },
    );
  });

  // ----- Switches, health, usage -----

  app.get("/admin/control", async (c) => {
    const control = unwrapRpc(await deps.control.getControl());
    return c.json(
      { control: controlJson(control) },
      200,
      { "x-request-id": c.get("requestId"), "Cache-Control": "no-store" },
    );
  });

  app.post("/admin/control/launch", async (c) => {
    const body = await readJsonObject(c.req.raw);
    const rawState = body.state ?? body.launchState;
    if (typeof rawState !== "string" || !LAUNCH_STATES.includes(rawState as LaunchState)) {
      throw new CiError(
        "invalid_request",
        'state must be "standby", "live", or "maintenance".',
        { param: "state" },
      );
    }
    let message: string | null = null;
    if (body.message !== undefined && body.message !== null) {
      if (typeof body.message !== "string") {
        throw new CiError("invalid_request", '"message" must be a string.', { param: "message" });
      }
      message = body.message;
    }
    const next = unwrapRpc(
      await deps.control.setLaunchState({
        launchState: rawState as LaunchState,
        actor: ADMIN_ACTOR,
        message,
      }),
    );
    return c.json(
      { control: controlJson(next) },
      200,
      { "x-request-id": c.get("requestId") },
    );
  });

  app.post("/admin/control/master-mode", async (c) => {
    const body = await readJsonObject(c.req.raw);
    const rawMode = body.masterMode ?? body.master_mode;
    if (typeof rawMode !== "string" || !MASTER_MODES.includes(rawMode as MasterMode)) {
      throw new CiError(
        "invalid_request",
        'master_mode must be "normal", "force_native1api_only", or "force_cometapi_only".',
        { param: "master_mode" },
      );
    }
    const next = unwrapRpc(
      await deps.control.setMasterMode({
        masterMode: rawMode as MasterMode,
        actor: ADMIN_ACTOR,
      }),
    );
    return c.json(
      { control: controlJson(next) },
      200,
      { "x-request-id": c.get("requestId") },
    );
  });

  app.get("/admin/health", async (c) => {
    const ts = now();
    let d1: "ok" | "error" = "ok";
    try {
      await deps.db.prepare("SELECT 1 AS ok").first();
    } catch {
      d1 = "error";
    }
    let kv: "ok" | "error" = "ok";
    try {
      await deps.configKv.get("control");
    } catch {
      kv = "error";
    }
    let control: "ok" | "error" = "ok";
    let launchState: LaunchState | null = null;
    try {
      launchState = unwrapRpc(await deps.control.getControl()).launchState;
    } catch {
      control = "error";
    }
    const [native, comet] = await Promise.all([
      readCatalog("native1api", deps.configKv, deps.db),
      readCatalog("cometapi", deps.configKv, deps.db),
    ]);
    let router: "ok" | "error" | "unknown" = "unknown";
    if (deps.routerHealth) {
      try {
        router = (await deps.routerHealth()) ? "ok" : "error";
      } catch {
        router = "error";
      }
    }
    const ok = d1 === "ok" && kv === "ok" && control === "ok" && router !== "error";
    const catalogJson = (catalog: typeof native) => ({
      loaded: catalog.models.length > 0,
      models: catalog.models.length,
      fetched_at: catalog.fetchedAt > 0 ? catalog.fetchedAt : null,
    });
    return c.json(
      {
        ok,
        checked_at: ts,
        launch_state: launchState,
        d1,
        kv,
        control,
        router,
        catalogs: {
          native1api: catalogJson(native),
          cometapi: catalogJson(comet),
        },
        tail_token_set: deps.tailIngestToken.length > 0,
        admin_token_set: deps.adminToken.length > 0,
      },
      200,
      { "x-request-id": c.get("requestId"), "Cache-Control": "no-store" },
    );
  });

  app.get("/admin/workspaces/:id/usage", async (c) => {
    const id = c.req.param("id");
    await requireWorkspace(deps, id);
    const ts = now();
    const summary = unwrapRpc(await deps.workspace(id).getSummary({ now: ts }));
    const rows = await deps.db
      .prepare(
        `SELECT request_id, ts, requested_model, tier, final_model, final_provider, lane,
                outcome, status_code, prompt_tokens, completion_tokens, reasoning_tokens,
                cost_usd, baseline_usd, saved_usd, latency_ms, failover, failover_reason,
                cache_tier, cache_hit
           FROM request_events
          WHERE workspace_id = ?
          ORDER BY ts DESC, rowid DESC
          LIMIT 20`,
      )
      .bind(id)
      .all<RecentEventRow>();
    const recent = rows.results.map((row) =>
      redactValue({
        request_id: row.request_id,
        ts: row.ts,
        requested_model: row.requested_model,
        tier: row.tier,
        final_model: row.final_model,
        final_provider: row.final_provider,
        lane: row.lane,
        outcome: row.outcome,
        status_code: row.status_code,
        prompt_tokens: row.prompt_tokens,
        completion_tokens: row.completion_tokens,
        reasoning_tokens: row.reasoning_tokens,
        cost_usd: roundUsd(row.cost_usd),
        baseline_usd: roundUsd(row.baseline_usd),
        saved_usd: roundUsd(row.saved_usd),
        latency_ms: row.latency_ms,
        failover: row.failover === 1,
        failover_reason: row.failover_reason,
        cache_tier: row.cache_hit === 1 ? row.cache_tier : 0,
        cache_hit: row.cache_hit === 1,
      }),
    );
    return c.json(
      {
        workspace_id: id,
        counters: countersJson(summary.counters),
        cooldowns: cooldownsJson(summary.cooldowns),
        recent_events: recent,
      },
      200,
      { "x-request-id": c.get("requestId"), "Cache-Control": "no-store" },
    );
  });

}
