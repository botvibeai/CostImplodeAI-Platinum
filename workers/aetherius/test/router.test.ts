import { describe, expect, it } from "vitest";
import { AUTO_MODEL } from "@ci/core";
import {
  BACKUP_MODELS,
  balanceText,
  completion,
  FRONTIER_PROMPT,
  Harness,
  model,
  T0,
} from "./harness";

describe("RouterCore: explicit models", () => {
  it("routes a Native1API model, sets ci headers, and records cost, spend, and an event", async () => {
    const h = new Harness();
    h.handlers.native1api = () => completion();

    const out = await h.send();
    const body = (await out.response.json()) as { choices: Array<{ message: { content: string } }> };
    await out.completion;

    expect(out.response.status).toBe(200);
    expect(body.choices[0]!.message.content).toBe("Hello!");
    expect(out.response.headers.get("x-request-id")).toBe("req_1");
    expect(out.response.headers.get("x-ci-provider")).toBe("native1api");
    expect(out.response.headers.get("x-ci-model")).toBe("mid-a");
    expect(out.response.headers.get("x-ci-lane")).toBe("primary");
    expect(out.response.headers.get("x-ci-failover")).toBe("0");
    expect(out.response.headers.get("x-ci-cache")).toBe("miss");
    expect(out.response.headers.get("x-ci-tier")).toBeNull();

    expect(h.calls).toHaveLength(1);
    const call = h.calls[0]!;
    expect(call.url).toBe("https://native1api.com/v1/chat/completions");
    expect(call.headers.Authorization).toBe("Bearer n1-key-1234");
    expect(call.headers["Content-Type"]).toBe("application/json");
    expect(call.body.model).toBe("mid-a");

    expect(h.lastEvent()).toMatchObject({
      v: 1,
      requestId: "req_1",
      workspaceId: "ws_1",
      requestedModel: "mid-a",
      tier: null,
      baselineModel: "mid-a",
      finalProvider: "native1api",
      finalModel: "mid-a",
      lane: "primary",
      outcome: "ok",
      statusCode: 200,
      usage: { promptTokens: 1000, completionTokens: 500, reasoningTokens: 0 },
      costUsd: 0.002,
      baselineUsd: 0.002,
      savedUsd: 0,
      failover: false,
      failoverReason: null,
      cacheTier: 0,
      cacheHit: false,
      tokensSaved: 0,
      isPublic: true,
      colo: "DFW",
    });
    expect(h.lastEvent().attempts).toHaveLength(1);
    expect(h.lastEvent().attempts[0]).toMatchObject({
      provider: "native1api",
      model: "mid-a",
      outcome: "ok",
      status: 200,
    });

    const summary = await h.summary();
    expect(summary.counters.daySpentUsd).toBe(0.002);
    expect(summary.counters.monthSpentUsd).toBe(0.002);
    expect(summary.cooldowns.native1api.failures).toBe(0);
  });

  it("handles reasoning tokens as output tokens at the output rate", async () => {
    const h = new Harness();
    h.handlers.native1api = () =>
      completion("Answer", {
        prompt_tokens: 1000,
        completion_tokens: 700,
        completion_tokens_details: { reasoning_tokens: 200 },
      });
    const out = await h.send();
    await out.completion;
    // prompt 1000 * 1 + (500 + 200) * 2 = 2400 micro-dollars per 1M scale -> 0.0024
    expect(h.lastEvent()).toMatchObject({
      usage: { promptTokens: 1000, completionTokens: 500, reasoningTokens: 200 },
      costUsd: 0.0024,
      baselineUsd: 0.0024,
      savedUsd: 0,
    });
  });

  it("uses CometAPI directly when only CometAPI lists the explicit model", async () => {
    const h = new Harness();
    h.handlers.cometapi = () => completion();
    const out = await h.send({
      requestedModel: "bk-top",
      body: { model: "bk-top", messages: [{ role: "user", content: "hi" }] },
    });
    await out.response.json();
    await out.completion;

    expect(out.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(out.response.headers.get("x-ci-model")).toBe("bk-top");
    expect(out.response.headers.get("x-ci-lane")).toBe("backup");
    expect(out.response.headers.get("x-ci-failover")).toBe("0");
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.provider).toBe("cometapi");
    expect(h.calls[0]!.headers.Authorization).toBe("Bearer cm-key-5678");
    // cost = 12 * 1000 / 1e6 + 50 * 500 / 1e6 = 0.037; baseline is the model's own price.
    expect(h.lastEvent()).toMatchObject({
      finalProvider: "cometapi",
      lane: "backup",
      failover: false,
      costUsd: 0.037,
      baselineUsd: 0.037,
      savedUsd: 0,
    });
  });

  it("passes client fields through unchanged apart from the resolved model", async () => {
    const h = new Harness();
    h.handlers.native1api = () => completion();
    const tools = [{ type: "function", function: { name: "lookup" } }];
    const body = {
      model: "aetherius/auto",
      messages: [{ role: "user", content: "hi" }],
      tools,
      temperature: 0.7,
      user: "abc",
    };
    const out = await h.send({ requestedModel: "mid-a", body });
    await out.response.json();
    await out.completion;
    expect(h.calls[0]!.body).toEqual({ ...body, model: "mid-a" });
    expect(h.calls[0]!.body.tools).toEqual(tools);
    // temperature above 0.2 is not cached; header still says miss.
    expect(out.response.headers.get("x-ci-cache")).toBe("miss");
    expect(body.model).toBe("aetherius/auto");
  });
});

describe("RouterCore: failover, cooldowns, and stickiness", () => {
  it("fails over on a 500, marks failover, cools Native1API, and stays on CometAPI until the cooldown ends", async () => {
    const h = new Harness({ cacheEnabled: false });
    let nativeOk = false;
    h.handlers.native1api = () => (nativeOk ? completion() : new Response('{"error":{"message":"boom"}}', { status: 500 }));
    h.handlers.cometapi = () => completion();

    const first = await h.send();
    await first.response.json();
    await first.completion;

    expect(first.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(first.response.headers.get("x-ci-lane")).toBe("backup");
    expect(first.response.headers.get("x-ci-failover")).toBe("1");
    expect(h.calls.map((c) => c.provider)).toEqual(["native1api", "cometapi"]);
    expect(h.lastEvent()).toMatchObject({
      finalProvider: "cometapi",
      finalModel: "mid-a",
      lane: "backup",
      outcome: "ok",
      failover: true,
      failoverReason: "http_500",
      costUsd: 0.002,
    });
    expect(h.lastEvent().attempts).toHaveLength(2);
    expect(h.lastEvent().attempts[0]).toMatchObject({
      provider: "native1api",
      outcome: "failed",
      status: 500,
      errorCode: "providers_unavailable",
    });

    let summary = await h.summary();
    expect(summary.cooldowns.native1api).toMatchObject({
      failures: 1,
      cooling: true,
      cooldownUntil: T0 + 15_000,
    });
    expect(summary.cooldowns.cometapi.failures).toBe(0);

    // While Native1API is cooling, requests start on CometAPI only (no failover flag).
    const second = await h.send({ requestId: "req_2" });
    await second.response.json();
    await second.completion;
    expect(h.calls.map((c) => c.provider)).toEqual(["native1api", "cometapi", "cometapi"]);
    expect(second.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(second.response.headers.get("x-ci-failover")).toBe("0");
    expect(h.lastEvent()).toMatchObject({ failover: false, failoverReason: null });
    expect(h.lastEvent().attempts).toHaveLength(1);

    // After the cooldown ends, Native1API is tried first again and success clears its cooldown.
    h.now = T0 + 15_000;
    nativeOk = true;
    const third = await h.send({ requestId: "req_3" });
    await third.response.json();
    await third.completion;
    expect(third.response.headers.get("x-ci-provider")).toBe("native1api");
    expect(third.response.headers.get("x-ci-lane")).toBe("primary");
    expect(third.response.headers.get("x-ci-failover")).toBe("0");
    summary = await h.summary();
    expect(summary.cooldowns.native1api).toMatchObject({ failures: 0, cooldownUntil: null, cooling: false });
  });

  it("fails over on a soft error inside HTTP 200 and cools the provider", async () => {
    const h = new Harness();
    h.handlers.native1api = () =>
      Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: { role: "assistant", content: "Connect timeout, please try again later." },
          },
        ],
      });
    h.handlers.cometapi = () => completion("Real answer");

    const out = await h.send();
    const body = (await out.response.json()) as { choices: Array<{ message: { content: string } }> };
    await out.completion;
    expect(body.choices[0]!.message.content).toBe("Real answer");
    expect(out.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(out.response.headers.get("x-ci-failover")).toBe("1");
    expect(h.lastEvent()).toMatchObject({ failover: true, failoverReason: "soft_error" });
    expect(h.lastEvent().attempts[0]).toMatchObject({ outcome: "failed", status: 200, errorCode: "providers_unavailable" });
    const summary = await h.summary();
    expect(summary.cooldowns.native1api).toMatchObject({ failures: 1, cooling: true });
  });

  it("uses Retry-After for the cooldown on 429", async () => {
    const h = new Harness();
    h.handlers.native1api = () => new Response("rate limited", { status: 429, headers: { "Retry-After": "300" } });
    h.handlers.cometapi = () => completion();

    const out = await h.send();
    await out.response.json();
    await out.completion;
    expect(h.lastEvent()).toMatchObject({ failover: true, failoverReason: "rate_limited" });
    expect(h.lastEvent().attempts[0]).toMatchObject({ retryAfterSec: 300, status: 429 });
    expect((await h.summary()).cooldowns.native1api.cooldownUntil).toBe(T0 + 300_000);
  });

  it("fails over without cooling on key rejection (401) and insufficient balance (402)", async () => {
    const keyHarness = new Harness();
    keyHarness.handlers.native1api = () => new Response("bad key", { status: 401 });
    keyHarness.handlers.cometapi = () => completion();
    const first = await keyHarness.send();
    await first.response.json();
    await first.completion;
    expect(first.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(keyHarness.lastEvent()).toMatchObject({ failover: true, failoverReason: "key_rejected" });
    expect((await keyHarness.summary()).cooldowns.native1api).toMatchObject({ failures: 0, cooling: false });

    const balanceHarness = new Harness();
    balanceHarness.handlers.native1api = () => new Response("no balance", { status: 402 });
    balanceHarness.handlers.cometapi = () => completion();
    const second = await balanceHarness.send();
    await second.response.json();
    await second.completion;
    expect(balanceHarness.lastEvent()).toMatchObject({ failover: true, failoverReason: "insufficient_balance" });
    expect((await balanceHarness.summary()).cooldowns.native1api).toMatchObject({ failures: 0, cooling: false });
  });

  it("returns provider_key_invalid when the only allowed lane rejects the key", async () => {
    const h = new Harness({ workspaceMode: "native1api_only" });
    h.handlers.native1api = () => new Response("bad key", { status: 401 });
    h.handlers.cometapi = () => completion();
    const out = await h.send();
    const body = (await out.response.json()) as { error: { code: string } };
    await out.completion;
    expect(out.response.status).toBe(400);
    expect(body.error.code).toBe("provider_key_invalid");
    expect(h.calls).toHaveLength(1);
    expect(h.lastEvent()).toMatchObject({
      outcome: "failed",
      statusCode: 400,
      failover: false,
      meta: { errorCode: "provider_key_invalid" },
    });
  });

  it("returns a provider 400 immediately without failover", async () => {
    const h = new Harness();
    h.handlers.native1api = () =>
      new Response('{"error":{"message":"context length exceeded"}}', { status: 400 });
    h.handlers.cometapi = () => completion();
    const out = await h.send();
    const body = (await out.response.json()) as { error: { code: string; message: string } };
    await out.completion;
    expect(out.response.status).toBe(400);
    expect(body.error).toMatchObject({ code: "invalid_request", message: "context length exceeded" });
    expect(h.calls).toHaveLength(1);
    expect(h.lastEvent()).toMatchObject({
      outcome: "failed",
      failover: false,
      meta: { errorCode: "invalid_request" },
    });
  });

  it("returns model_not_found for an explicit 404 without failover", async () => {
    const h = new Harness();
    h.handlers.native1api = () => new Response("missing", { status: 404 });
    h.handlers.cometapi = () => completion();
    const out = await h.send();
    const body = (await out.response.json()) as { error: { code: string } };
    await out.completion;
    expect(out.response.status).toBe(404);
    expect(body.error.code).toBe("model_not_found");
    expect(h.calls).toHaveLength(1);
  });

  it("returns providers_unavailable when both lanes fail and records both failures", async () => {
    const h = new Harness();
    h.handlers.native1api = () => new Response("down", { status: 503 });
    h.handlers.cometapi = () => new Response("down", { status: 502 });
    const out = await h.send();
    const body = (await out.response.json()) as { error: { code: string; message: string } };
    await out.completion;
    expect(out.response.status).toBe(503);
    expect(body.error).toMatchObject({
      code: "providers_unavailable",
      message: "All allowed gateways failed. Try again shortly.",
    });
    expect(h.calls.map((c) => c.provider)).toEqual(["native1api", "cometapi"]);
    expect(h.lastEvent()).toMatchObject({
      outcome: "failed",
      statusCode: 503,
      failover: true,
      failoverReason: "http_503",
      costUsd: 0,
      savedUsd: 0,
    });
    expect(h.lastEvent().attempts).toHaveLength(2);
    const summary = await h.summary();
    expect(summary.cooldowns.native1api.cooling).toBe(true);
    expect(summary.cooldowns.cometapi.cooling).toBe(true);
  });

  it("respects forced workspace modes and the operator master switch", async () => {
    const forcedNative = new Harness({ workspaceMode: "native1api_only" });
    forcedNative.handlers.native1api = () => new Response("down", { status: 503 });
    forcedNative.handlers.cometapi = () => completion();
    const out = await forcedNative.send();
    await out.response.json();
    await out.completion;
    expect(out.response.status).toBe(503);
    expect(forcedNative.calls.map((c) => c.provider)).toEqual(["native1api"]);

    const masterComet = new Harness();
    masterComet.control.masterMode = "force_cometapi_only";
    masterComet.handlers.native1api = () => completion();
    masterComet.handlers.cometapi = () => completion();
    const forced = await masterComet.send();
    await forced.response.json();
    await forced.completion;
    expect(forced.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(forced.response.headers.get("x-ci-lane")).toBe("backup");
    expect(masterComet.calls.map((c) => c.provider)).toEqual(["cometapi"]);

    const masterNative = new Harness();
    masterNative.control.masterMode = "force_native1api_only";
    masterNative.handlers.native1api = () => completion();
    masterNative.handlers.cometapi = () => completion();
    const missing = await masterNative.send({
      requestedModel: "bk-top",
      body: { model: "bk-top", messages: [{ role: "user", content: "hi" }] },
    });
    const body = (await missing.response.json()) as { error: { code: string } };
    await missing.completion;
    expect(missing.response.status).toBe(404);
    expect(body.error.code).toBe("model_not_found");
    expect(masterNative.calls).toHaveLength(0);
  });
});

describe("RouterCore: launch switch and mode guard", () => {
  it("refuses in standby and maintenance with no provider calls", async () => {
    const standby = new Harness({ control: { launchState: "standby" } });
    standby.handlers.native1api = () => completion();
    const out = await standby.send();
    const body = (await out.response.json()) as { error: { code: string } };
    await out.completion;
    expect(out.response.status).toBe(503);
    expect(body.error.code).toBe("gateway_standby");
    expect(standby.calls).toHaveLength(0);
    expect(standby.lastEvent()).toMatchObject({
      outcome: "failed",
      statusCode: 503,
      meta: { errorCode: "gateway_standby" },
    });

    const maintenance = new Harness({
      control: { launchState: "maintenance", maintenanceMessage: "Back at 14:00 UTC." },
    });
    maintenance.handlers.native1api = () => completion();
    const down = await maintenance.send();
    const downBody = (await down.response.json()) as { error: { code: string; message: string } };
    await down.completion;
    expect(down.response.status).toBe(503);
    expect(downBody.error).toEqual({
      code: "gateway_maintenance",
      message: "Back at 14:00 UTC.",
      type: "ci_error",
      param: null,
    });
    expect(maintenance.calls).toHaveLength(0);
  });

  it("re-checks the launch state before the backup call and stops if it changed mid-request", async () => {
    const h = new Harness();
    h.handlers.native1api = () => {
      h.control.launchState = "standby";
      return new Response("down", { status: 500 });
    };
    h.handlers.cometapi = () => completion();
    const out = await h.send();
    const body = (await out.response.json()) as { error: { code: string } };
    await out.completion;
    expect(out.response.status).toBe(503);
    expect(body.error.code).toBe("gateway_standby");
    expect(h.calls.map((c) => c.provider)).toEqual(["native1api"]);
    expect(h.lastEvent()).toMatchObject({ outcome: "failed", meta: { errorCode: "gateway_standby" } });
  });
});

describe("RouterCore: Level 1 cache", () => {
  it("misses, stores, then hits with zero provider calls and zero cost; bypass and other workspaces miss", async () => {
    const h = new Harness();
    h.handlers.native1api = () => completion();
    const body = { model: "mid-a", messages: [{ role: "user", content: "hi" }], temperature: 0 };

    const first = await h.send({ body });
    await first.response.json();
    await first.completion;
    expect(first.response.headers.get("x-ci-cache")).toBe("miss");
    expect(h.calls).toHaveLength(1);
    const keys = await h.cacheKv.list({ prefix: "c1:ws_1:" });
    expect(keys.keys).toHaveLength(1);

    const second = await h.send({ requestId: "req_2", body });
    const secondBody = (await second.response.json()) as { choices: Array<{ message: { content: string } }> };
    await second.completion;
    expect(second.response.headers.get("x-ci-cache")).toBe("hit");
    expect(second.response.headers.get("x-ci-provider")).toBe("native1api");
    expect(second.response.headers.get("x-ci-model")).toBe("mid-a");
    expect(second.response.headers.get("x-ci-lane")).toBe("primary");
    expect(second.response.headers.get("x-ci-failover")).toBe("0");
    expect(second.response.headers.get("x-request-id")).toBe("req_2");
    expect(secondBody.choices[0]!.message.content).toBe("Hello!");
    expect(h.calls).toHaveLength(1);
    expect(h.decryptCalls).toBe(1);
    expect(h.lastEvent()).toMatchObject({
      outcome: "ok",
      finalProvider: "native1api",
      finalModel: "mid-a",
      lane: "primary",
      cacheTier: 1,
      cacheHit: true,
      costUsd: 0,
      baselineUsd: 0.002,
      savedUsd: 0.002,
      tokensSaved: 1500,
      usage: { promptTokens: 1000, completionTokens: 500, reasoningTokens: 0 },
      attempts: [],
      failover: false,
    });

    // Another workspace never gets this workspace's cached answer.
    const otherWorkspace = await h.send({ requestId: "req_3", workspaceId: "ws_2", body });
    await otherWorkspace.response.json();
    await otherWorkspace.completion;
    expect(otherWorkspace.response.headers.get("x-ci-cache")).toBe("miss");
    expect(h.calls).toHaveLength(2);

    // Bypass skips the cache and reports bypass.
    const bypassed = await h.send({ requestId: "req_4", body, cacheBypass: true });
    await bypassed.response.json();
    await bypassed.completion;
    expect(bypassed.response.headers.get("x-ci-cache")).toBe("bypass");
    expect(h.calls).toHaveLength(3);
  });

  it("does not read or write the cache for high temperature or when the workspace cache is off", async () => {
    const h = new Harness();
    h.handlers.native1api = () => completion();
    const hot = await h.send({
      body: { model: "mid-a", messages: [{ role: "user", content: "hi" }], temperature: 0.9 },
    });
    await hot.response.json();
    await hot.completion;
    expect(hot.response.headers.get("x-ci-cache")).toBe("miss");
    expect(h.cacheKv.size).toBe(0);

    const off = new Harness({ cacheEnabled: false });
    off.handlers.native1api = () => completion();
    const out = await off.send({
      body: { model: "mid-a", messages: [{ role: "user", content: "hi" }], temperature: 0 },
    });
    await out.response.json();
    await out.completion;
    expect(out.response.headers.get("x-ci-cache")).toBe("miss");
    expect(off.cacheKv.size).toBe(0);
  });

  it("treats an unreadable cache value as a miss and still answers", async () => {
    const h = new Harness();
    h.handlers.native1api = () => completion();
    const body = { model: "mid-a", messages: [{ role: "user", content: "hi" }] };
    const first = await h.send({ body });
    await first.response.json();
    await first.completion;
    const key = (await h.cacheKv.list({ prefix: "c1:ws_1:" })).keys[0]!.name;
    await h.cacheKv.put(key, JSON.stringify({ v: 1, garbage: true }));

    const second = await h.send({ requestId: "req_2", body });
    await second.response.json();
    await second.completion;
    expect(second.response.headers.get("x-ci-cache")).toBe("miss");
    expect(h.calls).toHaveLength(2);
  });
});

describe("RouterCore: auto routing", () => {
  it("routes a short prompt to the economy pick, values savings against the frontier reference, and caches the hit", async () => {
    const h = new Harness();
    h.handlers.native1api = () => completion();
    const body = { model: AUTO_MODEL, messages: [{ role: "user", content: "Hello" }] };

    const first = await h.send({ requestedModel: AUTO_MODEL, body });
    await first.response.json();
    await first.completion;
    expect(first.response.headers.get("x-ci-tier")).toBe("economy");
    expect(first.response.headers.get("x-ci-model")).toBe("econ-a");
    expect(first.response.headers.get("x-ci-provider")).toBe("native1api");
    expect(h.calls[0]!.body.model).toBe("econ-a");
    // cost: econ-a 0.1/0.2 -> 0.0001 + 0.0001 = 0.0002. Baseline top-b 15/60 -> 0.015 + 0.03 = 0.045.
    expect(h.lastEvent()).toMatchObject({
      requestedModel: AUTO_MODEL,
      tier: "economy",
      baselineModel: "top-b",
      finalProvider: "native1api",
      finalModel: "econ-a",
      costUsd: 0.0002,
      baselineUsd: 0.045,
      savedUsd: 0.0448,
    });

    const second = await h.send({ requestId: "req_2", requestedModel: AUTO_MODEL, body });
    await second.response.json();
    await second.completion;
    expect(second.response.headers.get("x-ci-cache")).toBe("hit");
    expect(second.response.headers.get("x-ci-tier")).toBe("economy");
    expect(second.response.headers.get("x-ci-model")).toBe("econ-a");
    expect(h.calls).toHaveLength(1);
    expect(h.lastEvent()).toMatchObject({
      tier: "economy",
      baselineModel: "top-b",
      cacheTier: 1,
      cacheHit: true,
      costUsd: 0,
      baselineUsd: 0.045,
      savedUsd: 0.045,
      tokensSaved: 1500,
    });
  });

  it("picks the balanced tier for a long summary", async () => {
    const h = new Harness();
    h.handlers.native1api = () => completion();
    const body = { model: AUTO_MODEL, messages: [{ role: "user", content: balanceText("word ") }] };
    const out = await h.send({ requestedModel: AUTO_MODEL, body });
    await out.response.json();
    await out.completion;
    expect(out.response.headers.get("x-ci-tier")).toBe("balanced");
    expect(out.response.headers.get("x-ci-model")).toBe("mid-b");
    expect(h.lastEvent()).toMatchObject({
      tier: "balanced",
      finalModel: "mid-b",
      baselineModel: "top-b",
      costUsd: 0.004,
      baselineUsd: 0.045,
      savedUsd: 0.041,
    });
  });

  it("fails over to the backup tier pick for a frontier prompt and records a negative saving honestly", async () => {
    const h = new Harness({ cacheEnabled: false });
    h.handlers.native1api = () => new Response("down", { status: 503 });
    h.handlers.cometapi = () => completion();
    const body = { model: AUTO_MODEL, messages: [{ role: "user", content: FRONTIER_PROMPT }] };

    const out = await h.send({ requestedModel: AUTO_MODEL, body });
    await out.response.json();
    await out.completion;
    expect(out.response.headers.get("x-ci-tier")).toBe("frontier");
    expect(out.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(out.response.headers.get("x-ci-model")).toBe("bk-top");
    expect(out.response.headers.get("x-ci-failover")).toBe("1");
    // top-b baseline: 0.045. bk-top cost: 12 * 1000 / 1e6 + 50 * 500 / 1e6 = 0.037. Saved 0.008.
    expect(h.lastEvent()).toMatchObject({
      tier: "frontier",
      baselineModel: "top-b",
      finalProvider: "cometapi",
      finalModel: "bk-top",
      lane: "backup",
      costUsd: 0.037,
      baselineUsd: 0.045,
      savedUsd: 0.008,
      failover: true,
    });
    expect(h.lastEvent().attempts.map((a) => `${a.provider}:${a.model}:${a.outcome}`)).toEqual([
      "native1api:top-b:failed",
      "cometapi:bk-top:ok",
    ]);

    // Now make the backup's frontier pick more expensive than the primary baseline.
    await h.configKv.put(
      "catalog:cometapi",
      JSON.stringify({
        provider: "cometapi",
        models: [...BACKUP_MODELS, model("cometapi", "bk-pricey", 40, 100, 200_000)],
        fetchedAt: T0,
      }),
    );
    h.now = T0 + 60_000;
    const pricier = await h.send({ requestId: "req_2", requestedModel: AUTO_MODEL, body });
    await pricier.response.json();
    await pricier.completion;
    expect(pricier.response.headers.get("x-ci-model")).toBe("bk-pricey");
    // cost: 40 * 1000 / 1e6 + 100 * 500 / 1e6 = 0.09; baseline 0.045; saved -0.045.
    expect(h.lastEvent()).toMatchObject({
      finalModel: "bk-pricey",
      costUsd: 0.09,
      baselineUsd: 0.045,
      savedUsd: -0.045,
    });
  });

  it("narrows auto to the verified lane under the two-key rule and reports missing keys", async () => {
    const onlyNative = new Harness({ verified: { cometapi: false } });
    onlyNative.handlers.native1api = () => completion();
    const nativeOut = await onlyNative.send({
      requestedModel: AUTO_MODEL,
      body: { model: AUTO_MODEL, messages: [{ role: "user", content: "Hello" }] },
    });
    await nativeOut.response.json();
    await nativeOut.completion;
    expect(nativeOut.response.headers.get("x-ci-provider")).toBe("native1api");
    expect(onlyNative.calls).toHaveLength(1);

    const onlyComet = new Harness({ verified: { native1api: false } });
    onlyComet.handlers.cometapi = () => completion();
    const cometOut = await onlyComet.send({
      requestedModel: AUTO_MODEL,
      body: { model: AUTO_MODEL, messages: [{ role: "user", content: "Hello" }] },
    });
    await cometOut.response.json();
    await cometOut.completion;
    expect(cometOut.response.headers.get("x-ci-provider")).toBe("cometapi");
    expect(onlyComet.calls.map((c) => c.provider)).toEqual(["cometapi"]);

    const noKeys = new Harness({ verified: { native1api: false, cometapi: false } });
    const missing = await noKeys.send({
      requestedModel: AUTO_MODEL,
      body: { model: AUTO_MODEL, messages: [{ role: "user", content: "Hello" }] },
    });
    const missingBody = (await missing.response.json()) as { error: { code: string } };
    await missing.completion;
    expect(missing.response.status).toBe(400);
    expect(missingBody.error.code).toBe("provider_key_missing");
    expect(noKeys.calls).toHaveLength(0);

    const forcedCometNoKey = new Harness({
      workspaceMode: "cometapi_only",
      verified: { cometapi: false },
    });
    const backupMissing = await forcedCometNoKey.send();
    const backupBody = (await backupMissing.response.json()) as { error: { code: string } };
    await backupMissing.completion;
    expect(backupMissing.response.status).toBe(400);
    expect(backupBody.error.code).toBe("backup_key_missing");
  });
});

describe("RouterCore: catalog fallback and unknown pricing", () => {
  it("falls back to D1 provider_catalog when KV is empty and refills KV", async () => {
    const h = new Harness();
    await h.configKv.delete("catalog:native1api");
    await h.configKv.delete("catalog:cometapi");
    await h.db
      .prepare(
        `INSERT INTO provider_catalog
           (provider, model_id, display_name, input_usd_per_mtok, output_usd_per_mtok,
            cached_input_usd_per_mtok, context_window, max_output, capabilities, cliffs,
            non_sla, raw, fetched_at)
         VALUES ('native1api', 'mid-a', 'Mid A', 1, 2, NULL, 128000, NULL, ?, NULL, 0, NULL, ?)`,
      )
      .bind(JSON.stringify({ tools: true, structuredOutput: true, reasoning: false, vision: false }), T0)
      .run();
    h.handlers.native1api = () => completion();

    const out = await h.send();
    await out.response.json();
    await out.completion;
    expect(out.response.headers.get("x-ci-provider")).toBe("native1api");
    expect(out.response.headers.get("x-ci-model")).toBe("mid-a");
    const refilled = await h.configKv.get<{ provider: string; models: unknown[] }>("catalog:native1api", "json");
    expect(refilled?.provider).toBe("native1api");
    expect(refilled?.models).toHaveLength(1);
  });

  it("records zero cost and savings with pricing_unknown for a model without a price", async () => {
    const h = new Harness();
    h.handlers.native1api = () => completion();
    const out = await h.send({
      requestedModel: "mystery",
      body: { model: "mystery", messages: [{ role: "user", content: "hi" }] },
    });
    await out.response.json();
    await out.completion;
    expect(out.response.status).toBe(200);
    expect(h.lastEvent()).toMatchObject({
      requestedModel: "mystery",
      finalModel: "mystery",
      costUsd: 0,
      baselineUsd: 0,
      savedUsd: 0,
      meta: { pricing_unknown: true },
    });
  });

  it("keeps working when the Queue is unavailable (events are dropped, the answer is returned)", async () => {
    const h = new Harness({ emitEvents: false });
    h.handlers.native1api = () => completion();
    const out = await h.send();
    await out.response.json();
    await out.completion;
    expect(out.response.status).toBe(200);
    expect(h.events.messages).toHaveLength(0);
  });
});

describe("RouterCore: free-first auto routing", () => {
  function freeCatalog() {
    return {
      provider: "native1api" as const,
      fetchedAt: T0,
      models: [
        model("native1api", "free/weight-4", 0, 0, 1_000_000, { nonSla: true, freeWeight: 4, subscriptionWeight: 3, freeDaily: true }),
        model("native1api", "free/weight-2", 0, 0, 1_000_000, { nonSla: true, freeWeight: 2, subscriptionWeight: 3, freeDaily: true }),
        model("native1api", "econ-a", 0.1, 0.2, 32_000),
        model("native1api", "mid-a", 1, 2),
        model("native1api", "mid-b", 2, 4),
        model("native1api", "mid-c", 3, 6),
        model("native1api", "mid-d", 4, 8),
        model("native1api", "top-a", 10, 30, 200_000),
        model("native1api", "top-b", 15, 60, 200_000),
      ],
    };
  }
  const autoBody = { model: AUTO_MODEL, messages: [{ role: "user", content: "Hello" }] };

  it("routes aetherius/auto to the lowest-weight free model first", async () => {
    const h = new Harness({ cacheEnabled: false });
    await h.configKv.put("catalog:native1api", JSON.stringify(freeCatalog()));
    h.handlers.native1api = () => completion();
    const out = await h.send({ requestedModel: AUTO_MODEL, body: autoBody });
    await out.response.json();
    await out.completion;
    expect(out.response.status).toBe(200);
    expect(out.response.headers.get("x-ci-model")).toBe("free/weight-2");
    expect(out.response.headers.get("x-ci-tier")).toBe("economy");
    expect(h.calls.map((c) => c.body.model)).toEqual(["free/weight-2"]);
    expect(h.lastEvent()).toMatchObject({ finalModel: "free/weight-2", costUsd: 0, tier: "economy" });
    expect(h.lastEvent().savedUsd).toBeGreaterThan(0);
  });

  it("fails over from a rate-limited free model to paid without cooling the paid lane", async () => {
    const h = new Harness({ cacheEnabled: false });
    await h.configKv.put("catalog:native1api", JSON.stringify(freeCatalog()));
    h.handlers.native1api = (call) =>
      call.body.model === "free/weight-2"
        ? new Response('{"error":{"message":"rate limit"}}', { status: 429, headers: { "Retry-After": "60" } })
        : completion();

    const first = await h.send({ requestedModel: AUTO_MODEL, body: autoBody });
    await first.response.json();
    await first.completion;
    expect(first.response.status).toBe(200);
    expect(first.response.headers.get("x-ci-model")).toBe("econ-a");
    expect(first.response.headers.get("x-ci-failover")).toBe("1");
    expect(h.calls.map((c) => c.body.model)).toEqual(["free/weight-2", "econ-a"]);
    expect(h.lastEvent().attempts[0]).toMatchObject({
      model: "free/weight-2",
      outcome: "failed",
      status: 429,
    });
    const summary = await h.summary();
    expect(summary.cooldowns.native1api.cooling).toBe(false);

    // The next request skips free during the free-pool pause and goes straight to paid.
    h.calls = [];
    const second = await h.send({ requestedModel: AUTO_MODEL, body: autoBody });
    await second.response.json();
    await second.completion;
    expect(second.response.status).toBe(200);
    expect(h.calls.map((c) => c.body.model)).toEqual(["econ-a"]);
    expect(h.lastEvent().attempts[0]).toMatchObject({
      model: "free/weight-2",
      outcome: "blocked",
      errorCode: "free_limit",
    });
  });
});
