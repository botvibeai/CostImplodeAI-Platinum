import { describe, expect, it } from "vitest";
import { createFakeR2, createTestDb } from "@ci/testing";
import { utcDay, utcHourStartSeconds, type RequestEventV1, type TailBatchV1 } from "@ci/core";
import { handleRequestEvent, parseRequestEvent } from "../src/ingest";
import { handleTailBatch, logObjectKey } from "../src/logs";
import worker, { type AsyncEnv } from "../src/index";

const T0 = Date.parse("2026-12-22T12:34:56Z");

function event(overrides: Partial<RequestEventV1> = {}): RequestEventV1 {
  return {
    id: "evt_1",
    v: 1,
    requestId: "req_1",
    workspaceId: "ws_1",
    ts: T0,
    requestedModel: "aetherius/auto",
    tier: "economy",
    baselineModel: "top-b",
    finalProvider: "native1api",
    finalModel: "econ-a",
    lane: "primary",
    outcome: "ok",
    statusCode: 200,
    usage: { promptTokens: 100, completionTokens: 50, reasoningTokens: 0 },
    costUsd: 0.001,
    baselineUsd: 0.01,
    savedUsd: 0.009,
    latencyMs: 250,
    attempts: [
      { provider: "native1api", model: "econ-a", outcome: "ok", status: 200, latencyMs: 250 },
    ],
    failover: false,
    failoverReason: null,
    cacheTier: 0,
    cacheHit: false,
    tokensSaved: 0,
    isPublic: true,
    colo: "DFW",
    meta: null,
    ...overrides,
  };
}

async function publicStats(db: ReturnType<typeof createTestDb>) {
  return db
    .prepare("SELECT * FROM public_stats WHERE id = 1")
    .bind()
    .first<Record<string, number | string | null>>();
}

async function rollupRows(
  db: ReturnType<typeof createTestDb>,
  table: "rollups_hourly" | "rollups_daily",
) {
  return db
    .prepare(`SELECT * FROM ${table} ORDER BY scope ASC`)
    .bind()
    .all<Record<string, number | string>>();
}

describe("parseRequestEvent", () => {
  it("accepts a valid v1 event and rejects malformed messages", () => {
    expect(parseRequestEvent(event())?.id).toBe("evt_1");
    expect(parseRequestEvent(null)).toBeNull();
    expect(parseRequestEvent({ ...event(), v: 2 })).toBeNull();
    expect(parseRequestEvent({ ...event(), id: "" })).toBeNull();
    expect(parseRequestEvent({ ...event(), outcome: "weird" })).toBeNull();
    expect(parseRequestEvent({ ...event(), usage: { promptTokens: 1 } })).toBeNull();
    expect(parseRequestEvent({ ...event(), costUsd: Number.NaN })).toBeNull();
    expect(parseRequestEvent({ ...event(), cacheTier: 5 })).toBeNull();
    expect(parseRequestEvent({ ...event(), attempts: "none" })).toBeNull();
  });
});

describe("handleRequestEvent", () => {
  it("inserts a public ok event and updates hourly, daily, and public stats", async () => {
    const db = createTestDb();
    expect(await handleRequestEvent(db, event())).toEqual({ inserted: true });

    const row = await db
      .prepare("SELECT * FROM request_events WHERE id = 'evt_1'")
      .bind()
      .first<Record<string, unknown>>();
    expect(row).toMatchObject({
      request_id: "req_1",
      workspace_id: "ws_1",
      requested_model: "aetherius/auto",
      tier: "economy",
      baseline_model: "top-b",
      final_provider: "native1api",
      final_model: "econ-a",
      lane: "primary",
      outcome: "ok",
      status_code: 200,
      prompt_tokens: 100,
      completion_tokens: 50,
      cost_usd: 0.001,
      baseline_usd: 0.01,
      saved_usd: 0.009,
      failover: 0,
      cache_tier: 0,
      cache_hit: 0,
      is_public: 1,
    });
    expect(JSON.parse(row!.attempts as string)).toHaveLength(1);

    const hourly = await rollupRows(db, "rollups_hourly");
    expect(hourly.results).toHaveLength(2);
    expect(hourly.results[0]).toMatchObject({
      hour_ts: utcHourStartSeconds(T0),
      scope: "global",
      workspace_id: "",
      requests: 1,
      ok: 1,
      failed: 0,
      prompt_tokens: 100,
      completion_tokens: 50,
      cost_usd: 0.001,
      baseline_usd: 0.01,
      saved_usd: 0.009,
    });
    expect(hourly.results[1]).toMatchObject({ scope: "workspace", workspace_id: "ws_1", requests: 1 });

    const daily = await rollupRows(db, "rollups_daily");
    expect(daily.results).toHaveLength(2);
    expect(daily.results[0]).toMatchObject({ day: utcDay(T0), scope: "global", requests: 1 });
    expect(daily.results[1]).toMatchObject({ day: utcDay(T0), scope: "workspace", workspace_id: "ws_1" });

    expect(await publicStats(db)).toMatchObject({
      requests: 1,
      ok: 1,
      failed: 0,
      failovers: 0,
      prompt_tokens: 100,
      completion_tokens: 50,
      cost_usd: 0.001,
      baseline_usd: 0.01,
      saved_usd: 0.009,
      best_saved_usd: 0.009,
      best_saved_pct: 90,
      best_request_id: "req_1",
      worst_saved_usd: 0.009,
      worst_saved_pct: 90,
      worst_request_id: "req_1",
      updated_at: T0,
    });
  });

  it("is idempotent: a duplicate id changes no counters", async () => {
    const db = createTestDb();
    await handleRequestEvent(db, event());
    expect(await handleRequestEvent(db, event())).toEqual({ inserted: false, reason: "duplicate" });

    expect(await db.prepare("SELECT COUNT(*) AS n FROM request_events").bind().first<number>("n")).toBe(1);
    expect((await publicStats(db))?.requests).toBe(1);
    const hourly = await rollupRows(db, "rollups_hourly");
    expect(hourly.results.every((row) => row.requests === 1)).toBe(true);
  });

  it("keeps private workspaces out of global rollups and public stats", async () => {
    const db = createTestDb();
    await handleRequestEvent(db, event({ isPublic: false }));
    const hourly = await rollupRows(db, "rollups_hourly");
    expect(hourly.results).toHaveLength(1);
    expect(hourly.results[0]).toMatchObject({ scope: "workspace", workspace_id: "ws_1", requests: 1 });
    const daily = await rollupRows(db, "rollups_daily");
    expect(daily.results).toHaveLength(1);
    expect(await publicStats(db)).toBeNull();
    const row = await db
      .prepare("SELECT is_public FROM request_events WHERE id = 'evt_1'")
      .bind()
      .first<number>("is_public");
    expect(row).toBe(0);
  });

  it("counts failures, failovers, and cache hits by level", async () => {
    const db = createTestDb();
    await handleRequestEvent(
      db,
      event({
        id: "evt_fail",
        requestId: "req_fail",
        outcome: "failed",
        statusCode: 503,
        usage: { promptTokens: 0, completionTokens: 0, reasoningTokens: 0 },
        costUsd: 0,
        baselineUsd: 0,
        savedUsd: 0,
        failover: true,
        failoverReason: "http_503",
        finalProvider: "cometapi",
        finalModel: "bk-econ",
        lane: "backup",
      }),
    );
    let stats = await publicStats(db);
    expect(stats).toMatchObject({
      requests: 1,
      ok: 0,
      failed: 1,
      failovers: 1,
      best_saved_usd: null,
      worst_saved_usd: null,
    });

    await handleRequestEvent(
      db,
      event({
        id: "evt_l1",
        requestId: "req_l1",
        cacheHit: true,
        cacheTier: 1,
        costUsd: 0,
        baselineUsd: 0.02,
        savedUsd: 0.02,
        tokensSaved: 150,
      }),
    );
    await handleRequestEvent(
      db,
      event({ id: "evt_l2", requestId: "req_l2", cacheHit: true, cacheTier: 2, costUsd: 0, baselineUsd: 0.01, savedUsd: 0.01 }),
    );
    await handleRequestEvent(
      db,
      event({ id: "evt_l3", requestId: "req_l3", cacheHit: true, cacheTier: 3, costUsd: 0, baselineUsd: 0.01, savedUsd: 0.01, tokensSaved: 42 }),
    );

    stats = await publicStats(db);
    expect(stats).toMatchObject({
      requests: 4,
      ok: 3,
      failed: 1,
      failovers: 1,
      cache_hits_l1: 1,
      cache_hits_l2: 1,
      cache_hits_l3: 1,
      saved_usd: 0.04,
      best_saved_usd: 0.02,
      worst_saved_usd: 0.01,
    });

    const hourly = await rollupRows(db, "rollups_hourly");
    const global = hourly.results.find((row) => row.scope === "global")!;
    const workspace = hourly.results.find((row) => row.scope === "workspace")!;
    expect(global).toMatchObject({ requests: 4, ok: 3, failed: 1, failovers: 1, cache_hits_l1: 1, cache_hits_l2: 1, cache_hits_l3: 1 });
    expect(workspace).toMatchObject({ requests: 4, cache_hits_l1: 1 });
  });

  it("tracks best and worst single-request savings, including negative savings", async () => {
    const db = createTestDb();
    await handleRequestEvent(db, event({ id: "e1", requestId: "r1", baselineUsd: 1, savedUsd: 0.5, costUsd: 0.5 }));
    await handleRequestEvent(db, event({ id: "e2", requestId: "r2", baselineUsd: 1, savedUsd: 0.2, costUsd: 0.8 }));
    await handleRequestEvent(db, event({ id: "e3", requestId: "r3", baselineUsd: 0.05, savedUsd: -0.1, costUsd: 0.15 }));
    // Failed and zero-baseline events do not set best or worst.
    await handleRequestEvent(db, event({ id: "e4", requestId: "r4", outcome: "failed", baselineUsd: 0, savedUsd: 0, costUsd: 0 }));
    await handleRequestEvent(db, event({ id: "e5", requestId: "r5", baselineUsd: 0, savedUsd: 0, costUsd: 0.01 }));

    expect(await publicStats(db)).toMatchObject({
      requests: 5,
      ok: 4,
      failed: 1,
      best_saved_usd: 0.5,
      best_saved_pct: 50,
      best_request_id: "r1",
      worst_saved_usd: -0.1,
      worst_saved_pct: -200,
      worst_request_id: "r3",
      saved_usd: 0.6,
    });
  });

  it("buckets timestamps by UTC hour and day", async () => {
    const db = createTestDb();
    const ts = Date.parse("2026-12-23T00:30:00Z");
    await handleRequestEvent(db, event({ id: "e_midnight", ts }));
    const hourly = await rollupRows(db, "rollups_hourly");
    expect(hourly.results[0]!.hour_ts).toBe(utcHourStartSeconds(ts));
    const daily = await rollupRows(db, "rollups_daily");
    expect(daily.results[0]!.day).toBe("2026-12-23");
  });

  it("drops invalid messages without writing anything", async () => {
    const db = createTestDb();
    expect(await handleRequestEvent(db, null)).toEqual({ inserted: false, reason: "invalid" });
    expect(await handleRequestEvent(db, { ...event(), outcome: "bad" })).toEqual({ inserted: false, reason: "invalid" });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM request_events").bind().first<number>("n")).toBe(0);
    expect(await publicStats(db)).toBeNull();
  });
});

describe("queue consumer", () => {
  function makeBatch(bodies: unknown[]) {
    const acks: number[] = [];
    const retries: number[] = [];
    const batch = {
      queue: "ci-primary-events",
      messages: bodies.map((body, index) => ({
        id: `m${index}`,
        timestamp: new Date(T0),
        body,
        ack: () => acks.push(index),
        retry: () => retries.push(index),
      })),
    };
    return { batch, acks, retries };
  }

  it("acks valid and invalid messages", async () => {
    const db = createTestDb();
    const env: AsyncEnv = { DB: db, LOGS: createFakeR2() };
    const { batch, acks, retries } = makeBatch([event(), { bad: true }]);
    await worker.queue(batch, env);
    expect(acks).toEqual([0, 1]);
    expect(retries).toEqual([]);
    expect((await publicStats(db))?.requests).toBe(1);
  });

  it("retries messages when the database fails", async () => {
    const failingDb = {
      prepare() {
        throw new Error("D1 down");
      },
      batch: async () => [],
      exec: async () => ({ count: 0, duration: 0 }),
    };
    const env: AsyncEnv = { DB: failingDb, LOGS: createFakeR2() };
    const { batch, acks, retries } = makeBatch([event()]);
    await worker.queue(batch, env);
    expect(retries).toEqual([0]);
    expect(acks).toEqual([]);
  });
});

describe("tail batch ingest", () => {
  function tailBatch(overrides: Partial<TailBatchV1> = {}): TailBatchV1 {
    return {
      v: 1,
      batchId: "tb_abc123",
      sentAt: T0,
      records: [
        {
          v: 1,
          script: "ci-primary-gateway",
          outcome: "ok",
          ts: T0,
          method: "POST",
          path: "/v1/chat/completions",
          colo: "DFW",
          status: 200,
          logs: [{ ts: T0, level: "log", text: "request done key ci_live_ABCDEF123456" }],
          exceptions: [],
        },
      ],
      ...overrides,
    };
  }

  it("writes the batch as a JSONL object under logs/YYYY/MM/DD and redacts again", async () => {
    const r2 = createFakeR2();
    const result = await handleTailBatch(r2, tailBatch(), T0);
    const expectedKey = logObjectKey(T0, "tb_abc123");
    expect(expectedKey).toBe(`logs/2026/12/22/${T0}-tb_abc123.jsonl`);
    expect(result).toEqual({ stored: 1, key: expectedKey });

    const object = await r2.get(expectedKey);
    expect(object).not.toBeNull();
    const text = await object!.text();
    expect(text.endsWith("\n")).toBe(true);
    const lines = text.trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(text).not.toContain("ci_live_ABCDEF123456");
    expect(JSON.parse(lines[0]!)).toMatchObject({
      v: 1,
      script: "ci-primary-gateway",
      path: "/v1/chat/completions",
      logs: [{ text: "request done key ci_live_[REDACTED]" }],
    });
  });

  it("stores an empty batch as an empty file", async () => {
    const r2 = createFakeR2();
    const result = await handleTailBatch(r2, tailBatch({ records: [] }), T0);
    expect(result.stored).toBe(0);
    expect(await (await r2.get(result.key))!.text()).toBe("");
  });

  it("rejects malformed batches and unsafe batch ids", async () => {
    const r2 = createFakeR2();
    await expect(handleTailBatch(r2, null, T0)).rejects.toMatchObject({ code: "invalid_request" });
    await expect(handleTailBatch(r2, tailBatch({ v: 2 as never }), T0)).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(
      handleTailBatch(r2, tailBatch({ batchId: "../../etc/passwd" }), T0),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(r2.keys).toEqual([]);
  });

  it("serves health and ingest over HTTP", async () => {
    const env: AsyncEnv = { DB: createTestDb(), LOGS: createFakeR2() };

    const health = await worker.fetch(new Request("https://async.internal/health"), env);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, service: "async" });

    const ingest = await worker.fetch(
      new Request("https://async.internal/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(tailBatch()),
      }),
      env,
    );
    expect(ingest.status).toBe(200);
    const ingestBody = (await ingest.json()) as { ok: boolean; stored: number; key: string };
    expect(ingestBody.ok).toBe(true);
    expect(ingestBody.stored).toBe(1);
    expect(ingestBody.key).toMatch(/^logs\/\d{4}\/\d{2}\/\d{2}\/\d+-tb_abc123\.jsonl$/);

    const badJson = await worker.fetch(
      new Request("https://async.internal/ingest", { method: "POST", body: "not json" }),
      env,
    );
    expect(badJson.status).toBe(400);

    const badBatch = await worker.fetch(
      new Request("https://async.internal/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ v: 1, batchId: "bad id!", records: [] }),
      }),
      env,
    );
    expect(badBatch.status).toBe(400);
    expect(await badBatch.json()).toMatchObject({ error: { code: "invalid_request" } });
  });
});
