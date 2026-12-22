#!/usr/bin/env node
// CostImplodeAI smoke checks.
// Usage: SMOKE_ADMIN_TOKEN=... node scripts/smoke.mjs --base-url https://host --stage 3a
// Reads the operator token from SMOKE_ADMIN_TOKEN. Never prints tokens or client keys.

const args = process.argv.slice(2);

function flag(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const baseUrl = flag("base-url", "").replace(/\/+$/, "");
const stage = flag("stage", "3a");
const adminToken = process.env.SMOKE_ADMIN_TOKEN ?? "";

if (!baseUrl || !adminToken) {
  console.error(
    "Usage: SMOKE_ADMIN_TOKEN=... node scripts/smoke.mjs --base-url https://host --stage 3a",
  );
  process.exit(2);
}
if (stage !== "3a") {
  console.error(`Unsupported stage for now: ${stage}`);
  process.exit(2);
}

const results = [];
let failures = 0;
const secrets = [adminToken];

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function redact(text) {
  let out = String(text);
  for (const secret of secrets) {
    if (secret) out = out.split(secret).join("[REDACTED]");
  }
  return out
    .replace(/ci_live_[A-Za-z0-9_-]+/g, "ci_live_[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .slice(0, 400);
}

function check(name, pass, detail = "") {
  results.push({ name, pass });
  if (pass) {
    console.log(`PASS  ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${name}${detail ? ` - ${redact(detail)}` : ""}`);
  }
}

async function call(method, path, options = {}) {
  const headers = { ...(options.headers ?? {}) };
  if (options.auth === "admin") headers.Authorization = `Bearer ${adminToken}`;
  if (typeof options.token === "string") headers.Authorization = `Bearer ${options.token}`;
  let body;
  if (options.body !== undefined) {
    body = JSON.stringify(options.body);
    headers["Content-Type"] = "application/json";
  }
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Non-JSON response.
  }
  return { status: response.status, headers: response.headers, json, text };
}

function errCode(res) {
  return isRecord(res.json) && isRecord(res.json.error) ? res.json.error.code : null;
}

function finish() {
  const passed = results.filter((result) => result.pass).length;
  console.log(`\n3A smoke: ${passed} passed, ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

async function run() {
  // Liveness.
  const health = await call("GET", "/health");
  check(
    "/health returns 200 ok with a request id",
    health.status === 200 &&
      health.json?.ok === true &&
      health.json?.service === "gateway" &&
      health.headers.has("x-request-id"),
    `status ${health.status}`,
  );

  // Admin auth.
  const noAuth = await call("GET", "/admin/health");
  check(
    "admin rejects a missing token (401 invalid_api_key)",
    noAuth.status === 401 && errCode(noAuth) === "invalid_api_key",
    `status ${noAuth.status} code ${errCode(noAuth)}`,
  );
  const wrongAuth = await call("GET", "/admin/health", { token: "not-the-admin-token" });
  check(
    "admin rejects a wrong token (401 invalid_api_key)",
    wrongAuth.status === 401 && errCode(wrongAuth) === "invalid_api_key",
    `status ${wrongAuth.status} code ${errCode(wrongAuth)}`,
  );

  // Admin health.
  const adminHealth = await call("GET", "/admin/health", { auth: "admin" });
  const ah = isRecord(adminHealth.json) ? adminHealth.json : {};
  check(
    "admin health passes",
    adminHealth.status === 200 && ah.ok === true,
    `status ${adminHealth.status} body ${adminHealth.text}`,
  );
  check(
    "admin health: d1, kv, control, and router are ok",
    ah.d1 === "ok" && ah.kv === "ok" && ah.control === "ok" && ah.router === "ok",
    `d1=${ah.d1} kv=${ah.kv} control=${ah.control} router=${ah.router}`,
  );
  check(
    "admin health: tokens are set, launch is Standby, catalogs are empty",
    ah.tail_token_set === true &&
      ah.admin_token_set === true &&
      ah.launch_state === "standby" &&
      ah.catalogs?.native1api?.loaded === false &&
      ah.catalogs?.cometapi?.loaded === false,
    `tail_token_set=${ah.tail_token_set} admin_token_set=${ah.admin_token_set} launch=${ah.launch_state} catalogs=${JSON.stringify(ah.catalogs)}`,
  );

  const control = await call("GET", "/admin/control", { auth: "admin" });
  check(
    "control starts in Standby with Normal master mode",
    control.status === 200 &&
      control.json?.control?.launch_state === "standby" &&
      control.json?.control?.master_mode === "normal",
    `status ${control.status} body ${control.text}`,
  );

  // Workspace and key creation (reuse the "smoke" workspace when it exists).
  const list = await call("GET", "/admin/workspaces", { auth: "admin" });
  const workspaces =
    isRecord(list.json) && Array.isArray(list.json.workspaces) ? list.json.workspaces : [];
  check(
    "workspace list works",
    list.status === 200 && Array.isArray(workspaces),
    `status ${list.status}`,
  );
  let workspace = workspaces.find(
    (item) => isRecord(item) && item.name === "smoke" && item.status === "active",
  );
  if (workspace) {
    check("reuse smoke workspace", true);
  } else {
    const created = await call("POST", "/admin/workspaces", {
      auth: "admin",
      body: { name: "smoke", plan: "free" },
    });
    workspace = isRecord(created.json) ? created.json.workspace : null;
    check(
      "create smoke workspace",
      created.status === 201 &&
        isRecord(workspace) &&
        typeof workspace.id === "string" &&
        workspace.id.startsWith("ws_"),
      `status ${created.status} body ${created.text}`,
    );
  }
  if (!isRecord(workspace) || typeof workspace.id !== "string") {
    finish();
    return;
  }
  const workspaceId = workspace.id;

  const publicStats = await call("POST", `/admin/workspaces/${workspaceId}/public-stats`, {
    auth: "admin",
    body: { enabled: false },
  });
  check(
    "smoke workspace is excluded from public stats",
    publicStats.status === 200 && publicStats.json?.workspace?.public_stats_enabled === false,
    `status ${publicStats.status} body ${publicStats.text}`,
  );

  const keyRes = await call("POST", `/admin/workspaces/${workspaceId}/keys`, {
    auth: "admin",
    body: { label: `smoke-3a-${Date.now()}` },
  });
  const clientKey =
    isRecord(keyRes.json) && typeof keyRes.json.secret === "string" ? keyRes.json.secret : "";
  if (clientKey) secrets.push(clientKey);
  check(
    "create client key",
    keyRes.status === 201 && clientKey.startsWith("ci_live_") && isRecord(keyRes.json?.key),
    `status ${keyRes.status} body ${keyRes.text}`,
  );
  if (!clientKey) {
    finish();
    return;
  }

  // Provider-key save path with a fake key: saved encrypted, verification fails.
  const fakeKey = `smoke-fake-native1api-key-${Date.now()}`;
  const save = await call("PUT", `/admin/workspaces/${workspaceId}/providers/native1api`, {
    auth: "admin",
    body: { api_key: fakeKey },
  });
  const provider = isRecord(save.json) ? save.json.provider : null;
  check(
    "fake provider key is saved but not verified",
    save.status === 200 &&
      isRecord(provider) &&
      provider.status === "failed" &&
      typeof provider.last_error === "string" &&
      provider.last_error.length > 0 &&
      provider.model_count === 0,
    `status ${save.status} body ${save.text}`,
  );
  check(
    "fake provider key is not echoed in the response",
    !save.text.includes(fakeKey) && !save.text.includes(fakeKey.slice(-12)),
    "response contains the fake key",
  );

  const detail = await call("GET", `/admin/workspaces/${workspaceId}`, { auth: "admin" });
  const providers =
    isRecord(detail.json) && Array.isArray(detail.json.providers) ? detail.json.providers : [];
  const nativeStatus = providers.find(
    (item) => isRecord(item) && item.provider === "native1api",
  );
  const cometStatus = providers.find(
    (item) => isRecord(item) && item.provider === "cometapi",
  );
  check(
    "workspace detail shows a failed Native1API key and a missing CometAPI key",
    detail.status === 200 &&
      nativeStatus?.status === "failed" &&
      cometStatus?.status === "missing",
    `status ${detail.status} native=${nativeStatus?.status} comet=${cometStatus?.status}`,
  );

  // Standby refusal and key auth.
  const chat = await call("POST", "/v1/chat/completions", {
    token: clientKey,
    body: {
      model: "aetherius/auto",
      messages: [{ role: "user", content: "smoke" }],
    },
  });
  check(
    "chat is refused in Standby (503 gateway_standby)",
    chat.status === 503 && errCode(chat) === "gateway_standby",
    `status ${chat.status} code ${errCode(chat)}`,
  );
  const models = await call("GET", "/v1/models", { token: clientKey });
  check(
    "models is refused in Standby (503 gateway_standby)",
    models.status === 503 && errCode(models) === "gateway_standby",
    `status ${models.status} code ${errCode(models)}`,
  );
  const gateways = await call("GET", "/v1/health/gateways", { token: clientKey });
  check(
    "gateway health is refused in Standby (503 gateway_standby)",
    gateways.status === 503 && errCode(gateways) === "gateway_standby",
    `status ${gateways.status} code ${errCode(gateways)}`,
  );
  const badKey = await call("POST", "/v1/chat/completions", {
    token: "ci_live_this-key-is-not-real",
    body: {
      model: "aetherius/auto",
      messages: [{ role: "user", content: "smoke" }],
    },
  });
  check(
    "unknown client key is rejected (401 invalid_api_key)",
    badKey.status === 401 && errCode(badKey) === "invalid_api_key",
    `status ${badKey.status} code ${errCode(badKey)}`,
  );

  // Public routes.
  const stats = await call("GET", "/v1/public/stats");
  const statsJson = isRecord(stats.json) ? stats.json : {};
  const windowNames = ["today", "7d", "30d", "all_time"];
  const windowsOk =
    isRecord(statsJson.windows) &&
    windowNames.every((name) => {
      const window = statsJson.windows[name];
      return (
        isRecord(window) &&
        typeof window.requests === "number" &&
        typeof window.ok === "number" &&
        typeof window.failed === "number" &&
        typeof window.tokens?.total === "number" &&
        typeof window.cost_usd === "number" &&
        typeof window.baseline_usd === "number" &&
        typeof window.saved_usd === "number" &&
        typeof window.avg_saved_pct === "number" &&
        isRecord(window.cache_hits)
      );
    });
  check(
    "public stats has the expected shape",
    stats.status === 200 &&
      statsJson.launch_state === "standby" &&
      typeof statsJson.generated_at === "number" &&
      windowsOk &&
      (statsJson.best === null || isRecord(statsJson.best)) &&
      (statsJson.worst === null || isRecord(statsJson.worst)) &&
      "updated_at" in statsJson,
    `status ${stats.status} body ${stats.text}`,
  );
  check(
    "public stats is publicly cacheable",
    (stats.headers.get("cache-control") ?? "").includes("public"),
    `cache-control ${stats.headers.get("cache-control")}`,
  );
  const feed = await call("GET", "/v1/public/feed");
  check(
    "public feed returns an items array",
    feed.status === 200 && isRecord(feed.json) && Array.isArray(feed.json.items),
    `status ${feed.status}`,
  );
  const publicHealth = await call("GET", "/v1/public/health");
  check(
    "public health shows both lanes empty",
    publicHealth.status === 200 &&
      publicHealth.json?.launch_state === "standby" &&
      publicHealth.json?.lanes?.native1api?.available === false &&
      publicHealth.json?.lanes?.cometapi?.available === false,
    `status ${publicHealth.status} body ${publicHealth.text}`,
  );

  // CORS allowlist.
  const allowed = await call("OPTIONS", "/v1/public/stats", {
    headers: {
      Origin: "https://app.costimplodeai.com",
      "Access-Control-Request-Method": "GET",
    },
  });
  check(
    "allowed origin gets a CORS preflight (204)",
    allowed.status === 204 &&
      allowed.headers.get("access-control-allow-origin") === "https://app.costimplodeai.com",
    `status ${allowed.status}`,
  );
  const blocked = await call("GET", "/v1/public/stats", {
    headers: { Origin: "https://example.invalid" },
  });
  check(
    "other browser origins are refused (403, no CORS header)",
    blocked.status === 403 &&
      errCode(blocked) === "invalid_request" &&
      !blocked.headers.has("access-control-allow-origin"),
    `status ${blocked.status}`,
  );

  // Internal ingest is protected.
  const ingest = await call("POST", "/__internal/ingest", {
    body: { v: 1, batchId: "smoke", records: [] },
  });
  check(
    "internal ingest rejects a missing token (401 invalid_api_key)",
    ingest.status === 401 && errCode(ingest) === "invalid_api_key",
    `status ${ingest.status} code ${errCode(ingest)}`,
  );

  finish();
}

run().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
