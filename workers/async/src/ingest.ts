import type { D1Database, D1PreparedStatement } from "@ci/cf";
import {
  roundUsd,
  utcDay,
  utcHourStartSeconds,
  type RequestEventV1,
  type RequestOutcome,
} from "@ci/core";

const OUTCOMES: readonly RequestOutcome[] = [
  "ok",
  "failed",
  "stream_interrupted",
  "client_cancelled",
];

export interface HandleResult {
  inserted: boolean;
  reason?: "invalid" | "duplicate";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Validate an untrusted queue message. Returns null when the shape is wrong. */
export function parseRequestEvent(value: unknown): RequestEventV1 | null {
  if (!isRecord(value)) return null;
  if (value.v !== 1) return null;
  if (!isNonEmptyString(value.id) || !isNonEmptyString(value.requestId)) return null;
  if (!isNonEmptyString(value.workspaceId) || !isNonEmptyString(value.requestedModel)) return null;
  if (!isFiniteNumber(value.ts)) return null;
  if (typeof value.outcome !== "string" || !OUTCOMES.includes(value.outcome as RequestOutcome)) return null;
  if (!isRecord(value.usage)) return null;
  if (
    !isFiniteNumber(value.usage.promptTokens) ||
    !isFiniteNumber(value.usage.completionTokens) ||
    !isFiniteNumber(value.usage.reasoningTokens)
  ) {
    return null;
  }
  if (!isFiniteNumber(value.costUsd) || !isFiniteNumber(value.baselineUsd) || !isFiniteNumber(value.savedUsd)) {
    return null;
  }
  if (!isFiniteNumber(value.latencyMs)) return null;
  if (!Array.isArray(value.attempts)) return null;
  if (typeof value.failover !== "boolean" || typeof value.cacheHit !== "boolean") return null;
  if (![0, 1, 2, 3].includes(value.cacheTier as number)) return null;
  if (!isFiniteNumber(value.tokensSaved)) return null;
  if (typeof value.isPublic !== "boolean") return null;
  return value as unknown as RequestEventV1;
}

interface RollupCounters {
  requests: number;
  ok: number;
  failed: number;
  failovers: number;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  cost_usd: number;
  baseline_usd: number;
  saved_usd: number;
  cache_hits_l1: number;
  cache_hits_l2: number;
  cache_hits_l3: number;
}

function countersFor(event: RequestEventV1): RollupCounters {
  const ok = event.outcome === "ok";
  const cacheTier = event.cacheHit ? event.cacheTier : 0;
  return {
    requests: 1,
    ok: ok ? 1 : 0,
    failed: ok ? 0 : 1,
    failovers: event.failover ? 1 : 0,
    prompt_tokens: Math.max(Math.round(event.usage.promptTokens), 0),
    completion_tokens: Math.max(Math.round(event.usage.completionTokens), 0),
    reasoning_tokens: Math.max(Math.round(event.usage.reasoningTokens), 0),
    cost_usd: Math.max(roundUsd(event.costUsd), 0),
    baseline_usd: roundUsd(event.baselineUsd),
    saved_usd: roundUsd(event.savedUsd),
    cache_hits_l1: cacheTier === 1 ? 1 : 0,
    cache_hits_l2: cacheTier === 2 ? 1 : 0,
    cache_hits_l3: cacheTier === 3 ? 1 : 0,
  };
}

const COUNTER_COLUMNS = [
  "requests",
  "ok",
  "failed",
  "failovers",
  "prompt_tokens",
  "completion_tokens",
  "reasoning_tokens",
  "cost_usd",
  "baseline_usd",
  "saved_usd",
  "cache_hits_l1",
  "cache_hits_l2",
  "cache_hits_l3",
] as const;

function counterValues(counters: RollupCounters): number[] {
  return COUNTER_COLUMNS.map((column) => counters[column]);
}

const MONEY_COLUMNS = new Set(["cost_usd", "baseline_usd", "saved_usd"]);

function upsertSql(table: "rollups_hourly" | "rollups_daily", keyColumn: "hour_ts" | "day"): string {
  const columns = COUNTER_COLUMNS.join(", ");
  const placeholders = ["?", "?", "?", ...COUNTER_COLUMNS.map(() => "?")].join(", ");
  const updates = COUNTER_COLUMNS.map((column) =>
    MONEY_COLUMNS.has(column)
      ? `${column} = ROUND(${column} + excluded.${column}, 6)`
      : `${column} = ${column} + excluded.${column}`,
  ).join(", ");
  return `INSERT INTO ${table} (${keyColumn}, scope, workspace_id, ${columns})
          VALUES (${placeholders})
          ON CONFLICT(${keyColumn}, scope, workspace_id) DO UPDATE SET ${updates}`;
}

const UPSERT_HOURLY = upsertSql("rollups_hourly", "hour_ts");
const UPSERT_DAILY = upsertSql("rollups_daily", "day");

function rollupStatements(
  db: D1Database,
  event: RequestEventV1,
  counters: RollupCounters,
): D1PreparedStatement[] {
  const hourTs = utcHourStartSeconds(event.ts);
  const day = utcDay(event.ts);
  const values = counterValues(counters);
  const scopes: Array<{ scope: "workspace" | "global"; workspaceId: string }> = [
    { scope: "workspace", workspaceId: event.workspaceId },
  ];
  if (event.isPublic) scopes.push({ scope: "global", workspaceId: "" });

  const statements: D1PreparedStatement[] = [];
  for (const { scope, workspaceId } of scopes) {
    statements.push(
      db.prepare(UPSERT_HOURLY).bind(hourTs, scope, workspaceId, ...values),
    );
    statements.push(db.prepare(UPSERT_DAILY).bind(day, scope, workspaceId, ...values));
  }
  return statements;
}

function savedPct(savedUsd: number, baselineUsd: number): number {
  if (baselineUsd <= 0) return 0;
  return Math.round((savedUsd / baselineUsd) * 10_000) / 100;
}

function publicStatements(
  db: D1Database,
  event: RequestEventV1,
  counters: RollupCounters,
): D1PreparedStatement[] {
  const saved = roundUsd(event.savedUsd);
  const baseline = roundUsd(event.baselineUsd);
  const values = counterValues(counters);
  const updates = COUNTER_COLUMNS.map((column) =>
    MONEY_COLUMNS.has(column)
      ? `${column} = ROUND(${column} + ?, 6)`
      : `${column} = ${column} + ?`,
  ).join(", ");
  const eligible = event.outcome === "ok" && baseline > 0 ? 1 : 0;
  const pct = savedPct(saved, baseline);

  return [
    db.prepare("INSERT OR IGNORE INTO public_stats (id, updated_at) VALUES (1, ?)").bind(event.ts),
    db
      .prepare(`UPDATE public_stats SET ${updates}, updated_at = ? WHERE id = 1`)
      .bind(...values, event.ts),
    db
      .prepare(
        `UPDATE public_stats
            SET best_saved_usd = ?, best_saved_pct = ?, best_request_id = ?
          WHERE id = 1 AND ? = 1 AND (best_saved_usd IS NULL OR ? > best_saved_usd)`,
      )
      .bind(saved, pct, event.requestId, eligible, saved),
    db
      .prepare(
        `UPDATE public_stats
            SET worst_saved_usd = ?, worst_saved_pct = ?, worst_request_id = ?
          WHERE id = 1 AND ? = 1 AND (worst_saved_usd IS NULL OR ? < worst_saved_usd)`,
      )
      .bind(saved, pct, event.requestId, eligible, saved),
  ];
}

const INSERT_EVENT_SQL = `INSERT INTO request_events
  (id, request_id, workspace_id, ts, requested_model, tier, baseline_model,
   final_provider, final_model, lane, outcome, status_code,
   prompt_tokens, completion_tokens, reasoning_tokens,
   cost_usd, baseline_usd, saved_usd, latency_ms, attempts,
   failover, failover_reason, cache_tier, cache_hit, tokens_saved,
   is_public, meta, colo)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function insertEventStatement(db: D1Database, event: RequestEventV1): D1PreparedStatement {
  return db
    .prepare(INSERT_EVENT_SQL)
    .bind(
      event.id,
      event.requestId,
      event.workspaceId,
      Math.round(event.ts),
      event.requestedModel,
      event.tier ?? null,
      event.baselineModel ?? null,
      event.finalProvider ?? null,
      event.finalModel ?? null,
      event.lane ?? null,
      event.outcome,
      event.statusCode ?? null,
      Math.max(Math.round(event.usage.promptTokens), 0),
      Math.max(Math.round(event.usage.completionTokens), 0),
      Math.max(Math.round(event.usage.reasoningTokens), 0),
      roundUsd(event.costUsd),
      roundUsd(event.baselineUsd),
      roundUsd(event.savedUsd),
      Math.max(Math.round(event.latencyMs), 0),
      JSON.stringify(event.attempts),
      event.failover ? 1 : 0,
      event.failoverReason ?? null,
      event.cacheHit ? event.cacheTier : 0,
      event.cacheHit ? 1 : 0,
      Math.max(Math.round(event.tokensSaved), 0),
      event.isPublic ? 1 : 0,
      event.meta ? JSON.stringify(event.meta) : null,
      event.colo ?? null,
    );
}

function isUniqueViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /UNIQUE constraint failed/i.test(message);
}

/**
 * Process one `request_event` message.
 * Idempotent: the event row and all rollup + public stats updates commit in
 * one D1 batch. A duplicate id is skipped without touching any counter.
 */
export async function handleRequestEvent(
  db: D1Database,
  raw: unknown,
): Promise<HandleResult> {
  const event = parseRequestEvent(raw);
  if (!event) return { inserted: false, reason: "invalid" };

  const existing = await db
    .prepare("SELECT id FROM request_events WHERE id = ?")
    .bind(event.id)
    .first<string>("id");
  if (existing !== null) return { inserted: false, reason: "duplicate" };

  const counters = countersFor(event);
  const statements: D1PreparedStatement[] = [
    insertEventStatement(db, event),
    ...rollupStatements(db, event, counters),
  ];
  if (event.isPublic) statements.push(...publicStatements(db, event, counters));

  try {
    await db.batch(statements);
  } catch (error) {
    if (isUniqueViolation(error)) return { inserted: false, reason: "duplicate" };
    throw error;
  }
  return { inserted: true };
}
