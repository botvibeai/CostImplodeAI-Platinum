import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeAnalyticsEngine, createTestContext } from "@ci/testing";
import {
  buildTailBatch,
  cleanTraceItem,
  forwardTailBatch,
  MAX_LOG_LINES,
  MAX_LOG_TEXT,
  type TraceItemLike,
} from "../src/core";
import tailWorker, { type TailEnv } from "../src/index";

const T0 = Date.parse("2026-12-22T12:00:00Z");

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("cleanTraceItem", () => {
  it("keeps method, path without query, status, and script; never copies headers", () => {
    const item: TraceItemLike & { event: { request: { headers: Record<string, string> } } } = {
      scriptName: "ci-primary-gateway",
      outcome: "ok",
      eventTimestamp: T0,
      colo: "DFW",
      event: {
        request: {
          url: "https://api.costimplodeai.com/v1/chat/completions?token=secret-query&x=1",
          method: "POST",
          headers: { Authorization: "Bearer super-secret-token-value" },
        },
        response: { status: 200 },
      },
      logs: [],
      exceptions: [],
    };
    const record = cleanTraceItem(item, T0 + 5);
    expect(record).toEqual({
      v: 1,
      script: "ci-primary-gateway",
      outcome: "ok",
      ts: T0,
      method: "POST",
      path: "/v1/chat/completions",
      colo: "DFW",
      status: 200,
      logs: [],
      exceptions: [],
    });
    expect(JSON.stringify(record)).not.toContain("secret");
  });

  it("redacts secrets in logs and exceptions, including nested and circular values", () => {
    const circular: Record<string, unknown> = { apiKey: "my-provider-secret", count: 10n };
    circular.self = circular;
    const record = cleanTraceItem(
      {
        scriptName: "ci-primary-aetherius",
        outcome: "exception",
        eventTimestamp: T0,
        logs: [
          { timestamp: T0, level: "log", message: ["Authorization: Bearer abcdef1234567890"] },
          { timestamp: T0, level: "warn", message: ["key", "ci_live_ABCDEFGH1234", "sk-abcdef1234567890"] },
          { timestamp: T0, level: "log", message: [circular] },
          { timestamp: T0, level: "log", message: [undefined] },
        ],
        exceptions: [
          { name: "Error", message: "failed with Bearer abcdef1234567890 and ci_live_ABCDEFGH1234" },
        ],
      },
      T0,
    );

    expect(record.logs[0]!.text).toBe("Authorization: Bearer [REDACTED]");
    expect(record.logs[1]!.text).toBe("key ci_live_[REDACTED] sk-[REDACTED]");
    expect(record.logs[2]!.text).not.toContain("my-provider-secret");
    expect(record.logs[2]!.text).toContain("[Circular]");
    expect(record.logs[2]!.text).toContain("10");
    expect(record.logs[3]!.text).toBe("undefined");
    expect(record.exceptions[0]!.message).toBe("failed with Bearer [REDACTED] and ci_live_[REDACTED]");
    expect(record.exceptions[0]!.name).toBe("Error");
  });

  it("limits log lines, text length, and defaults missing fields", () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      timestamp: T0,
      level: "log",
      message: [`line ${index} ${"x".repeat(1000)}`],
    }));
    const record = cleanTraceItem({ scriptName: "", outcome: "", logs: many, exceptions: [] }, T0 + 1);
    expect(record.script).toBe("unknown");
    expect(record.outcome).toBe("unknown");
    expect(record.ts).toBe(T0 + 1);
    expect(record.path).toBeNull();
    expect(record.status).toBeNull();
    expect(record.colo).toBeNull();
    expect(record.logs).toHaveLength(MAX_LOG_LINES);
    expect(record.logs[0]!.text.length).toBe(MAX_LOG_TEXT);
    expect(record.logs[0]!.text.startsWith("line 0 ")).toBe(true);
  });

  it("handles invalid URLs and caps exceptions", () => {
    const record = cleanTraceItem(
      {
        scriptName: "x",
        outcome: "ok",
        event: { request: { url: "not a url", method: "GET" } },
        exceptions: Array.from({ length: 15 }, (_, index) => ({ name: "E", message: `m${index}` })),
      },
      T0,
    );
    expect(record.path).toBeNull();
    expect(record.method).toBe("GET");
    expect(record.exceptions).toHaveLength(10);
  });
});

describe("buildTailBatch and forwardTailBatch", () => {
  it("builds a v1 batch with a generated id", () => {
    const records = [cleanTraceItem({ scriptName: "s", outcome: "ok" }, T0)];
    const batch = buildTailBatch(records, T0);
    expect(batch.v).toBe(1);
    expect(batch.batchId).toMatch(/^tb_[0-9a-f]{24}$/);
    expect(batch.sentAt).toBe(T0);
    expect(batch.records).toBe(records);
  });

  it("POSTs the batch with the tail token and swallows failures", async () => {
    const batch = buildTailBatch([], T0);
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const ok = await forwardTailBatch(
      {
        ingestUrl: "https://api.example/__internal/ingest",
        token: "tail-token-value",
        fetchImpl: async (input, init) => {
          calls.push({ url: String(input), init });
          return new Response("{}", { status: 200 });
        },
      },
      batch,
    );
    expect(ok).toBe(true);
    expect(calls[0]!.url).toBe("https://api.example/__internal/ingest");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(calls[0]!.init?.headers).toMatchObject({
      "Content-Type": "application/json",
      "x-ci-tail-token": "tail-token-value",
    });
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual(batch);

    const serverError = await forwardTailBatch(
      { ingestUrl: "https://api.example/ingest", token: "t", fetchImpl: async () => new Response("no", { status: 500 }) },
      batch,
    );
    expect(serverError).toBe(false);

    const networkError = await forwardTailBatch(
      {
        ingestUrl: "https://api.example/ingest",
        token: "t",
        fetchImpl: async () => {
          throw new TypeError("offline");
        },
      },
      batch,
    );
    expect(networkError).toBe(false);

    let called = false;
    const noToken = await forwardTailBatch(
      {
        ingestUrl: "https://api.example/ingest",
        token: "",
        fetchImpl: async () => {
          called = true;
          return new Response("{}", { status: 200 });
        },
      },
      batch,
    );
    expect(noToken).toBe(false);
    expect(called).toBe(false);
  });
});

describe("tail Worker handler", () => {
  const events: TraceItemLike[] = [
    {
      scriptName: "ci-primary-gateway",
      outcome: "ok",
      eventTimestamp: T0,
      event: { request: { url: "https://api.costimplodeai.com/v1/models?x=1", method: "GET" }, response: { status: 200 } },
    },
    {
      scriptName: "ci-primary-aetherius",
      outcome: "exception",
      eventTimestamp: T0,
      event: { request: { url: "https://router/route", method: "POST" } },
      logs: [{ timestamp: T0, level: "error", message: ["upstream failed for ci_live_ABCDEF123456"] }],
    },
  ];

  it("writes one Analytics Engine point per event and forwards one cleaned batch", async () => {
    const metrics = createFakeAnalyticsEngine();
    const env: TailEnv = {
      METRICS: metrics,
      INGEST_URL: "https://api.costimplodeai.com/__internal/ingest",
      TAIL_INGEST_TOKEN: "tail-token",
    };
    const { ctx, pending } = createTestContext();
    const fetchMock = vi.fn(async (...args: [string | URL | Request, RequestInit?]) => {
      void args;
      return new Response("{}", { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await tailWorker.tail(events, env, ctx);
    await Promise.all(pending);

    expect(metrics.points).toEqual([
      { blobs: ["ci-primary-gateway", "ok", "/v1/models"], doubles: [1], indexes: ["ci-primary-gateway"] },
      { blobs: ["ci-primary-aetherius", "exception", "/route"], doubles: [1], indexes: ["ci-primary-aetherius"] },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.costimplodeai.com/__internal/ingest");
    expect((init?.headers as Record<string, string>)["x-ci-tail-token"]).toBe("tail-token");
    const body = JSON.parse(String(init?.body));
    expect(body.v).toBe(1);
    expect(body.records).toHaveLength(2);
    expect(body.records[1].logs[0].text).toBe("upstream failed for ci_live_[REDACTED]");
    expect(JSON.stringify(body)).not.toContain("ci_live_ABCDEF123456");
  });

  it("does not forward when there are no events and never rejects on ingest failure", async () => {
    const metrics = createFakeAnalyticsEngine();
    const env: TailEnv = {
      METRICS: metrics,
      INGEST_URL: "https://api.costimplodeai.com/__internal/ingest",
      TAIL_INGEST_TOKEN: "tail-token",
    };

    const emptyCtx = createTestContext();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await tailWorker.tail([], env, emptyCtx.ctx);
    expect(emptyCtx.pending).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();

    const { ctx, pending } = createTestContext();
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new TypeError("offline");
    }));
    await tailWorker.tail([events[0]!], env, ctx);
    await expect(Promise.all(pending)).resolves.toBeDefined();
    expect(metrics.points).toHaveLength(1);
  });

  it("still counts when Analytics Engine throws", async () => {
    const env: TailEnv = {
      METRICS: {
        writeDataPoint() {
          throw new Error("AE down");
        },
      },
      INGEST_URL: "https://api.costimplodeai.com/__internal/ingest",
      TAIL_INGEST_TOKEN: "tail-token",
    };
    const { ctx, pending } = createTestContext();
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await tailWorker.tail([events[0]!], env, ctx);
    await Promise.all(pending);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
