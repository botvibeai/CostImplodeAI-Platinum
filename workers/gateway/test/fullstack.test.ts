import { describe, expect, it } from "vitest";
import { AUTO_MODEL } from "@ci/core";

// Tests read arbitrary JSON response bodies; `Json` keeps those assertions short.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
import {
  completion,
  errorBody,
  GatewayHarness,
  sse,
  sseResponse,
  T0,
  TAIL_TOKEN,
} from "./harness";

const CHAT = { model: "mid-a", messages: [{ role: "user", content: "hi" }] };

describe("Full stack: Gateway -> Router -> Vault and State -> fake providers + SQLite D1", () => {
  it("runs the whole user journey: standby refusal, live request, cache hit, events, public stats, feed, and Tail logs", async () => {
    const h = await GatewayHarness.create();
    const workspace = await h.createWorkspace("Owner Workspace", "team");
    const key = await h.createClientKey(workspace.id, "prod");
    await h.connectProvider(workspace.id, "native1api");
    await h.connectProvider(workspace.id, "cometapi");
    h.providerHandlers.native1api = () => completion("Real answer from Native1API");
    h.providerHandlers.cometapi = () => completion("Backup answer");

    // Standby refuses before any provider call.
    const refused = await h.chat(key.secret);
    expect(refused.status).toBe(503);
    expect((await errorBody(refused)).error.code).toBe("gateway_standby");
    expect(h.providerCalls).toHaveLength(0);
    expect(await h.json<{ launch_state: string }>(await h.request("/v1/public/stats"))).toMatchObject({
      launch_state: "standby",
    });

    await h.setLaunch("live");
    const first = await h.chat(key.secret, CHAT, { "x-request-id": "client-supplied-id" });
    const firstBody = await h.json<{ choices: Array<{ message: { content: string } }> }>(first);
    await h.settle();
    expect(first.status).toBe(200);
    expect(firstBody.choices[0]!.message.content).toBe("Real answer from Native1API");
    expect(first.headers.get("x-ci-provider")).toBe("native1api");
    expect(first.headers.get("x-ci-model")).toBe("mid-a");
    expect(first.headers.get("x-ci-lane")).toBe("primary");
    expect(first.headers.get("x-ci-failover")).toBe("0");
    expect(first.headers.get("x-ci-cache")).toBe("miss");
    expect(first.headers.get("x-request-id")).toMatch(/^req_/);
    expect(first.headers.get("x-request-id")).not.toBe("client-supplied-id");
    expect(h.providerCalls).toHaveLength(1);
    expect(h.providerCalls[0]!.url).toBe("https://native1api.com/v1/chat/completions");
    expect(h.providerCalls[0]!.headers.Authorization).toBe("Bearer n1-live-key-1234");

    // The Router queued one request event with no prompt or key text.
    expect(h.queue.messages).toHaveLength(1);
    const event = h.queue.messages[0]!;
    expect(event).toMatchObject({
      workspaceId: workspace.id,
      requestedModel: "mid-a",
      finalProvider: "native1api",
      finalModel: "mid-a",
      lane: "primary",
      outcome: "ok",
      statusCode: 200,
      costUsd: 0.002,
      baselineUsd: 0.002,
      savedUsd: 0,
      failover: false,
      isPublic: true,
      colo: "DFW",
    });
    expect(JSON.stringify(event)).not.toContain("n1-live-key");
    expect(JSON.stringify(event)).not.toContain(key.secret);

    await h.flushEvents();
    expect(h.queue.messages).toHaveLength(0);

    // Second identical request is a Level 1 cache hit with zero provider calls.
    const second = await h.chat(key.secret, CHAT);
    const secondBody = await h.json<{ choices: Array<{ message: { content: string } }> }>(second);
    await h.settle();
    expect(secondBody.choices[0]!.message.content).toBe("Real answer from Native1API");
    expect(second.headers.get("x-ci-cache")).toBe("hit");
    expect(second.headers.get("x-ci-provider")).toBe("native1api");
    expect(second.headers.get("x-ci-model")).toBe("mid-a");
    expect(second.headers.get("x-ci-failover")).toBe("0");
    expect(h.providerCalls).toHaveLength(1);
    expect(h.queue.messages).toHaveLength(1);
    expect(h.queue.messages[0]).toMatchObject({
      cacheTier: 1,
      cacheHit: true,
      costUsd: 0,
      baselineUsd: 0.002,
      savedUsd: 0.002,
      tokensSaved: 1500,
      attempts: [],
    });
    await h.flushEvents();

    // Public stats now show real numbers from the two events.
    const stats = await h.json<Json>(await h.request("/v1/public/stats"));
    expect(stats.launch_state).toBe("live");
    expect(stats.windows.today).toMatchObject({
      requests: 2,
      ok: 2,
      failed: 0,
      tokens: { prompt: 2000, completion: 1000, reasoning: 0, total: 3000 },
      cost_usd: 0.002,
      baseline_usd: 0.004,
      saved_usd: 0.002,
      avg_saved_pct: 50,
      cache_hits: { l1: 1, l2: 0, l3: 0 },
    });
    expect(stats.windows.all_time).toMatchObject({ requests: 2, saved_usd: 0.002 });
    expect(stats.best).toEqual({ saved_usd: 0.002, saved_pct: 100 });
    expect(stats.worst).toEqual({ saved_usd: 0, saved_pct: 0 });
    expect(JSON.stringify(stats)).not.toContain(workspace.id);
    expect(JSON.stringify(stats)).not.toContain(key.secret);

    const feed = await h.json<{ items: Array<Record<string, unknown>> }>(await h.request("/v1/public/feed"));
    expect(feed.items).toHaveLength(2);
    expect(feed.items[0]).toMatchObject({
      model: "mid-a",
      lane: "primary",
      cache_hit: true,
      cache_tier: 1,
      cost_usd: 0,
      baseline_usd: 0.002,
      saved_usd: 0.002,
      tokens: { prompt: 1000, completion: 500, reasoning: 0, total: 1500 },
    });
    expect(feed.items[1]).toMatchObject({ cache_hit: false, cache_tier: 0, saved_usd: 0 });
    const feedText = JSON.stringify(feed);
    expect(feedText).not.toContain(workspace.id);
    expect(feedText).not.toContain("Real answer");

    // Tail batch lands in R2 through /__internal/ingest and is redacted.
    const tailBatch = {
      v: 1,
      batchId: "tail-0001",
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
          logs: ["error text with sk-abcdef1234567890 and ci_live_abcdefghijklmnopqrstuv"],
        },
      ],
    };
    const ingest = await h.request("/__internal/ingest", {
      body: tailBatch,
      headers: { "x-ci-tail-token": TAIL_TOKEN },
    });
    expect(ingest.status).toBe(200);
    expect(h.logs.keys).toHaveLength(1);
    const stored = await (await h.logs.get(h.logs.keys[0]!))!.text();
    expect(stored).not.toContain("sk-abcdef1234567890");
    expect(stored).not.toContain("ci_live_abcdefghijklmnopqrstuv");
    expect(stored).toContain("ci-primary-gateway");

    // Admin usage shows the same two events and the workspace rollup.
    const usage = await h.json<Json>(await h.admin(`/admin/workspaces/${workspace.id}/usage`));
    expect(usage.counters).toMatchObject({ day_requests: 2, month_requests: 2, day_spent_usd: 0.002 });
    expect(usage.recent_events).toHaveLength(2);
    expect(usage.cooldowns.native1api).toMatchObject({ cooling: false, failures: 0 });
  });

  it("fails over from a Native1API 500 to CometAPI, stays sticky while cooling, and records both attempts", async () => {
    const h = await GatewayHarness.create();
    const { key } = await h.liveWorkspace();
    h.providerHandlers.native1api = () => new Response('{"error":{"message":"boom"}}', { status: 500 });
    h.providerHandlers.cometapi = () => completion("Backup answer");

    const first = await h.chat(key.secret);
    await first.json();
    await h.settle();
    expect(first.status).toBe(200);
    expect(first.headers.get("x-ci-provider")).toBe("cometapi");
    expect(first.headers.get("x-ci-lane")).toBe("backup");
    expect(first.headers.get("x-ci-failover")).toBe("1");

    expect(h.providerCalls.map((c) => c.provider)).toEqual(["native1api", "cometapi"]);
    expect(h.queue.messages).toHaveLength(1);
    const event = h.queue.messages[0]!;
    expect(event).toMatchObject({
      finalProvider: "cometapi",
      finalModel: "mid-a",
      lane: "backup",
      outcome: "ok",
      failover: true,
      failoverReason: "http_500",
      costUsd: 0.002,
      baselineUsd: 0.002,
    });
    expect(event.attempts).toHaveLength(2);
    expect(event.attempts[0]).toMatchObject({ provider: "native1api", outcome: "failed", status: 500 });
    expect(event.attempts[1]).toMatchObject({ provider: "cometapi", model: "mid-a", outcome: "ok" });

    // While Native1API is cooling, the next request starts on CometAPI (sticky) — no failover flag.
    const second = await h.chat(key.secret, {
      model: "mid-a",
      messages: [{ role: "user", content: "second request" }],
    });
    await second.json();
    await h.settle();
    expect(second.headers.get("x-ci-provider")).toBe("cometapi");
    expect(second.headers.get("x-ci-lane")).toBe("backup");
    expect(second.headers.get("x-ci-failover")).toBe("0");
    expect(h.providerCalls.map((c) => c.provider)).toEqual(["native1api", "cometapi", "cometapi"]);
    expect(h.queue.messages[1]).toMatchObject({ failover: false, lane: "backup" });
    expect(h.queue.messages[1]!.attempts).toHaveLength(1);
  });

  it("returns 503 providers_unavailable when both lanes fail, with a failed event and both cooldowns", async () => {
    const h = await GatewayHarness.create();
    const { key } = await h.liveWorkspace();
    h.providerHandlers.native1api = () => new Response("down", { status: 503 });
    h.providerHandlers.cometapi = () => new Response("down", { status: 502 });

    const response = await h.chat(key.secret);
    const body = await errorBody(response);
    await h.settle();
    expect(response.status).toBe(503);
    expect(body.error).toMatchObject({
      code: "providers_unavailable",
      message: "All allowed gateways failed. Try again shortly.",
    });
    expect(response.headers.get("x-request-id")).toMatch(/^req_/);
    expect(h.providerCalls.map((c) => c.provider)).toEqual(["native1api", "cometapi"]);
    expect(h.queue.messages[0]).toMatchObject({
      outcome: "failed",
      statusCode: 503,
      failover: true,
      costUsd: 0,
      baselineUsd: 0,
      savedUsd: 0,
      meta: { errorCode: "providers_unavailable" },
    });
    expect(h.queue.messages[0]!.attempts).toHaveLength(2);

    await h.flushEvents();
    const stats = await h.json<Json>(await h.request("/v1/public/stats"));
    expect(stats.windows.today).toMatchObject({ requests: 1, ok: 0, failed: 1, saved_usd: 0 });
    expect(stats.best).toBeNull();
    const feed = await h.json<{ items: unknown[] }>(await h.request("/v1/public/feed"));
    expect(feed.items).toHaveLength(0);

    const usage = await h.json<Json>(await h.admin(`/admin/workspaces/${(await h.json<{ workspaces: Array<{ id: string }> }>(await h.admin("/admin/workspaces"))).workspaces[0]!.id}/usage`));
    expect(usage.cooldowns.native1api.cooling).toBe(true);
    expect(usage.cooldowns.cometapi.cooling).toBe(true);
  });

  it("honours workspace modes, the operator master switch, and the two-key rule", async () => {
    const h = await GatewayHarness.create();
    h.providerHandlers.native1api = () => completion("native");
    h.providerHandlers.cometapi = () => completion("comet");
    const { workspace, key } = await h.liveWorkspace();

    // native1api_only: a Native1API failure never calls CometAPI.
    h.providerHandlers.native1api = () => new Response("down", { status: 503 });
    await h.setMode(workspace.id, "native1api_only");
    const blocked = await h.chat(key.secret);
    expect(blocked.status).toBe(503);
    expect(h.providerCalls.map((c) => c.provider)).toEqual(["native1api"]);

    // Operator force CometAPI overrides an Auto workspace, even with healthy Native1API.
    h.providerHandlers.native1api = () => completion("native");
    await h.setMode(workspace.id, "auto");
    await h.setMasterMode("force_cometapi_only");
    const forced = await h.chat(key.secret, {
      model: "mid-a",
      messages: [{ role: "user", content: "forced" }],
    });
    await forced.json();
    await h.settle();
    expect(forced.status).toBe(200);
    expect(forced.headers.get("x-ci-provider")).toBe("cometapi");
    expect(forced.headers.get("x-ci-lane")).toBe("backup");
    expect(forced.headers.get("x-ci-failover")).toBe("0");
    expect(h.providerCalls.map((c) => c.provider)).toEqual(["native1api", "cometapi"]);

    // Force Native1API only: a CometAPI-only model is not found on the allowed lane.
    await h.setMasterMode("force_native1api_only");
    const missing = await h.chat(key.secret, {
      model: "comet-only",
      messages: [{ role: "user", content: "hi" }],
    });
    expect(missing.status).toBe(404);
    expect((await errorBody(missing)).error.code).toBe("model_not_found");
    await h.setMasterMode("normal");

    // Missing backup key in CometAPI-only mode → 400 backup_key_missing, no provider call.
    const nativeOnlyWs = await h.createWorkspace("Native Only WS");
    const nativeOnlyKey = await h.createClientKey(nativeOnlyWs.id);
    await h.connectProvider(nativeOnlyWs.id, "native1api");
    await h.setMode(nativeOnlyWs.id, "cometapi_only");
    const before = h.providerCalls.length;
    const backupMissing = await h.chat(nativeOnlyKey.secret);
    expect(backupMissing.status).toBe(400);
    expect((await errorBody(backupMissing)).error.code).toBe("backup_key_missing");
    expect(h.providerCalls.length).toBe(before);

    // Two-key rule: Auto with only the Native1API key runs Native1API-only.
    await h.setMode(nativeOnlyWs.id, "auto");
    const autoNative = await h.chat(nativeOnlyKey.secret, {
      model: AUTO_MODEL,
      messages: [{ role: "user", content: "Hello" }],
    });
    await autoNative.json();
    await h.settle();
    expect(autoNative.status).toBe(200);
    expect(autoNative.headers.get("x-ci-provider")).toBe("native1api");
    expect(autoNative.headers.get("x-ci-model")).toBe("econ-a");
    expect(autoNative.headers.get("x-ci-tier")).toBe("economy");
    expect(h.providerCalls[h.providerCalls.length - 1]!.provider).toBe("native1api");
  });

  it("blocks at budget, plan, and rate limits before any provider call", async () => {
    const h = await GatewayHarness.create();
    h.providerHandlers.native1api = () => completion();
    const { workspace, key } = await h.liveWorkspace();

    await h.setBudgets(workspace.id, { dailyCapUsd: 0 });
    const budget = await h.chat(key.secret);
    expect(budget.status).toBe(402);
    expect((await errorBody(budget)).error.code).toBe("budget_exceeded");
    expect(h.providerCalls).toHaveLength(0);

    await h.setBudgets(workspace.id, { dailyCapUsd: null, monthlyCapUsd: 0 });
    const monthly = await h.chat(key.secret);
    expect(monthly.status).toBe(402);
    expect((await errorBody(monthly)).error.code).toBe("budget_exceeded");
    expect(h.providerCalls).toHaveLength(0);

    await h.setBudgets(workspace.id, { monthlyCapUsd: null, rpmLimit: 1 });
    // First admitted request spends 0.002, which is still under no cap.
    const first = await h.chat(key.secret, CHAT);
    await first.json();
    await h.settle();
    expect(first.status).toBe(200);
    expect(h.providerCalls).toHaveLength(1);
    // Second request in the same minute hits the rate limit (cache hit still needs admission).
    const limited = await h.chat(key.secret, CHAT);
    expect(limited.status).toBe(429);
    expect((await errorBody(limited)).error.code).toBe("rate_limited");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(h.providerCalls).toHaveLength(1);

    // Plan override: one request per month.
    const planWs = await h.createWorkspace("Plan WS", "free");
    const planKey = await h.createClientKey(planWs.id);
    await h.connectProvider(planWs.id, "native1api");
    await h.setBudgets(planWs.id, { monthlyRequestLimit: 1, rpmLimit: 60 });
    const ok = await h.chat(planKey.secret);
    await ok.json();
    await h.settle();
    expect(ok.status).toBe(200);
    const capped = await h.chat(planKey.secret);
    expect(capped.status).toBe(429);
    expect((await errorBody(capped)).error.code).toBe("plan_limit_reached");
  });

  it("auto-routes a short prompt to the economy pick and records the frontier-reference baseline", async () => {
    const h = await GatewayHarness.create();
    const { key } = await h.liveWorkspace();
    h.providerHandlers.native1api = () => completion();

    const response = await h.chat(key.secret, {
      model: AUTO_MODEL,
      messages: [{ role: "user", content: "Hello" }],
    });
    await response.json();
    await h.settle();
    expect(response.status).toBe(200);
    expect(response.headers.get("x-ci-tier")).toBe("economy");
    expect(response.headers.get("x-ci-model")).toBe("econ-a");
    expect(response.headers.get("x-ci-provider")).toBe("native1api");
    expect(h.providerCalls[0]!.body.model).toBe("econ-a");

    expect(h.queue.messages[0]).toMatchObject({
      requestedModel: AUTO_MODEL,
      tier: "economy",
      baselineModel: "top-b",
      finalProvider: "native1api",
      finalModel: "econ-a",
      lane: "primary",
      costUsd: 0.0002,
      baselineUsd: 0.045,
      savedUsd: 0.0448,
    });

    await h.flushEvents();
    const stats = await h.json<Json>(await h.request("/v1/public/stats"));
    expect(stats.windows.today).toMatchObject({
      requests: 1,
      cost_usd: 0.0002,
      baseline_usd: 0.045,
      saved_usd: 0.0448,
      avg_saved_pct: 99.56,
    });
    expect(stats.best).toEqual({ saved_usd: 0.0448, saved_pct: 99.56 });
  });

  it("streams, bills usage on a clean end, and records stream_interrupted when upstream stalls after commit", async () => {
    const h = await GatewayHarness.create();
    const { key } = await h.liveWorkspace();
    h.providerHandlers.native1api = () =>
      sseResponse([sse.role(), sse.content("Streamed "), sse.content("answer"), sse.usage(1000, 500), sse.done]);

    const streamBody = { model: "mid-a", messages: [{ role: "user", content: "stream please" }], stream: true };
    const ok = await h.chat(key.secret, streamBody);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    expect(ok.headers.get("x-ci-provider")).toBe("native1api");
    expect(ok.headers.get("x-ci-model")).toBe("mid-a");
    expect(ok.headers.get("x-ci-cache")).toBe("miss");
    const okText = await ok.text();
    await h.settle();
    expect(okText).toContain("Streamed ");
    expect(okText).toContain("[DONE]");
    expect(okText).not.toContain("stream_interrupted");
    expect(h.queue.messages[0]).toMatchObject({
      outcome: "ok",
      statusCode: 200,
      usage: { promptTokens: 1000, completionTokens: 500, reasoningTokens: 0 },
      costUsd: 0.002,
    });

    // Commit, then upstream stalls: one SSE error event, stream_interrupted, cooled, no failover.
    h.providerHandlers.native1api = () =>
      sseResponse([sse.content("Partial answer"), sse.content("never sent")], { hangAfter: 0 });
    h.providerHandlers.cometapi = () => sseResponse([sse.content("should not appear"), sse.done]);
    const broken = await h.chat(key.secret, {
      model: "mid-a",
      messages: [{ role: "user", content: "will stall" }],
      stream: true,
    });
    expect(broken.status).toBe(200);
    expect(broken.headers.get("x-ci-provider")).toBe("native1api");
    expect(broken.headers.get("x-ci-failover")).toBe("0");
    const brokenText = await broken.text();
    await h.settle();
    expect(brokenText).toContain("Partial answer");
    expect(brokenText).toContain("stream_interrupted");
    expect(brokenText).not.toContain("should not appear");
    expect(h.providerCalls.map((c) => c.provider)).toEqual(["native1api", "native1api"]);
    expect(h.queue.messages[1]).toMatchObject({
      outcome: "stream_interrupted",
      statusCode: 200,
      costUsd: 0,
      savedUsd: 0,
      failover: false,
    });

    await h.flushEvents();
    const stats = await h.json<Json>(await h.request("/v1/public/stats"));
    expect(stats.windows.today).toMatchObject({ requests: 2, ok: 1, failed: 1 });
  });

  it("fails over before commit when a 200 stream starts with a soft error", async () => {
    const h = await GatewayHarness.create();
    const { key } = await h.liveWorkspace();
    h.providerHandlers.native1api = () =>
      sseResponse([sse.content("Connect timeout, please try again later."), sse.done]);
    h.providerHandlers.cometapi = () =>
      sseResponse([sse.content("Backup stream answer"), sse.usage(1000, 500), sse.done]);

    const response = await h.chat(key.secret, {
      model: "mid-a",
      messages: [{ role: "user", content: "soft error test" }],
      stream: true,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(response.headers.get("x-ci-lane")).toBe("backup");
    expect(response.headers.get("x-ci-failover")).toBe("1");
    const text = await response.text();
    await h.settle();
    expect(text).toContain("Backup stream answer");
    expect(text).not.toContain("Connect timeout");
    expect(h.providerCalls.map((c) => c.provider)).toEqual(["native1api", "cometapi"]);
    expect(h.queue.messages[0]).toMatchObject({ outcome: "ok", failover: true, failoverReason: "soft_error" });
    expect(h.queue.messages[0]!.attempts).toHaveLength(2);
  });

  it("rejects a key on the next request after admin revoke, and isolates cache between workspaces", async () => {
    const h = await GatewayHarness.create();
    h.providerHandlers.native1api = () => completion();
    const workspaceA = await h.createWorkspace("Workspace A");
    const keyA = await h.createClientKey(workspaceA.id);
    const keyA2 = await h.createClientKey(workspaceA.id, "second");
    const workspaceB = await h.createWorkspace("Workspace B");
    const keyB = await h.createClientKey(workspaceB.id);
    for (const id of [workspaceA.id, workspaceB.id]) {
      await h.connectProvider(id, "native1api");
      await h.connectProvider(id, "cometapi");
    }
    await h.setLaunch("live");

    const body = { model: "mid-a", messages: [{ role: "user", content: "same question" }] };
    const first = await h.chat(keyA.secret, body);
    await first.json();
    await h.settle();
    expect(first.headers.get("x-ci-cache")).toBe("miss");

    // Workspace A's second key gets the workspace's cache hit.
    const hit = await h.chat(keyA2.secret, body);
    await hit.json();
    await h.settle();
    expect(hit.status).toBe(200);
    expect(hit.headers.get("x-ci-cache")).toBe("hit");

    // Workspace B never sees workspace A's cached answer.
    const isolated = await h.chat(keyB.secret, body);
    await isolated.json();
    await h.settle();
    expect(isolated.status).toBe(200);
    expect(isolated.headers.get("x-ci-cache")).toBe("miss");
    expect(h.providerCalls).toHaveLength(2);
    expect(h.queue.messages).toHaveLength(3);
    expect(h.queue.messages[1]).toMatchObject({ workspaceId: workspaceA.id, cacheHit: true });
    expect(h.queue.messages[2]).toMatchObject({ workspaceId: workspaceB.id, cacheHit: false });

    // Revoke key A; it fails on the very next request while key A2 still works.
    const revoke = await h.admin(`/admin/workspaces/${workspaceA.id}/keys/${keyA.id}/revoke`, {
      method: "POST",
    });
    expect(revoke.status).toBe(200);
    const afterRevoke = await h.chat(keyA.secret, body);
    expect(afterRevoke.status).toBe(401);
    expect((await errorBody(afterRevoke)).error.code).toBe("invalid_api_key");
    const stillWorks = await h.chat(keyA2.secret, body);
    expect(stillWorks.status).toBe(200);
    expect(stillWorks.headers.get("x-ci-cache")).toBe("hit");
  });

  it("keeps private workspaces out of public stats and the public feed", async () => {
    const h = await GatewayHarness.create();
    h.providerHandlers.native1api = () => completion();
    const { workspace, key } = await h.liveWorkspace({ name: "Smoke Workspace" });
    const flag = await h.admin(`/admin/workspaces/${workspace.id}/public-stats`, {
      body: { enabled: false },
    });
    expect(flag.status).toBe(200);

    const response = await h.chat(key.secret);
    await response.json();
    await h.settle();
    expect(h.queue.messages[0]!.isPublic).toBe(false);
    await h.flushEvents();

    const stats = await h.json<Json>(await h.request("/v1/public/stats"));
    expect(stats.windows.today.requests).toBe(0);
    expect(stats.windows.all_time.requests).toBe(0);
    expect(stats.best).toBeNull();
    const feed = await h.json<{ items: unknown[] }>(await h.request("/v1/public/feed"));
    expect(feed.items).toHaveLength(0);

    // The workspace's own rollup still counts the request.
    const usage = await h.json<Json>(await h.admin(`/admin/workspaces/${workspace.id}/usage`));
    expect(usage.counters.day_requests).toBe(1);
    const list = await h.json<{ workspaces: Array<Json> }>(await h.admin("/admin/workspaces"));
    expect(list.workspaces[0]).toMatchObject({ event_count: 1, requests: 1, cost_usd: 0.002 });
  });
});
