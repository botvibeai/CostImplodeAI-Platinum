import type { Hono } from "hono";
import { unwrapRpc } from "@ci/cf";
import { roundUsd, utcDay, type LaunchState } from "@ci/core";
import { readCatalog } from "./catalogs";
import type { GatewayDeps } from "./types";

type PublicApp = Hono<{ Variables: { requestId: string } }>;

const DAY_MS = 86_400_000;
const PUBLIC_STATS_CACHE = "public, max-age=15, s-maxage=15";
const PUBLIC_FEED_CACHE = "public, max-age=10, s-maxage=10";
const PUBLIC_HEALTH_CACHE = "public, max-age=10, s-maxage=10";

interface DailyTotalsRow {
  requests: number | null;
  ok: number | null;
  failed: number | null;
  failovers: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  reasoning_tokens: number | null;
  cost_usd: number | null;
  baseline_usd: number | null;
  saved_usd: number | null;
  cache_hits_l1: number | null;
  cache_hits_l2: number | null;
  cache_hits_l3: number | null;
}

interface PublicStatsRow {
  best_saved_usd: number | null;
  best_saved_pct: number | null;
  worst_saved_usd: number | null;
  worst_saved_pct: number | null;
  updated_at: number | null;
}

interface FeedRow {
  ts: number;
  tier: string | null;
  final_model: string;
  lane: string | null;
  outcome: string;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  cost_usd: number;
  baseline_usd: number;
  saved_usd: number;
  latency_ms: number;
  cache_tier: number;
  cache_hit: number;
  failover: number;
}

const WINDOW_SQL = `SELECT
  COALESCE(SUM(requests), 0) AS requests,
  COALESCE(SUM(ok), 0) AS ok,
  COALESCE(SUM(failed), 0) AS failed,
  COALESCE(SUM(failovers), 0) AS failovers,
  COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
  COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
  COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
  COALESCE(SUM(cost_usd), 0) AS cost_usd,
  COALESCE(SUM(baseline_usd), 0) AS baseline_usd,
  COALESCE(SUM(saved_usd), 0) AS saved_usd,
  COALESCE(SUM(cache_hits_l1), 0) AS cache_hits_l1,
  COALESCE(SUM(cache_hits_l2), 0) AS cache_hits_l2,
  COALESCE(SUM(cache_hits_l3), 0) AS cache_hits_l3
FROM rollups_daily
WHERE scope = 'global' AND workspace_id = ''`;

function num(value: number | null): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function pctOf(savedUsd: number, baselineUsd: number): number {
  if (baselineUsd <= 0) return 0;
  return Math.round((savedUsd / baselineUsd) * 10_000) / 100;
}

async function readLaunchState(deps: GatewayDeps): Promise<LaunchState | "unknown"> {
  try {
    return unwrapRpc(await deps.control.getControl()).launchState;
  } catch {
    // Fall back to the KV display copy (never used for enforcement).
  }
  try {
    const display = await deps.configKv.get<{ launch_state?: string }>("control", "json");
    const state = display?.launch_state;
    if (state === "standby" || state === "live" || state === "maintenance") return state;
  } catch {
    // Ignore.
  }
  return "unknown";
}

async function windowStats(
  deps: GatewayDeps,
  fromDay: string | null,
  toDay: string | null,
): Promise<Record<string, unknown>> {
  let row: DailyTotalsRow | null;
  if (fromDay !== null && toDay !== null) {
    row = await deps.db
      .prepare(`${WINDOW_SQL} AND day >= ? AND day <= ?`)
      .bind(fromDay, toDay)
      .first<DailyTotalsRow>();
  } else if (fromDay !== null) {
    row = await deps.db.prepare(`${WINDOW_SQL} AND day >= ?`).bind(fromDay).first<DailyTotalsRow>();
  } else {
    row = await deps.db.prepare(WINDOW_SQL).first<DailyTotalsRow>();
  }
  const prompt = num(row?.prompt_tokens ?? null);
  const completion = num(row?.completion_tokens ?? null);
  const reasoning = num(row?.reasoning_tokens ?? null);
  const cost = roundUsd(num(row?.cost_usd ?? null));
  const baseline = roundUsd(num(row?.baseline_usd ?? null));
  const saved = roundUsd(num(row?.saved_usd ?? null));
  return {
    requests: num(row?.requests ?? null),
    ok: num(row?.ok ?? null),
    failed: num(row?.failed ?? null),
    failovers: num(row?.failovers ?? null),
    tokens: {
      prompt,
      completion,
      reasoning,
      total: prompt + completion + reasoning,
    },
    cost_usd: cost,
    baseline_usd: baseline,
    saved_usd: saved,
    avg_saved_pct: pctOf(saved, baseline),
    cache_hits: {
      l1: num(row?.cache_hits_l1 ?? null),
      l2: num(row?.cache_hits_l2 ?? null),
      l3: num(row?.cache_hits_l3 ?? null),
    },
  };
}

/** Public read routes: no auth, no workspace data, edge-cacheable. */
export function registerPublicRoutes(app: PublicApp, deps: GatewayDeps): void {
  app.get("/v1/public/stats", async (c) => {
    const now = (deps.now ?? Date.now)();
    const today = utcDay(now);
    const start7 = utcDay(now - 6 * DAY_MS);
    const start30 = utcDay(now - 29 * DAY_MS);
    const [launchState, todayStats, weekStats, monthStats, allTimeStats, pub] = await Promise.all([
      readLaunchState(deps),
      windowStats(deps, today, today),
      windowStats(deps, start7, today),
      windowStats(deps, start30, today),
      windowStats(deps, null, null),
      deps.db
        .prepare(
          `SELECT best_saved_usd, best_saved_pct, worst_saved_usd, worst_saved_pct, updated_at
             FROM public_stats WHERE id = 1`,
        )
        .first<PublicStatsRow>(),
    ]);

    return c.json(
      {
        launch_state: launchState,
        generated_at: now,
        windows: {
          today: todayStats,
          "7d": weekStats,
          "30d": monthStats,
          all_time: allTimeStats,
        },
        best:
          pub && pub.best_saved_usd !== null
            ? {
                saved_usd: roundUsd(pub.best_saved_usd),
                saved_pct: pub.best_saved_pct ?? 0,
              }
            : null,
        worst:
          pub && pub.worst_saved_usd !== null
            ? {
                saved_usd: roundUsd(pub.worst_saved_usd),
                saved_pct: pub.worst_saved_pct ?? 0,
              }
            : null,
        updated_at: pub?.updated_at ?? null,
      },
      200,
      {
        "Cache-Control": PUBLIC_STATS_CACHE,
        "x-request-id": c.get("requestId"),
      },
    );
  });

  app.get("/v1/public/feed", async (c) => {
    const now = (deps.now ?? Date.now)();
    const rows = await deps.db
      .prepare(
        `SELECT ts, tier, final_model, lane, outcome, prompt_tokens, completion_tokens,
                reasoning_tokens, cost_usd, baseline_usd, saved_usd, latency_ms,
                cache_tier, cache_hit, failover
           FROM request_events
          WHERE is_public = 1 AND outcome = 'ok'
            AND final_model IS NOT NULL AND final_provider IS NOT NULL
          ORDER BY ts DESC, rowid DESC
          LIMIT 25`,
      )
      .all<FeedRow>();

    const items = rows.results.map((row) => {
      const prompt = num(row.prompt_tokens);
      const completion = num(row.completion_tokens);
      const reasoning = num(row.reasoning_tokens);
      const baseline = roundUsd(num(row.baseline_usd));
      const saved = roundUsd(num(row.saved_usd));
      return {
        ts: row.ts,
        tier: row.tier,
        model: row.final_model,
        lane: row.lane,
        outcome: row.outcome,
        tokens: { prompt, completion, reasoning, total: prompt + completion + reasoning },
        cost_usd: roundUsd(num(row.cost_usd)),
        baseline_usd: baseline,
        saved_usd: saved,
        saved_pct: pctOf(saved, baseline),
        latency_ms: num(row.latency_ms),
        cache_tier: row.cache_hit === 1 ? num(row.cache_tier) : 0,
        cache_hit: row.cache_hit === 1,
        failover: row.failover === 1,
      };
    });

    return c.json(
      { generated_at: now, items },
      200,
      { "Cache-Control": PUBLIC_FEED_CACHE, "x-request-id": c.get("requestId") },
    );
  });

  app.get("/v1/public/health", async (c) => {
    const now = (deps.now ?? Date.now)();
    const [launchState, native, comet] = await Promise.all([
      readLaunchState(deps),
      readCatalog("native1api", deps.configKv, deps.db),
      readCatalog("cometapi", deps.configKv, deps.db),
    ]);
    const lane = (catalog: typeof native) => ({
      available: catalog.models.length > 0,
      models: catalog.models.length,
      catalog_updated_at: catalog.fetchedAt > 0 ? catalog.fetchedAt : null,
    });
    return c.json(
      {
        launch_state: launchState,
        generated_at: now,
        lanes: {
          native1api: lane(native),
          cometapi: lane(comet),
        },
      },
      200,
      { "Cache-Control": PUBLIC_HEALTH_CACHE, "x-request-id": c.get("requestId") },
    );
  });
}
