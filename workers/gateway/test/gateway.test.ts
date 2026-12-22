import { describe, expect, it } from "vitest";
import { utcDay } from "@ci/core";

// Tests read arbitrary JSON response bodies; `Json` keeps those assertions short.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
import { ADMIN_TOKEN, completion, errorBody, GatewayHarness, T0, TAIL_TOKEN } from "./harness";

const CHAT = { model: "mid-a", messages: [{ role: "user", content: "hi" }] };

describe("Gateway: liveness, routing shape, and headers", () => {
  it("answers /health and returns JSON errors with x-request-id for unknown routes", async () => {
    const h = await GatewayHarness.create();
    const health = await h.request("/health");
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, service: "gateway" });
    expect(health.headers.get("x-request-id")).toMatch(/^req_/);

    const missing = await h.request("/v1/nope");
    expect(missing.status).toBe(404);
    expect((await errorBody(missing)).error.code).toBe("invalid_request");
    expect(missing.headers.get("x-request-id")).toMatch(/^req_/);
  });

  it("refuses unknown browser origins and answers allowed origins with CORS headers", async () => {
    const h = await GatewayHarness.create();
    const { key } = await h.liveWorkspace();
    h.routeOverride = async (envelope) =>
      Response.json({ ok: true }, { headers: { "x-request-id": envelope.requestId } });

    const evil = await h.request("/v1/chat/completions", {
      token: key.secret,
      body: CHAT,
      headers: { Origin: "https://evil.example" },
    });
    expect(evil.status).toBe(403);
    expect(evil.headers.get("access-control-allow-origin")).toBeNull();
    expect((await errorBody(evil)).error.code).toBe("invalid_request");
    expect(h.routed).toHaveLength(0);

    const preflight = await h.request("/v1/chat/completions", {
      method: "OPTIONS",
      headers: { Origin: "https://app.costimplodeai.com", "Access-Control-Request-Method": "POST" },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("https://app.costimplodeai.com");

    const allowed = await h.request("/v1/chat/completions", {
      token: key.secret,
      body: CHAT,
      headers: { Origin: "https://app.costimplodeai.com" },
    });
    expect(allowed.status).toBe(200);
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://app.costimplodeai.com");
    expect(allowed.headers.get("access-control-expose-headers")).toContain("x-ci-provider");

    const publicStats = await h.request("/v1/public/stats", {
      headers: { Origin: "https://costimplodeai.com" },
    });
    expect(publicStats.status).toBe(200);
    expect(publicStats.headers.get("access-control-allow-origin")).toBe("https://costimplodeai.com");
    expect(publicStats.headers.get("access-control-allow-origin")).not.toBe("*");
  });
});

describe("Gateway: client auth and launch gate", () => {
  it("rejects missing, malformed, unknown, and revoked client keys with 401 invalid_api_key", async () => {
    const h = await GatewayHarness.create();
    const { workspace, key } = await h.liveWorkspace();

    const attempts: Array<Record<string, string>> = [
      {},
      { Authorization: "Basic abc" },
      { Authorization: "Bearer not-a-ci-key" },
      { Authorization: "Bearer ci_live_does_not_exist_000000" },
    ];
    for (const headers of attempts) {
      const response = await h.request("/v1/chat/completions", { body: CHAT, headers });
      expect(response.status).toBe(401);
      expect((await errorBody(response)).error.code).toBe("invalid_api_key");
      expect(response.headers.get("x-request-id")).toMatch(/^req_/);
    }

    expect(h.routed).toHaveLength(0);

    const revoke = await h.admin(`/admin/workspaces/${workspace.id}/keys/${key.id}/revoke`, {
      method: "POST",
    });
    expect(revoke.status).toBe(200);
    const revoked = await h.chat(key.secret);
    expect(revoked.status).toBe(401);
    expect((await errorBody(revoked)).error.code).toBe("invalid_api_key");
    expect(h.routed).toHaveLength(0);
  });

  it("refuses chat, models, and gateway health in standby and maintenance; public routes still work", async () => {
    const h = await GatewayHarness.create();
    const workspace = await h.createWorkspace("Standby WS");
    const key = await h.createClientKey(workspace.id);
    await h.connectProvider(workspace.id, "native1api");

    const chat = await h.chat(key.secret);
    expect(chat.status).toBe(503);
    expect((await errorBody(chat)).error.code).toBe("gateway_standby");
    expect(h.routed).toHaveLength(0);

    const models = await h.request("/v1/models", { token: key.secret });
    expect(models.status).toBe(503);
    expect((await errorBody(models)).error.code).toBe("gateway_standby");

    const gateways = await h.request("/v1/health/gateways", { token: key.secret });
    expect(gateways.status).toBe(503);

    const publicStats = await h.request("/v1/public/stats");
    expect(publicStats.status).toBe(200);
    expect((await h.json<{ launch_state: string }>(publicStats)).launch_state).toBe("standby");

    await h.setLaunch("maintenance", "Back at 14:00 UTC.");
    const chat2 = await h.chat(key.secret);
    expect(chat2.status).toBe(503);
    expect((await errorBody(chat2)).error).toMatchObject({
      code: "gateway_maintenance",
      message: "Back at 14:00 UTC.",
    });
    const models2 = await h.request("/v1/models", { token: key.secret });
    expect(models2.status).toBe(503);
    expect((await errorBody(models2)).error.code).toBe("gateway_maintenance");
  });

  it("fails closed as standby when the ControlPlane RPC is unavailable", async () => {
    const h = await GatewayHarness.create();
    const { key } = await h.liveWorkspace();
    h.deps.control.getControl = async () => ({
      ok: false,
      error: { code: "internal_error", message: "down", status: 500 },
    });
    const response = await h.chat(key.secret);
    expect(response.status).toBe(503);
    expect((await errorBody(response)).error.code).toBe("gateway_standby");
  });
});

describe("Gateway: chat completions request checks and envelope", () => {
  async function setup() {
    const h = await GatewayHarness.create();
    const { workspace, key } = await h.liveWorkspace();
    const received: import("../src/types").RouteEnvelope[] = [];
    h.routeOverride = async (envelope) => {
      received.push(envelope);
      return Response.json(
        { ok: true, echo: envelope.requestedModel },
        { headers: { "x-request-id": envelope.requestId } },
      );
    };
    return { h, workspace, key, received };
  }

  it("validates JSON, model, messages, and stream, and refuses payloads over 1 MB", async () => {
    const { h, key, received } = await setup();

    const badJson = await h.request("/v1/chat/completions", {
      token: key.secret,
      body: "{not json",
      headers: { "Content-Type": "application/json" },
    });
    expect(badJson.status).toBe(400);
    expect((await errorBody(badJson)).error.code).toBe("invalid_request");

    const arrayBody = await h.request("/v1/chat/completions", {
      token: key.secret,
      body: "[]",
      headers: { "Content-Type": "application/json" },
    });
    expect(arrayBody.status).toBe(400);

    const noModel = await h.chat(key.secret, { messages: [{ role: "user", content: "hi" }] });
    expect(noModel.status).toBe(400);
    expect((await errorBody(noModel)).error).toMatchObject({ code: "invalid_request", param: "model" });

    const noMessages = await h.chat(key.secret, { model: "mid-a", messages: [] });
    expect(noMessages.status).toBe(400);
    expect((await errorBody(noMessages)).error.param).toBe("messages");

    const badStream = await h.chat(key.secret, { ...CHAT, stream: "yes" });
    expect(badStream.status).toBe(400);
    expect((await errorBody(badStream)).error.param).toBe("stream");

    const huge = await h.chat(key.secret, {
      model: "mid-a",
      messages: [{ role: "user", content: "x".repeat(1_100_000) }],
    });
    expect(huge.status).toBe(413);
    expect((await errorBody(huge)).error.code).toBe("payload_too_large");

    expect(received).toHaveLength(0);
  });

  it("returns 501 not_enabled for async-24h and rejects unknown latency tolerance values", async () => {
    const { h, key, received } = await setup();
    const async24 = await h.chat(key.secret, CHAT, { "x-ci-latency-tolerance": "async-24h" });
    expect(async24.status).toBe(501);
    expect((await errorBody(async24)).error.code).toBe("not_enabled");

    const bogus = await h.chat(key.secret, CHAT, { "x-ci-latency-tolerance": "whenever" });
    expect(bogus.status).toBe(400);
    expect((await errorBody(bogus)).error.param).toBe("x-ci-latency-tolerance");
    expect(received).toHaveLength(0);
  });

  it("forwards the full body, bypass flag, stream flag, and identity in the envelope", async () => {
    const { h, workspace, key, received } = await setup();
    const body = {
      model: "mid-b",
      messages: [{ role: "system", content: "be brief" }, { role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }],
      temperature: 0.1,
      top_p: 0.9,
      max_tokens: 128,
      user: "client-ref",
    };
    const response = await h.chat(key.secret, body, {
      "x-ci-cache": "bypass",
      "x-ci-latency-tolerance": "realtime",
    });
    expect(response.status).toBe(200);
    const responseBody = await h.json<{ ok: boolean; echo: string }>(response);
    expect(responseBody).toEqual({ ok: true, echo: "mid-b" });

    expect(received).toHaveLength(1);
    const envelope = received[0]!;
    expect(envelope).toMatchObject({
      workspaceId: workspace.id,
      keyId: key.id,
      plan: "team",
      isPublic: true,
      requestedModel: "mid-b",
      body,
      stream: false,
      cacheBypass: true,
      colo: "DFW",
    });
    expect(envelope.requestId).toMatch(/^req_/);
    expect(response.headers.get("x-request-id")).toBe(envelope.requestId);

    await h.chat(key.secret, { ...body, stream: true });
    expect(received[1]).toMatchObject({ stream: true, cacheBypass: false });
  });

  it("admits requests, updates last_used_at lazily, and blocks plan caps, budget caps, and rate limits before routing", async () => {
    const { h, workspace, key, received } = await setup();

    await h.setBudgets(workspace.id, { dailyCapUsd: 0 });
    const budget = await h.chat(key.secret);
    expect(budget.status).toBe(402);
    expect((await errorBody(budget)).error.code).toBe("budget_exceeded");
    expect(received).toHaveLength(0);
    expect(h.routed).toHaveLength(0);

    await h.setBudgets(workspace.id, { dailyCapUsd: null, monthlyRequestLimit: 1 });
    const first = await h.chat(key.secret);
    expect(first.status).toBe(200);
    await h.settle();
    const second = await h.chat(key.secret);
    expect(second.status).toBe(429);
    expect((await errorBody(second)).error.code).toBe("plan_limit_reached");
    expect(received).toHaveLength(1);

    // The admitted request lazily stamped last_used_at.
    const used = await h.db
      .prepare("SELECT last_used_at FROM api_keys WHERE id = ?")
      .bind(key.id)
      .first<number | null>("last_used_at");
    expect(used).toBe(T0);

    // New workspace with a fresh per-minute counter and a 1 rpm limit.
    h.routeOverride = async (envelope) =>
      Response.json({ ok: true }, { headers: { "x-request-id": envelope.requestId } });
    // New workspace with a fresh per-minute counter and a 1 rpm limit.
    const rateWs = await h.createWorkspace("Rate Limited WS");
    const rateKey = await h.createClientKey(rateWs.id);
    await h.connectProvider(rateWs.id, "native1api");
    await h.setBudgets(rateWs.id, { rpmLimit: 1 });
    expect((await h.chat(rateKey.secret)).status).toBe(200);
    const limited = await h.chat(rateKey.secret);
    expect(limited.status).toBe(429);
    expect((await errorBody(limited)).error.code).toBe("rate_limited");
    const retryAfter = Number(limited.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(60);
  });

  it("returns 503 providers_unavailable when the Router call throws", async () => {
    const { h, key } = await setup();
    h.routeOverride = async () => {
      throw new Error("service binding down");
    };
    const response = await h.chat(key.secret);
    expect(response.status).toBe(503);
    expect((await errorBody(response)).error.code).toBe("providers_unavailable");
  });
});

describe("Gateway: models and gateway health", () => {
  it("lists aetherius/auto first and every allowed model with ci metadata for the effective mode", async () => {
    const h = await GatewayHarness.create();
    const { workspace, key } = await h.liveWorkspace();

    const response = await h.request("/v1/models", { token: key.secret });
    expect(response.status).toBe(200);
    const body = await h.json<{ object: string; data: Array<Json> }>(response);
    expect(body.object).toBe("list");
    expect(body.data[0]!.id).toBe("aetherius/auto");
    expect(body.data[0]!.ci.lanes).toEqual(["primary", "backup"]);
    expect(body.data[0]!.ci.providers).toEqual(["native1api", "cometapi"]);
    expect(body.data[0]!.ci.prices).toBeNull();

    const byId = new Map(body.data.map((item) => [item.id as string, item]));
    const midA = byId.get("mid-a")!;
    expect(midA.owned_by).toBe("native1api");
    expect(midA.ci).toMatchObject({
      lanes: ["primary", "backup"],
      providers: ["native1api", "cometapi"],
      prices: { input_usd_per_mtok: 1, output_usd_per_mtok: 2, cached_input_usd_per_mtok: null },
      context_window: 128_000,
      non_sla: false,
    });
    // Bands over the Native1API catalog: economy = 3 cheapest eligible, balanced = middle
    // half of the 64k+ models (mid-b, top-a), frontier = 2 most expensive 128k+ models.
    expect(midA.ci.tier_band).toEqual(["economy"]);
    expect(byId.get("mid-b")!.ci.tier_band).toEqual(["economy", "balanced"]);
    expect(byId.get("top-b")!.ci.tier_band).toEqual(["frontier"]);
    expect(byId.get("econ-a")!.ci.tier_band).toEqual(["economy"]);
    expect(byId.get("comet-only")!.owned_by).toBe("cometapi");
    expect(byId.get("comet-only")!.ci.lanes).toEqual(["backup"]);
    expect(byId.get("free-one")!).toMatchObject({
      ci: { non_sla: true, tier_band: [], prices: { input_usd_per_mtok: 0, output_usd_per_mtok: 0 } },
    });
    expect(midA.created).toBe(Math.floor(T0 / 1000));

    await h.setMode(workspace.id, "native1api_only");
    const nativeOnly = await h.json<{ data: Array<Json> }>(
      await h.request("/v1/models", { token: key.secret }),
    );
    const nativeIds = nativeOnly.data.map((item) => item.id as string);
    expect(nativeIds).toContain("mid-a");
    expect(nativeIds).not.toContain("comet-only");
    expect(nativeOnly.data[0]!.ci.lanes).toEqual(["primary"]);
    expect(nativeOnly.data.find((item) => item.id === "mid-a")!.ci.lanes).toEqual(["primary"]);

    await h.setMode(workspace.id, "cometapi_only");
    const cometOnly = await h.json<{ data: Array<Json> }>(
      await h.request("/v1/models", { token: key.secret }),
    );
    const cometIds = cometOnly.data.map((item) => item.id as string);
    expect(cometIds).toContain("comet-only");
    expect(cometIds).not.toContain("top-b");
    expect(cometOnly.data.find((item) => item.id === "mid-a")!.ci.lanes).toEqual(["backup"]);
  });

  it("reports launch state, effective mode, key status, model counts, and cooldowns without secrets", async () => {
    const h = await GatewayHarness.create();
    const { workspace, key } = await h.liveWorkspace();
    await h.setMasterMode("force_cometapi_only");

    const response = await h.request("/v1/health/gateways", { token: key.secret });
    expect(response.status).toBe(200);
    const body = await h.json<Json>(response);
    expect(body).toMatchObject({
      launch_state: "live",
      master_mode: "force_cometapi_only",
      workspace_mode: "auto",
      effective_workspace_mode: "auto",
      effective_mode: "cometapi_only",
    });
    expect(body.lanes.native1api).toEqual({
      key_status: "verified",
      models: 6,
      catalog_updated_at: T0,
    });
    expect(body.lanes.cometapi).toEqual({
      key_status: "verified",
      models: 5,
      catalog_updated_at: T0,
    });
    expect(body.cooldowns.native1api).toMatchObject({ cooling: false, failures: 0 });
    const text = JSON.stringify(body);
    expect(text).not.toContain("n1-live-key");
    expect(text).not.toContain("cm-live-key");
    expect(text).not.toContain(key.secret);

    await h.setMasterMode("normal");
    await h.setMode(workspace.id, "auto");
    const remove = await h.admin(`/admin/workspaces/${workspace.id}/providers/cometapi`, {
      method: "DELETE",
    });
    expect(remove.status).toBe(200);
    const narrowed = await h.json<Json>(
      await h.request("/v1/health/gateways", { token: key.secret }),
    );
    expect(narrowed.effective_workspace_mode).toBe("native1api_only");
    expect(narrowed.effective_mode).toBe("native1api_only");
    expect(narrowed.lanes.cometapi.key_status).toBe("missing");
  });
});

describe("Gateway: admin auth and workspace lifecycle", () => {
  it("rejects missing or wrong admin tokens on every /admin route", async () => {
    const h = await GatewayHarness.create();
    for (const response of [
      await h.request("/admin/workspaces"),
      await h.request("/admin/control"),
      await h.request("/admin/health"),
      await h.request("/admin/workspaces", { token: "wrong-token" }),
      await h.request("/admin/workspaces", { token: ADMIN_TOKEN + "x" }),
    ]) {
      expect(response.status).toBe(401);
      expect((await errorBody(response)).error.code).toBe("invalid_api_key");
      expect(response.headers.get("x-request-id")).toMatch(/^req_/);
    }
    const ok = await h.admin("/admin/workspaces");
    expect(ok.status).toBe(200);
  });

  it("creates workspaces, lists them with counts, and returns detail without secrets", async () => {
    const h = await GatewayHarness.create();
    const badName = await h.admin("/admin/workspaces", { body: { name: "" } });
    expect(badName.status).toBe(400);
    expect((await errorBody(badName)).error.param).toBe("name");
    const badPlan = await h.admin("/admin/workspaces", { body: { name: "X", plan: "enterprise" } });
    expect(badPlan.status).toBe(400);
    expect((await errorBody(badPlan)).error.param).toBe("plan");

    const created = await h.admin("/admin/workspaces", { body: { name: "Acme AI", plan: "pro" } });
    expect(created.status).toBe(201);
    const { workspace } = await h.json<{ workspace: Json }>(created);
    expect(workspace.id).toMatch(/^ws_/);
    expect(workspace.slug).toMatch(/^acme-ai-[0-9a-f]{6}$/);
    expect(workspace).toMatchObject({
      name: "Acme AI",
      plan: "pro",
      status: "active",
      public_stats_enabled: true,
      created_at: T0,
    });

    const list = await h.json<{ workspaces: Array<Json> }>(
      await h.admin("/admin/workspaces"),
    );
    expect(list.workspaces).toHaveLength(1);
    expect(list.workspaces[0]).toMatchObject({
      id: workspace.id,
      key_count: 0,
      active_key_count: 0,
      event_count: 0,
      requests: 0,
      cost_usd: 0,
    });

    const detail = await h.admin(`/admin/workspaces/${workspace.id}`);
    expect(detail.status).toBe(200);
    const detailBody = await h.json<Json>(detail);
    expect(detailBody.workspace.id).toBe(workspace.id);
    expect(detailBody.keys).toEqual([]);
    expect(detailBody.providers).toEqual([
      { provider: "native1api", status: "missing", key_hint: null, verified_at: null, last_error: null },
      { provider: "cometapi", status: "missing", key_hint: null, verified_at: null, last_error: null },
    ]);
    expect(detailBody.settings).toEqual({
      mode: "auto",
      daily_cap_usd: null,
      monthly_cap_usd: null,
      rpm_limit: 120,
      monthly_request_limit: null,
      cache_enabled: true,
      semantic_cache_enabled: false,
    });
    expect(detailBody.counters).toMatchObject({
      day: utcDay(T0),
      month: "2026-12",
      day_requests: 0,
      day_spent_usd: 0,
      month_requests: 0,
      month_spent_usd: 0,
    });

    const notFound = await h.admin("/admin/workspaces/ws_unknown");
    expect(notFound.status).toBe(404);
    expect((await errorBody(notFound)).error.message).toBe("Workspace not found.");
  });

  it("creates keys shown once, lists only prefixes, and revokes idempotently", async () => {
    const h = await GatewayHarness.create();
    const workspace = await h.createWorkspace("Keys WS");
    const created = await h.admin(`/admin/workspaces/${workspace.id}/keys`, {
      body: { label: "prod" },
    });
    expect(created.status).toBe(201);
    const body = await h.json<{ key: Json; secret: string }>(created);
    expect(body.secret).toMatch(/^ci_live_[A-Za-z0-9_-]{43}$/);
    expect(body.key).toMatchObject({
      label: "prod",
      prefix: body.secret.slice(0, 12),
      status: "active",
      last_used_at: null,
      revoked_at: null,
    });

    const detail = await h.admin(`/admin/workspaces/${workspace.id}`);
    const detailText = await detail.text();
    expect(detailText).not.toContain(body.secret);
    expect(detailText).not.toContain("key_hash");
    const parsed = JSON.parse(detailText) as { keys: Array<Record<string, unknown>> };
    expect(parsed.keys).toHaveLength(1);
    expect(parsed.keys[0]).toMatchObject({ id: body.key.id, prefix: body.key.prefix, label: "prod" });

    const badLabel = await h.admin(`/admin/workspaces/${workspace.id}/keys`, { body: { label: "" } });
    expect(badLabel.status).toBe(400);
    expect((await errorBody(badLabel)).error.param).toBe("label");

    const defaultKey = await h.admin(`/admin/workspaces/${workspace.id}/keys`, { body: {} });
    expect(defaultKey.status).toBe(201);
    expect((await h.json<{ key: { label: string } }>(defaultKey)).key.label).toBe("Default");

    const revoke = await h.admin(`/admin/workspaces/${workspace.id}/keys/${body.key.id}/revoke`, {
      method: "POST",
    });
    expect(revoke.status).toBe(200);
    const revoked = await h.json<Json>(revoke);
    expect(revoked.revoked).toBe(true);
    expect(revoked.key).toMatchObject({ status: "revoked", revoked_at: T0 });

    const again = await h.admin(`/admin/workspaces/${workspace.id}/keys/${body.key.id}/revoke`, {
      method: "POST",
    });
    expect(again.status).toBe(200);
    expect(await h.json<Json>(again)).toMatchObject({
      revoked: false,
      already_revoked: true,
    });

    const missing = await h.admin(`/admin/workspaces/${workspace.id}/keys/key_missing/revoke`, {
      method: "POST",
    });
    expect(missing.status).toBe(404);

    const auditRows = await h.db
      .prepare("SELECT action, target, actor, detail FROM audit_log ORDER BY ts ASC, rowid ASC")
      .bind()
      .all<{ action: string; target: string; actor: string; detail: string }>();
    expect(auditRows.results.map((r) => r.action)).toEqual([
      "workspace.create",
      "key.create",
      "key.create",
      "key.revoke",
    ]);
    expect(auditRows.results.every((r) => r.actor === "admin")).toBe(true);
    const allText = JSON.stringify(auditRows.results);
    expect(allText).not.toContain(body.secret);
    expect(allText).not.toContain("n1-live-key");
  });

  it("saves, verifies, and removes provider keys through Vault, and never stores or audits the raw key", async () => {
    const h = await GatewayHarness.create();
    const workspace = await h.createWorkspace("Providers WS");
    const id = workspace.id;

    const bad = await h.admin(`/admin/workspaces/${id}/providers/native1api`, {
      method: "PUT",
      body: { api_key: "n1-bad-key-00001111" },
    });
    expect(bad.status).toBe(200);
    const badBody = await h.json<{ provider: Json }>(bad);
    expect(badBody.provider).toMatchObject({
      provider: "native1api",
      status: "failed",
      key_hint: "1111",
      verified_at: null,
      model_count: 0,
    });
    expect(badBody.provider.last_error).toContain("HTTP 401");
    expect(JSON.stringify(badBody)).not.toContain("n1-bad-key-00001111");

    const good = await h.admin(`/admin/workspaces/${id}/providers/cometapi`, {
      method: "PUT",
      body: { api_key: "cm-live-key-5678" },
    });
    expect(good.status).toBe(200);
    expect((await h.json<{ provider: Json }>(good)).provider).toMatchObject({
      provider: "cometapi",
      status: "verified",
      key_hint: "5678",
      verified_at: T0,
      model_count: 5,
      catalog_fetched_at: T0,
    });

    const missingKey = await h.admin(`/admin/workspaces/${id}/providers/cometapi`, {
      method: "PUT",
      body: {},
    });
    expect(missingKey.status).toBe(400);
    expect((await errorBody(missingKey)).error.param).toBe("api_key");
    const badProvider = await h.admin(`/admin/workspaces/${id}/providers/other`, {
      method: "PUT",
      body: { api_key: "x-123456789" },
    });
    expect(badProvider.status).toBe(400);
    expect((await errorBody(badProvider)).error.param).toBe("provider");

    const verify = await h.admin(`/admin/workspaces/${id}/providers/cometapi/verify`, {
      method: "POST",
    });
    expect(verify.status).toBe(200);
    expect((await h.json<{ provider: Json }>(verify)).provider.status).toBe("verified");

    const verifyMissing = await h.admin(`/admin/workspaces/${id}/providers/native1api/verify`, {
      method: "POST",
    });
    // A failed (saved) key can be re-verified; it fails again because the fake provider still rejects it.
    expect(verifyMissing.status).toBe(200);
    expect((await h.json<{ provider: Json }>(verifyMissing)).provider.status).toBe("failed");

    const detail = await h.admin(`/admin/workspaces/${id}`);
    const detailText = await detail.text();
    expect(detailText).not.toContain("cm-live-key-5678");
    expect(detailText).not.toContain("n1-bad-key-00001111");
    const detailBody = JSON.parse(detailText) as { providers: Array<Json> };
    expect(detailBody.providers).toMatchObject([
      { provider: "native1api", status: "failed", key_hint: "1111" },
      { provider: "cometapi", status: "verified", key_hint: "5678" },
    ]);

    // The raw key never appears in D1 at all.
    const credentialRows = await h.db.prepare("SELECT * FROM provider_credentials").bind().all();
    const credentialsText = JSON.stringify(credentialRows.results);
    expect(credentialsText).not.toContain("cm-live-key-5678");
    expect(credentialsText).not.toContain("n1-bad-key-00001111");

    const auditText = JSON.stringify(
      (await h.db.prepare("SELECT * FROM audit_log").bind().all()).results,
    );
    expect(auditText).not.toContain("cm-live-key-5678");
    expect(auditText).not.toContain("n1-bad-key-00001111");
    expect(auditText).toContain("provider.save");
    expect(auditText).toContain("provider.verify");

    const remove = await h.admin(`/admin/workspaces/${id}/providers/cometapi`, { method: "DELETE" });
    expect(remove.status).toBe(200);
    expect(await h.json(remove)).toEqual({ provider: "cometapi", removed: true });
    const removeAgain = await h.admin(`/admin/workspaces/${id}/providers/cometapi`, {
      method: "DELETE",
    });
    expect(await h.json(removeAgain)).toEqual({ provider: "cometapi", removed: false });
    expect(auditText).toContain("provider.save");
  });

  it("updates mode, budgets, cache purge, and the public-stats flag with validation", async () => {
    const h = await GatewayHarness.create();
    const workspace = await h.createWorkspace("Settings WS");
    const other = await h.createWorkspace("Other WS");
    const id = workspace.id;

    const badMode = await h.admin(`/admin/workspaces/${id}/mode`, { body: { mode: "turbo" } });
    expect(badMode.status).toBe(400);
    expect((await errorBody(badMode)).error.param).toBe("mode");

    const mode = await h.admin(`/admin/workspaces/${id}/mode`, { body: { mode: "native1api_only" } });
    expect(mode.status).toBe(200);
    expect((await h.json<{ settings: Record<string, unknown> }>(mode)).settings.mode).toBe("native1api_only");

    const emptyBudgets = await h.admin(`/admin/workspaces/${id}/budgets`, { body: {} });
    expect(emptyBudgets.status).toBe(400);

    const badBudgets = await h.setBudgets(id, { rpmLimit: 0 });
    expect(badBudgets.status).toBe(400);
    expect((await errorBody(badBudgets)).error).toMatchObject({ code: "invalid_request", param: "rpmLimit" });

    const budgets = await h.setBudgets(id, {
      dailyCapUsd: 5,
      monthlyCapUsd: null,
      rpmLimit: 30,
      monthlyRequestLimit: 1000,
      cacheEnabled: false,
      semanticCacheEnabled: false,
    });
    expect(budgets.status).toBe(200);
    expect((await h.json<{ settings: Record<string, unknown> }>(budgets)).settings).toEqual({
      mode: "native1api_only",
      daily_cap_usd: 5,
      monthly_cap_usd: null,
      rpm_limit: 30,
      monthly_request_limit: 1000,
      cache_enabled: false,
      semantic_cache_enabled: false,
    });

    await h.cacheKv.put(`c1:${id}:aaa`, "one");
    await h.cacheKv.put(`c1:${id}:bbb`, "two");
    await h.cacheKv.put(`c1:${other.id}:ccc`, "three");
    await h.cacheKv.put("other:key", "four");
    const purge = await h.admin(`/admin/workspaces/${id}/cache/purge`, { method: "POST" });
    expect(purge.status).toBe(200);
    expect(await h.json(purge)).toEqual({ deleted: 2 });
    expect(await h.cacheKv.get(`c1:${id}:aaa`)).toBeNull();
    expect(await h.cacheKv.get("c1:other".replace("other", other.id) + ":ccc")).toBe("three");
    expect(await h.cacheKv.get("other:key")).toBe("four");

    const badFlag = await h.admin(`/admin/workspaces/${id}/public-stats`, { body: { enabled: "yes" } });
    expect(badFlag.status).toBe(400);
    expect((await errorBody(badFlag)).error.param).toBe("enabled");
    const flag = await h.admin(`/admin/workspaces/${id}/public-stats`, { body: { enabled: false } });
    expect(flag.status).toBe(200);
    expect(await h.json(flag)).toEqual({ workspace: { id, public_stats_enabled: false } });
    const flagDetail = await h.admin(`/admin/workspaces/${id}`);
    expect((await h.json<{ workspace: Record<string, unknown> }>(flagDetail)).workspace.public_stats_enabled).toBe(false);

    const audits = await h.db
      .prepare("SELECT action, target FROM audit_log ORDER BY ts ASC, rowid ASC")
      .bind()
      .all<{ action: string; target: string }>();
    const actions = audits.results.map((r) => r.action);
    expect(actions).toEqual([
      "workspace.create",
      "workspace.create",
      "workspace.mode",
      "workspace.budgets",
      "cache.purge",
      "workspace.public_stats",
    ]);
  });

  it("controls launch state and master mode and reports readiness", async () => {
    const h = await GatewayHarness.create();

    const control0 = await h.json<{ control: Record<string, unknown> }>(await h.admin("/admin/control"));
    expect(control0.control).toEqual({
      launch_state: "standby",
      master_mode: "normal",
      maintenance_message: "",
      updated_at: null,
      updated_by: null,
    });

    const badLaunch = await h.admin("/admin/control/launch", { body: { state: "launching" } });
    expect(badLaunch.status).toBe(400);
    expect((await errorBody(badLaunch)).error.param).toBe("state");

    const live = await h.admin("/admin/control/launch", { body: { state: "live" } });
    expect(live.status).toBe(200);
    expect((await h.json<{ control: Record<string, unknown> }>(live)).control).toMatchObject({
      launch_state: "live",
      updated_by: "admin",
      updated_at: T0,
    });

    const maintenance = await h.admin("/admin/control/launch", {
      body: { state: "maintenance", message: "Back at 14:00 UTC." },
    });
    expect((await h.json<{ control: Record<string, unknown> }>(maintenance)).control).toMatchObject({
      launch_state: "maintenance",
      maintenance_message: "Back at 14:00 UTC.",
    });
    const standby = await h.admin("/admin/control/launch", { body: { launchState: "standby" } });
    expect((await h.json<{ control: Record<string, unknown> }>(standby)).control).toMatchObject({
      launch_state: "standby",
      maintenance_message: "",
    });

    const badMaster = await h.admin("/admin/control/master-mode", { body: { master_mode: "force_all" } });
    expect(badMaster.status).toBe(400);
    const master = await h.admin("/admin/control/master-mode", {
      body: { master_mode: "force_native1api_only" },
    });
    expect(master.status).toBe(200);
    expect((await h.json<{ control: Record<string, unknown> }>(master)).control.master_mode).toBe(
      "force_native1api_only",
    );

    const display = await h.configKv.get<Record<string, unknown>>("control", "json");
    expect(display).toMatchObject({ launch_state: "standby", master_mode: "force_native1api_only" });

    // Control changes were audited by the ControlPlane itself.
    const audits = await h.db
      .prepare("SELECT action, actor FROM audit_log ORDER BY ts ASC, rowid ASC")
      .bind()
      .all<{ action: string; actor: string }>();
    expect(audits.results.map((r) => r.action)).toEqual([
      "control.launch",
      "control.launch",
      "control.launch",
      "control.master_mode",
    ]);
    expect(audits.results.every((r) => r.actor === "admin")).toBe(true);

    // Reset to Live, then check readiness before any catalog is loaded.
    await h.setLaunch("live");
    await h.setMasterMode("normal");
    const health0 = await h.json<Json>(await h.admin("/admin/health"));
    expect(health0).toMatchObject({
      ok: true,
      launch_state: "live",
      d1: "ok",
      kv: "ok",
      control: "ok",
      router: "ok",
      tail_token_set: true,
      admin_token_set: true,
      catalogs: {
        native1api: { loaded: false, models: 0, fetched_at: null },
        cometapi: { loaded: false, models: 0, fetched_at: null },
      },
    });

    const workspace = await h.createWorkspace("Health WS");
    await h.connectProvider(workspace.id, "native1api");
    await h.connectProvider(workspace.id, "cometapi");
    const health1 = await h.json<Json>(await h.admin("/admin/health"));
    expect(health1.catalogs).toEqual({
      native1api: { loaded: true, models: 6, fetched_at: T0 },
      cometapi: { loaded: true, models: 5, fetched_at: T0 },
    });

    h.routerHealthResult = false;
    const health2 = await h.json<Json>(await h.admin("/admin/health"));
    expect(health2.router).toBe("error");
    expect(health2.ok).toBe(false);
  });
});

describe("Gateway: public stats, feed, and health", () => {
  async function seeded() {
    const h = await GatewayHarness.create();
    const insert = (day: string, values: number[]) =>
      h.db
        .prepare(
          `INSERT INTO rollups_daily
             (day, scope, workspace_id, requests, ok, failed, failovers, prompt_tokens,
              completion_tokens, reasoning_tokens, cost_usd, baseline_usd, saved_usd,
              cache_hits_l1, cache_hits_l2, cache_hits_l3)
           VALUES (?, 'global', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(day, ...values)
        .run();
    await insert("2026-12-22", [2, 2, 0, 0, 2000, 1000, 0, 0.004, 0.09, 0.086, 0, 0, 0]);
    await insert("2026-12-20", [1, 1, 0, 1, 100, 50, 0, 0.01, 0.02, 0.01, 1, 0, 0]);
    await insert("2026-12-01", [1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    await insert("2026-10-01", [1, 1, 0, 0, 10, 5, 0, 0.001, 0.002, 0.001, 0, 0, 0]);
    // A workspace-scoped row must never leak into the global windows.
    await h.db
      .prepare(
        `INSERT INTO rollups_daily (day, scope, workspace_id, requests, cost_usd, saved_usd)
         VALUES ('2026-12-22', 'workspace', 'ws_private', 99, 5, 5)`,
      )
      .bind()
      .run();
    await h.db
      .prepare(
        `INSERT INTO public_stats
           (id, best_saved_usd, best_saved_pct, best_request_id, worst_saved_usd, worst_saved_pct, worst_request_id, updated_at)
         VALUES (1, 0.086, 95.56, 'req_best', -0.01, -50, 'req_worst', 1000)`,
      )
      .bind()
      .run();
    return h;
  }

  it("serves real public totals for today, 7d, 30d, and all time with best and worst single-request savings", async () => {
    const h = await seeded();
    const response = await h.request("/v1/public/stats");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=15, s-maxage=15");
    expect(response.headers.get("x-request-id")).toMatch(/^req_/);
    const body = await h.json<Json>(response);

    expect(body.launch_state).toBe("standby");
    expect(body.generated_at).toBe(T0);
    expect(body.windows.today).toMatchObject({
      requests: 2,
      ok: 2,
      failed: 0,
      failovers: 0,
      tokens: { prompt: 2000, completion: 1000, reasoning: 0, total: 3000 },
      cost_usd: 0.004,
      baseline_usd: 0.09,
      saved_usd: 0.086,
      avg_saved_pct: 95.56,
      cache_hits: { l1: 0, l2: 0, l3: 0 },
    });
    expect(body.windows["7d"]).toMatchObject({
      requests: 3,
      saved_usd: 0.096,
      baseline_usd: 0.11,
      avg_saved_pct: 87.27,
      failovers: 1,
      cache_hits: { l1: 1, l2: 0, l3: 0 },
    });
    expect(body.windows["30d"]).toMatchObject({
      requests: 4,
      ok: 3,
      failed: 1,
      cost_usd: 0.014,
      saved_usd: 0.096,
      baseline_usd: 0.11,
    });
    expect(body.windows.all_time).toMatchObject({
      requests: 5,
      ok: 4,
      failed: 1,
      tokens: { prompt: 2110, completion: 1055, reasoning: 0, total: 3165 },
      cost_usd: 0.015,
      baseline_usd: 0.112,
      saved_usd: 0.097,
    });
    expect(body.best).toEqual({ saved_usd: 0.086, saved_pct: 95.56 });
    expect(body.worst).toEqual({ saved_usd: -0.01, saved_pct: -50 });
    expect(body.updated_at).toBe(1000);
    // Public ids are never exposed.
    expect(JSON.stringify(body)).not.toContain("req_best");
    expect(JSON.stringify(body)).not.toContain("req_worst");
    expect(JSON.stringify(body)).not.toContain("ws_private");
  });

  it("returns empty zero windows and null best/worst before the first public request", async () => {
    const h = await GatewayHarness.create();
    const body = await h.json<Json>(await h.request("/v1/public/stats"));
    expect(body.windows.today).toMatchObject({ requests: 0, cost_usd: 0, saved_usd: 0, avg_saved_pct: 0 });
    expect(body.windows["7d"].requests).toBe(0);
    expect(body.best).toBeNull();
    expect(body.worst).toBeNull();
    expect(body.updated_at).toBeNull();
  });

  it("serves the last 25 public finished requests with no names, prompts, or ids", async () => {
    const h = await GatewayHarness.create();
    const insert = (index: number, isPublic: number, finalModel: string | null) =>
      h.db
        .prepare(
          `INSERT INTO request_events
             (id, request_id, workspace_id, ts, requested_model, tier, final_provider, final_model,
              lane, outcome, status_code, prompt_tokens, completion_tokens, reasoning_tokens,
              cost_usd, baseline_usd, saved_usd, latency_ms, attempts, failover, cache_tier,
              cache_hit, is_public, colo)
           VALUES (?, ?, 'ws_secret', ?, 'aetherius/auto', 'economy', ?, ?, 'primary', 'ok', 200, 100, 50, 0, 0.0002, 0.005, 0.0048, 42, '[]', 0, ?, ?, ?, 'DFW')`,
        )
        .bind(
          `evt_${index}`,
          `req_secret_${index}`,
          T0 + index * 1000,
          finalModel === null ? null : "native1api",
          finalModel,
          index % 2,
          index % 2,
          isPublic,
        )
        .run();
    for (let index = 0; index < 30; index++) await insert(index, 1, "econ-a");
    await insert(99, 0, "econ-a"); // private workspace event
    await insert(98, 1, null); // unfinished event without a final model

    const response = await h.request("/v1/public/feed");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=10, s-maxage=10");
    const body = await h.json<{ generated_at: number; items: Array<Json> }>(response);
    expect(body.generated_at).toBe(T0);
    expect(body.items).toHaveLength(25);
    expect(body.items[0]!.ts).toBe(T0 + 29_000);
    expect(body.items[24]!.ts).toBe(T0 + 5_000);
    expect(body.items[0]).toEqual({
      ts: T0 + 29_000,
      tier: "economy",
      model: "econ-a",
      lane: "primary",
      outcome: "ok",
      tokens: { prompt: 100, completion: 50, reasoning: 0, total: 150 },
      cost_usd: 0.0002,
      baseline_usd: 0.005,
      saved_usd: 0.0048,
      saved_pct: 96,
      latency_ms: 42,
      cache_tier: 1,
      cache_hit: true,
      failover: false,
    });
    const text = JSON.stringify(body);
    expect(text).not.toContain("req_secret");
    expect(text).not.toContain("evt_");
    expect(text).not.toContain("ws_secret");
    expect(text).not.toContain("aetherius/auto");
  });

  it("serves public lane health with catalog counts and no workspace data", async () => {
    const h = await GatewayHarness.create();
    const before = await h.json<Json>(await h.request("/v1/public/health"));
    expect(before).toMatchObject({
      launch_state: "standby",
      lanes: {
        native1api: { available: false, models: 0, catalog_updated_at: null },
        cometapi: { available: false, models: 0, catalog_updated_at: null },
      },
    });

    const workspace = await h.createWorkspace("Health WS");
    await h.connectProvider(workspace.id, "native1api");
    await h.connectProvider(workspace.id, "cometapi");
    const after = await h.request("/v1/public/health");
    expect(after.status).toBe(200);
    expect(after.headers.get("cache-control")).toBe("public, max-age=10, s-maxage=10");
    const body = await h.json<Json>(after);
    expect(body.lanes).toEqual({
      native1api: { available: true, models: 6, catalog_updated_at: T0 },
      cometapi: { available: true, models: 5, catalog_updated_at: T0 },
    });
    expect(JSON.stringify(body)).not.toContain(workspace.id);
  });
});

describe("Gateway: internal Tail ingest", () => {
  const batch = {
    v: 1,
    batchId: "batch-01",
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
        logs: ["Authorization: Bearer sk-abcdef1234567890", "client key ci_live_abcdefghijklmnopqrstuv"],
        exceptions: [],
      },
    ],
  };

  it("rejects missing or wrong tail tokens and forwards valid batches to Async/R2 with redaction", async () => {
    const h = await GatewayHarness.create();

    const badTokens: Array<Record<string, string>> = [
      {},
      { "x-ci-tail-token": "wrong" },
      { "x-ci-tail-token": TAIL_TOKEN + "x" },
    ];
    for (const headers of badTokens) {
      const response = await h.request("/__internal/ingest", { body: batch, headers });
      expect(response.status).toBe(401);
      expect((await errorBody(response)).error.code).toBe("invalid_api_key");
      expect(h.logs.keys).toHaveLength(0);
    }

    const invalidJson = await h.request("/__internal/ingest", {
      body: "{oops",
      headers: { "x-ci-tail-token": TAIL_TOKEN, "Content-Type": "application/json" },
    });
    expect(invalidJson.status).toBe(400);

    const ok = await h.request("/__internal/ingest", {
      body: batch,
      headers: { "x-ci-tail-token": TAIL_TOKEN },
    });
    expect(ok.status).toBe(200);
    const body = await h.json<{ ok: boolean; stored: number; key: string }>(ok);
    expect(body.ok).toBe(true);
    expect(body.stored).toBe(1);
    expect(body.key).toBe(`logs/2026/12/22/${T0}-batch-01.jsonl`);
    expect(ok.headers.get("x-request-id")).toMatch(/^req_/);
    expect(h.logs.keys).toEqual([body.key]);

    const stored = await h.logs.get(body.key);
    const text = await stored!.text();
    expect(text).not.toContain("sk-abcdef1234567890");
    expect(text).not.toContain("ci_live_abcdefghijklmnopqrstuv");
    expect(text).toContain("Bearer [REDACTED]");
    expect(text).toContain("ci_live_[REDACTED]");
    expect(text).toContain("ci-primary-gateway");
    expect(text).toContain("/v1/chat/completions");

    const badBatch = await h.request("/__internal/ingest", {
      body: { v: 1, batchId: "bad id!", records: [] },
      headers: { "x-ci-tail-token": TAIL_TOKEN },
    });
    expect(badBatch.status).toBe(400);
    expect((await errorBody(badBatch)).error.code).toBe("invalid_request");
  });
});

describe("Gateway: usage command", () => {
  it("reports counters, cooldowns, and recent redacted events for a workspace", async () => {
    const h = await GatewayHarness.create();
    const { workspace, key } = await h.liveWorkspace();
    h.providerHandlers.native1api = () => completion();
    const first = await h.chat(key.secret);
    await first.json();
    await h.settle();
    await h.flushEvents();

    const response = await h.admin(`/admin/workspaces/${workspace.id}/usage`);
    expect(response.status).toBe(200);
    const body = await h.json<Json>(response);
    expect(body.workspace_id).toBe(workspace.id);
    expect(body.counters).toMatchObject({
      day: utcDay(T0),
      month: "2026-12",
      day_requests: 1,
      day_spent_usd: 0.002,
      month_requests: 1,
      month_spent_usd: 0.002,
    });
    expect(body.cooldowns.native1api).toMatchObject({ cooling: false, failures: 0, cooldown_until: null });
    expect(body.recent_events).toHaveLength(1);
    expect(body.recent_events[0]).toMatchObject({
      requested_model: "mid-a",
      final_model: "mid-a",
      final_provider: "native1api",
      lane: "primary",
      outcome: "ok",
      status_code: 200,
      cost_usd: 0.002,
      failover: false,
      cache_hit: false,
    });
    const text = JSON.stringify(body);
    expect(text).not.toContain(key.secret);
    expect(text).not.toContain("n1-live-key");
    expect(text).not.toContain("Hello from the gateway");
  });

  it("returns 404 for usage of an unknown workspace", async () => {
    const h = await GatewayHarness.create();
    const response = await h.admin("/admin/workspaces/ws_missing/usage");
    expect(response.status).toBe(404);
  });
});

