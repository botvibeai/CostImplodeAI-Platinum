#!/usr/bin/env node
// CostImplodeAI smoke checks.
// Usage:
//   SMOKE_ADMIN_TOKEN=... node scripts/smoke.mjs --base-url https://host --stage 3a
//   SMOKE_ADMIN_TOKEN=... node scripts/smoke.mjs --base-url https://host --stage 3b
//   SMOKE_ADMIN_TOKEN=... node scripts/smoke.mjs --base-url https://host --stage 3b --lane cometapi
//   (stage 3b reads NATIVE1API_KEY/COMETAPI_KEY, or NATIVE1API_API_KEY/COMETAPI_API_KEY,
//    from the environment; --lane cometapi needs only the CometAPI key)
//
// 3A = Standby smoke (no provider keys needed).
// 3B = Live smoke (both provider keys saved; makes a few small live requests).
// 3B --lane cometapi = Live smoke for a CometAPI-only start (only the CometAPI key).
// Reads secrets from environment variables only. Never prints tokens, provider
// keys, or client keys.

const args = process.argv.slice(2);

function flag(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const baseUrl = flag("base-url", "").replace(/\/+$/, "");
const stage = flag("stage", "3a");
const lane = flag("lane", "auto");
const adminToken = process.env.SMOKE_ADMIN_TOKEN ?? "";
const nativeKey = process.env.NATIVE1API_KEY || process.env.NATIVE1API_API_KEY || "";
const cometKey = process.env.COMETAPI_KEY || process.env.COMETAPI_API_KEY || "";

function usage() {
  console.error(
    "Usage: SMOKE_ADMIN_TOKEN=... node scripts/smoke.mjs --base-url https://host --stage 3a|3b [--lane auto|cometapi]",
  );
  console.error(
    "Stage 3b needs both provider keys in the environment (NATIVE1API_KEY/COMETAPI_KEY or NATIVE1API_API_KEY/COMETAPI_API_KEY; never as flags). --lane cometapi needs only the CometAPI key.",
  );
}

if (!baseUrl || !adminToken) {
  usage();
  process.exit(2);
}
if (stage !== "3a" && stage !== "3b") {
  console.error(`Unsupported stage: ${stage}. Use 3a or 3b.`);
  process.exit(2);
}
if (lane !== "auto" && lane !== "cometapi") {
  console.error(`Unsupported lane: ${lane}. Use auto or cometapi.`);
  process.exit(2);
}
if (stage === "3b" && (lane === "cometapi" ? !cometKey : !nativeKey || !cometKey)) {
  console.error(
    lane === "cometapi"
      ? "Stage 3b --lane cometapi needs the CometAPI key in the environment: COMETAPI_KEY (or COMETAPI_API_KEY)."
      : "Stage 3b needs both provider keys in the environment: NATIVE1API_KEY (or NATIVE1API_API_KEY) and COMETAPI_KEY (or COMETAPI_API_KEY).",
  );
  console.error(
    "Save the keys in Settings -> Project settings -> Secrets, then run again. Never pass keys as flags.",
  );
  process.exit(2);
}

const results = [];
let failures = 0;
const secrets = [adminToken];
if (stage === "3b") secrets.push(nativeKey, cometKey);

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
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "sk-[REDACTED]")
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function statsWindowsOk(json) {
  const windows = isRecord(json) && isRecord(json.windows) ? json.windows : null;
  if (!windows) return false;
  const windowNames = ["today", "7d", "30d", "all_time"];
  return windowNames.every((name) => {
    const window = windows[name];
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
}

function contentOf(res) {
  const choices = isRecord(res.json) && Array.isArray(res.json.choices) ? res.json.choices : [];
  const first = choices[0];
  const message = isRecord(first) && isRecord(first.message) ? first.message : null;
  return message && typeof message.content === "string" ? message.content : "";
}

function finish() {
  const passed = results.filter((result) => result.pass).length;
  const label = stage === "3b" ? "3B" : "3A";
  console.log(`\n${label} smoke: ${passed} passed, ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

async function ensureSmokeWorkspace() {
  const list = await call("GET", "/admin/workspaces", { auth: "admin" });
  const workspaces =
    isRecord(list.json) && Array.isArray(list.json.workspaces) ? list.json.workspaces : [];
  check("workspace list works", list.status === 200, `status ${list.status}`);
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
  return isRecord(workspace) && typeof workspace.id === "string" ? workspace : null;
}

// ---------------------------------------------------------------------------
// 3A - Standby smoke (no provider keys).
// ---------------------------------------------------------------------------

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
  const workspace = await ensureSmokeWorkspace();
  if (!workspace) {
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
  check(
    "public stats has the expected shape",
    stats.status === 200 &&
      statsJson.launch_state === "standby" &&
      typeof statsJson.generated_at === "number" &&
      statsWindowsOk(statsJson) &&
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

// ---------------------------------------------------------------------------
// 3B - Live smoke. Needs NATIVE1API_KEY and COMETAPI_KEY in the environment.
// Uses the separate "smoke" workspace (public_stats_enabled = 0). Always
// restores the launch state and workspace mode it found before the run.
// ---------------------------------------------------------------------------

async function run3b() {
  const cometOnly = lane === "cometapi";
  // Liveness and control preflight.
  const health = await call("GET", "/health");
  check(
    "/health returns 200 ok with a request id",
    health.status === 200 &&
      health.json?.ok === true &&
      health.json?.service === "gateway" &&
      health.headers.has("x-request-id"),
    `status ${health.status}`,
  );

  const control0 = await call("GET", "/admin/control", { auth: "admin" });
  const initialControl =
    isRecord(control0.json) && isRecord(control0.json.control) ? control0.json.control : null;
  const initialLaunch =
    typeof initialControl?.launch_state === "string" ? initialControl.launch_state : "";
  const allowedMaster = cometOnly ? ["normal", "force_cometapi_only"] : ["normal"];
  const controlOk =
    control0.status === 200 &&
    initialControl !== null &&
    allowedMaster.includes(initialControl.master_mode) &&
    (initialLaunch === "standby" || initialLaunch === "live");
  check(
    `admin control is readable: master mode ${cometOnly ? "normal or force_cometapi_only" : "normal"}, launch is standby or live`,
    controlOk,
    `status ${control0.status} control ${JSON.stringify(initialControl)}`,
  );
  if (!controlOk) {
    finish();
    return;
  }

  // Workspace setup: reuse or create "smoke"; keep it out of public stats.
  const workspace = await ensureSmokeWorkspace();
  if (!workspace) {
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

  const detail0 = await call("GET", `/admin/workspaces/${workspaceId}`, { auth: "admin" });
  const detailOk = detail0.status === 200 && isRecord(detail0.json?.settings);
  check("workspace detail is readable", detailOk, `status ${detail0.status} body ${detail0.text}`);
  if (!detailOk) {
    finish();
    return;
  }
  const initialMode =
    typeof detail0.json.settings.mode === "string" ? detail0.json.settings.mode : "auto";

  // Save and verify the provider keys for this lane (Vault encrypts; keys are never echoed).
  let keysOk = true;
  const providerKeys = cometOnly
    ? [["cometapi", cometKey]]
    : [
        ["native1api", nativeKey],
        ["cometapi", cometKey],
      ];
  for (const [provider, apiKey] of providerKeys) {
    const save = await call("PUT", `/admin/workspaces/${workspaceId}/providers/${provider}`, {
      auth: "admin",
      body: { api_key: apiKey },
    });
    const saved = isRecord(save.json) ? save.json.provider : null;
    const verified =
      save.status === 200 &&
      isRecord(saved) &&
      saved.status === "verified" &&
      typeof saved.model_count === "number" &&
      saved.model_count > 0;
    if (!verified) keysOk = false;
    check(
      `${provider} key is saved and verified with models in the catalog`,
      verified,
      `status ${save.status} provider ${JSON.stringify(saved ?? save.text)}`,
    );
    check(
      `${provider} key is not echoed in the response`,
      !save.text.includes(apiKey) && !save.text.includes(apiKey.slice(-12)),
      "response contains the provider key",
    );
  }
  if (!keysOk) {
    finish();
    return;
  }

  // Both catalogs must be loaded before any live traffic.
  const adminHealth = await call("GET", "/admin/health", { auth: "admin" });
  const ah = isRecord(adminHealth.json) ? adminHealth.json : {};
  const catalogsLoaded =
    adminHealth.status === 200 &&
    ah.ok === true &&
    (cometOnly
      ? ah.catalogs?.cometapi?.loaded === true && ah.catalogs?.cometapi?.models > 0
      : ah.catalogs?.native1api?.loaded === true &&
        ah.catalogs?.native1api?.models > 0 &&
        ah.catalogs?.cometapi?.loaded === true &&
        ah.catalogs?.cometapi?.models > 0);
  check(
    cometOnly
      ? "admin health passes with the CometAPI catalog loaded"
      : "admin health passes with both catalogs loaded",
    catalogsLoaded,
    `status ${adminHealth.status} body ${adminHealth.text}`,
  );
  if (!catalogsLoaded) {
    finish();
    return;
  }

  // Client key for this run.
  const keyRes = await call("POST", `/admin/workspaces/${workspaceId}/keys`, {
    auth: "admin",
    body: { label: `smoke-3b-${Date.now()}` },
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

  // Start from Auto (or CometAPI only) so the first request uses the lane under test.
  const targetMode = cometOnly ? "cometapi_only" : "auto";
  const setAuto = await call("POST", `/admin/workspaces/${workspaceId}/mode`, {
    auth: "admin",
    body: { mode: targetMode },
  });
  const autoSet = setAuto.status === 200 && setAuto.json?.settings?.mode === targetMode;
  check(
    `workspace mode is set to ${targetMode}`,
    autoSet,
    `status ${setAuto.status} body ${setAuto.text}`,
  );
  if (!autoSet) {
    finish();
    return;
  }

  const runStartedAt = Date.now();
  const nonce = Math.random().toString(36).slice(2, 8);
  const expectedEvents = [];
  let launchChanged = false;
  let liveError = null;

  try {
    // Flip to Live.
    const live = await call("POST", "/admin/control/launch", {
      auth: "admin",
      body: { state: "live" },
    });
    launchChanged = true;
    const liveOk = live.status === 200 && live.json?.control?.launch_state === "live";
    check("launch flips to live", liveOk, `status ${live.status} body ${live.text}`);

    if (liveOk) {
      // Gateway health and model list for the smoke workspace.
      const gw = await call("GET", "/v1/health/gateways", { token: clientKey });
      const lanes = gw.json?.lanes;
      const gwOk = cometOnly
        ? gw.status === 200 &&
          gw.json?.launch_state === "live" &&
          gw.json?.effective_mode === "cometapi_only" &&
          lanes?.cometapi?.key_status === "verified" &&
          lanes?.cometapi?.models > 0
        : gw.status === 200 &&
          gw.json?.launch_state === "live" &&
          gw.json?.effective_mode === "auto" &&
          lanes?.native1api?.key_status === "verified" &&
          lanes?.native1api?.models > 0 &&
          lanes?.cometapi?.key_status === "verified" &&
          lanes?.cometapi?.models > 0;
      check(
        cometOnly
          ? "gateway health shows live, cometapi_only mode, and the CometAPI lane verified with models"
          : "gateway health shows live, auto mode, and both lanes verified with models",
        gwOk,
        `status ${gw.status} body ${gw.text}`,
      );

      const modelsRes = await call("GET", "/v1/models", { token: clientKey });
      const modelItems = Array.isArray(modelsRes.json?.data) ? modelsRes.json.data : [];
      const autoItem = modelItems.find((item) => isRecord(item) && item.id === "aetherius/auto");
      const autoProviders = Array.isArray(autoItem?.ci?.providers) ? autoItem.ci.providers : [];
      const providersOf = (item) =>
        isRecord(item) && Array.isArray(item.ci?.providers) ? item.ci.providers : [];
      const listingHas = (provider) =>
        modelItems.some(
          (item) =>
            isRecord(item) && item.id !== "aetherius/auto" && providersOf(item).includes(provider),
        );
      check(
        cometOnly
          ? "/v1/models lists aetherius/auto first, with models from the CometAPI lane only"
          : "/v1/models lists aetherius/auto first, with models from both lanes",
        modelsRes.status === 200 &&
          modelsRes.json?.object === "list" &&
          modelItems[0]?.id === "aetherius/auto" &&
          autoProviders.includes("cometapi") &&
          listingHas("cometapi") &&
          (cometOnly
            ? !autoProviders.includes("native1api") && !listingHas("native1api")
            : autoProviders.includes("native1api") && listingHas("native1api")),
        `status ${modelsRes.status} body ${modelsRes.text.slice(0, 200)}`,
      );

      // Real request 1: auto routes on the lane under test; unique prompt stays out of old cache.
      const liveProvider = cometOnly ? "cometapi" : "native1api";
      const liveLane = cometOnly ? "backup" : "primary";
      const prompt1 = `Smoke test ${runStartedAt} ${nonce}. Reply with one word: pong.`;
      const body1 = {
        model: "aetherius/auto",
        messages: [{ role: "user", content: prompt1 }],
        max_tokens: 64,
      };
      const first = await call("POST", "/v1/chat/completions", { token: clientKey, body: body1 });
      const firstId = first.headers.get("x-request-id") ?? "";
      const firstModel = first.headers.get("x-ci-model") ?? "";
      const firstContent = contentOf(first);
      check(
        cometOnly
          ? "live auto request is served by CometAPI on the backup lane (cache miss)"
          : "live auto request is served by Native1API on the primary lane (cache miss)",
        first.status === 200 &&
          first.headers.get("x-ci-provider") === liveProvider &&
          first.headers.get("x-ci-lane") === liveLane &&
          first.headers.get("x-ci-failover") === "0" &&
          first.headers.get("x-ci-cache") === "miss" &&
          ["economy", "balanced", "frontier"].includes(first.headers.get("x-ci-tier") ?? "") &&
          firstModel.length > 0 &&
          first.headers.has("x-request-id") &&
          firstContent.trim().length > 0,
        `status ${first.status} provider ${first.headers.get("x-ci-provider")} lane ${first.headers.get("x-ci-lane")} failover ${first.headers.get("x-ci-failover")} cache ${first.headers.get("x-ci-cache")} tier ${first.headers.get("x-ci-tier")} model ${firstModel} body ${first.text}`,
      );
      if (firstId) {
        expectedEvents.push({
          label: cometOnly ? "CometAPI request" : "primary request",
          requestId: firstId,
          provider: liveProvider,
          lane: liveLane,
          cacheHit: false,
          cacheTier: 0,
          zeroCost: false,
        });
      }

      // Real request 2: identical body must come from the Level 1 cache.
      const second = await call("POST", "/v1/chat/completions", { token: clientKey, body: body1 });
      const secondId = second.headers.get("x-request-id") ?? "";
      const secondContent = contentOf(second);
      check(
        "identical repeat is a Level 1 cache hit with the same answer",
        second.status === 200 &&
          second.headers.get("x-ci-cache") === "hit" &&
          second.headers.get("x-ci-provider") === liveProvider &&
          second.headers.get("x-ci-model") === firstModel &&
          secondContent.length > 0 &&
          secondContent === firstContent,
        `status ${second.status} cache ${second.headers.get("x-ci-cache")} provider ${second.headers.get("x-ci-provider")} model ${second.headers.get("x-ci-model")} body ${second.text}`,
      );
      if (secondId) {
        expectedEvents.push({
          label: "cache hit",
          requestId: secondId,
          provider: liveProvider,
          lane: liveLane,
          cacheHit: true,
          cacheTier: 1,
          zeroCost: true,
        });
      }

      // Explicit CometAPI model check. Use the first model when both lanes list it,
      // else another model shared by both lists, else any listed CometAPI model.
      const cometModels = modelItems.filter(
        (item) =>
          isRecord(item) &&
          typeof item.id === "string" &&
          item.id !== "aetherius/auto" &&
          providersOf(item).includes("cometapi"),
      );
      const firstListing = modelItems.find((item) => isRecord(item) && item.id === firstModel);
      const sharedWithNative = cometModels.filter((item) =>
        providersOf(item).includes("native1api"),
      );
      const hasTierBand = (item) =>
        isRecord(item) &&
        Array.isArray(item.ci?.tier_band) &&
        item.ci.tier_band.length > 0;
      const pickedComet =
        (firstListing &&
        providersOf(firstListing).includes("cometapi") &&
        hasTierBand(firstListing)
          ? firstListing
          : null) ??
        cometModels.find(hasTierBand) ??
        cometModels.find((item) => isRecord(item.ci?.prices)) ??
        (firstListing && providersOf(firstListing).includes("cometapi") ? firstListing : null) ??
        sharedWithNative.find((item) => isRecord(item.ci?.prices)) ??
        sharedWithNative[0] ??
        cometModels[0] ??
        null;
      const cometModel = pickedComet ? pickedComet.id : "";
      check(
        `${cometOnly ? "CometAPI-only check" : "failover check"}: a CometAPI model is listed in /v1/models`,
        cometModel.length > 0,
        "no CometAPI models listed",
      );

      if (cometOnly) {
        // CometAPI-only start: no lane flip. Send one explicit CometAPI model request.
        if (cometModel) {
          const prompt2 = `Smoke CometAPI check ${runStartedAt} ${nonce}. Reply with one word: comet.`;
          const backup = await call("POST", "/v1/chat/completions", {
            token: clientKey,
            body: { model: cometModel, messages: [{ role: "user", content: prompt2 }], max_tokens: 64 },
          });
          const backupId = backup.headers.get("x-request-id") ?? "";
          check(
            "CometAPI-only check: explicit CometAPI model request is served by CometAPI on the backup lane",
            backup.status === 200 &&
              backup.headers.get("x-ci-provider") === "cometapi" &&
              backup.headers.get("x-ci-lane") === "backup" &&
              backup.headers.get("x-ci-failover") === "0" &&
              backup.headers.get("x-ci-cache") === "miss" &&
              backup.headers.get("x-ci-model") === cometModel &&
              contentOf(backup).trim().length > 0,
            `status ${backup.status} provider ${backup.headers.get("x-ci-provider")} lane ${backup.headers.get("x-ci-lane")} cache ${backup.headers.get("x-ci-cache")} model ${cometModel} body ${backup.text}`,
          );
          if (backupId) {
            expectedEvents.push({
              label: "explicit CometAPI model request",
              requestId: backupId,
              provider: "cometapi",
              lane: "backup",
              cacheHit: false,
              cacheTier: 0,
              zeroCost: false,
            });
          }
        }
      } else {
        // Failover check (design 17.1): flip the workspace to cometapi_only and back.
        const toComet = await call("POST", `/admin/workspaces/${workspaceId}/mode`, {
          auth: "admin",
          body: { mode: "cometapi_only" },
        });
        const cometModeOk =
          toComet.status === 200 && toComet.json?.settings?.mode === "cometapi_only";
        check(
          "failover check: workspace mode flips to cometapi_only",
          cometModeOk,
          `status ${toComet.status} body ${toComet.text}`,
        );
        if (cometModeOk && cometModel) {
          const prompt2 = `Smoke failover check ${runStartedAt} ${nonce}. Reply with one word: comet.`;
          const backup = await call("POST", "/v1/chat/completions", {
            token: clientKey,
            body: { model: cometModel, messages: [{ role: "user", content: prompt2 }], max_tokens: 64 },
          });
          const backupId = backup.headers.get("x-request-id") ?? "";
          check(
            "failover check: cometapi_only request is served by CometAPI on the backup lane",
            backup.status === 200 &&
              backup.headers.get("x-ci-provider") === "cometapi" &&
              backup.headers.get("x-ci-lane") === "backup" &&
              backup.headers.get("x-ci-failover") === "0" &&
              backup.headers.get("x-ci-cache") === "miss" &&
              backup.headers.get("x-ci-model") === cometModel &&
              contentOf(backup).trim().length > 0,
            `status ${backup.status} provider ${backup.headers.get("x-ci-provider")} lane ${backup.headers.get("x-ci-lane")} cache ${backup.headers.get("x-ci-cache")} model ${cometModel} body ${backup.text}`,
          );
          if (backupId) {
            expectedEvents.push({
              label: "CometAPI-only request",
              requestId: backupId,
              provider: "cometapi",
              lane: "backup",
              cacheHit: false,
              cacheTier: 0,
              zeroCost: false,
            });
          }
        }

        const backToAuto = await call("POST", `/admin/workspaces/${workspaceId}/mode`, {
          auth: "admin",
          body: { mode: "auto" },
        });
        const autoModeOk = backToAuto.status === 200 && backToAuto.json?.settings?.mode === "auto";
        check(
          "failover check: workspace mode flips back to auto",
          autoModeOk,
          `status ${backToAuto.status} body ${backToAuto.text}`,
        );
        if (autoModeOk) {
          const prompt3 = `Smoke back on primary ${runStartedAt} ${nonce}. Reply with one word: pong.`;
          const again = await call("POST", "/v1/chat/completions", {
            token: clientKey,
            body: { model: "aetherius/auto", messages: [{ role: "user", content: prompt3 }], max_tokens: 64 },
          });
          const againId = again.headers.get("x-request-id") ?? "";
          check(
            "failover check: auto request after the flip back is served by Native1API again",
            again.status === 200 &&
              again.headers.get("x-ci-provider") === "native1api" &&
              again.headers.get("x-ci-lane") === "primary" &&
              again.headers.get("x-ci-cache") === "miss" &&
              contentOf(again).trim().length > 0,
            `status ${again.status} provider ${again.headers.get("x-ci-provider")} lane ${again.headers.get("x-ci-lane")} cache ${again.headers.get("x-ci-cache")} body ${again.text}`,
          );
          if (againId) {
            expectedEvents.push({
              label: "auto request after flip back",
              requestId: againId,
              provider: "native1api",
              lane: "primary",
              cacheHit: false,
              cacheTier: 0,
              zeroCost: false,
            });
          }
        }
      }

      // Public read routes while live. Smoke stays out of public numbers.
      const stats = await call("GET", "/v1/public/stats");
      const statsJson = isRecord(stats.json) ? stats.json : {};
      check(
        "public stats responds while live with the expected shape",
        stats.status === 200 &&
          statsJson.launch_state === "live" &&
          typeof statsJson.generated_at === "number" &&
          statsWindowsOk(statsJson) &&
          (statsJson.best === null || isRecord(statsJson.best)) &&
          (statsJson.worst === null || isRecord(statsJson.worst)) &&
          "updated_at" in statsJson,
        `status ${stats.status} body ${stats.text}`,
      );
      const publicHealth = await call("GET", "/v1/public/health");
      const pubLanes = publicHealth.json?.lanes;
      const pubHealthOk = cometOnly
        ? publicHealth.status === 200 &&
          publicHealth.json?.launch_state === "live" &&
          pubLanes?.cometapi?.available === true &&
          pubLanes?.cometapi?.models > 0
        : publicHealth.status === 200 &&
          publicHealth.json?.launch_state === "live" &&
          pubLanes?.native1api?.available === true &&
          pubLanes?.native1api?.models > 0 &&
          pubLanes?.cometapi?.available === true &&
          pubLanes?.cometapi?.models > 0;
      check(
        cometOnly
          ? "public health shows live and the CometAPI lane available with models"
          : "public health shows live and both lanes available with models",
        pubHealthOk,
        `status ${publicHealth.status} body ${publicHealth.text}`,
      );
    }
  } catch (error) {
    liveError = error;
  } finally {
    // Always restore launch and workspace mode before any other check.
    if (launchChanged) {
      try {
        await call("POST", "/admin/control/launch", {
          auth: "admin",
          body: { state: initialLaunch },
        });
      } catch {
        // Reported by the restore checks below.
      }
    }
    try {
      await call("POST", `/admin/workspaces/${workspaceId}/mode`, {
        auth: "admin",
        body: { mode: initialMode },
      });
    } catch {
      // Reported by the restore checks below.
    }
  }

  if (liveError) {
    check(
      "live check sequence completed without an error",
      false,
      liveError instanceof Error ? liveError.message : String(liveError),
    );
  }

  // Restore checks.
  const controlAfter = await call("GET", "/admin/control", { auth: "admin" });
  check(
    `launch state is restored to ${initialLaunch}`,
    controlAfter.status === 200 && controlAfter.json?.control?.launch_state === initialLaunch,
    `status ${controlAfter.status} launch ${controlAfter.json?.control?.launch_state}`,
  );
  const detailAfter = await call("GET", `/admin/workspaces/${workspaceId}`, { auth: "admin" });
  check(
    `workspace mode is restored to ${initialMode}`,
    detailAfter.status === 200 && detailAfter.json?.settings?.mode === initialMode,
    `status ${detailAfter.status} mode ${detailAfter.json?.settings?.mode}`,
  );
  if (initialLaunch === "standby") {
    const refused = await call("POST", "/v1/chat/completions", {
      token: clientKey,
      body: {
        model: "aetherius/auto",
        messages: [{ role: "user", content: "smoke after restore" }],
        max_tokens: 8,
      },
    });
    check(
      "requests are refused again after restore (503 gateway_standby)",
      refused.status === 503 && errCode(refused) === "gateway_standby",
      `status ${refused.status} code ${errCode(refused)}`,
    );
  }

  // Event pipeline: poll D1 (through admin usage) for every live request event.
  if (expectedEvents.length > 0) {
    let recent = [];
    let usageOk = false;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const usage = await call("GET", `/admin/workspaces/${workspaceId}/usage`, { auth: "admin" });
      if (usage.status === 200 && Array.isArray(usage.json?.recent_events)) {
        recent = usage.json.recent_events;
        usageOk = true;
        if (
          expectedEvents.every((exp) =>
            recent.some((ev) => isRecord(ev) && ev.request_id === exp.requestId),
          )
        ) {
          break;
        }
      }
      await sleep(1000);
    }
    const byId = new Map(recent.filter((ev) => isRecord(ev)).map((ev) => [ev.request_id, ev]));
    const missing = expectedEvents.filter((exp) => !byId.has(exp.requestId));
    check(
      "usage shows every live request event (queue to D1)",
      usageOk && missing.length === 0,
      `usage ok=${usageOk}, missing ${missing.map((item) => item.label).join(", ") || "none"}`,
    );
    for (const exp of expectedEvents) {
      const ev = byId.get(exp.requestId);
      const pass =
        isRecord(ev) &&
        ev.outcome === "ok" &&
        ev.final_provider === exp.provider &&
        ev.lane === exp.lane &&
        ev.cache_hit === exp.cacheHit &&
        (!exp.cacheHit || ev.cache_tier === 1) &&
        (!exp.zeroCost || ev.cost_usd === 0) &&
        ev.failover === false;
      check(
        `event recorded for ${exp.label}: ${exp.provider}, ${exp.lane}${exp.cacheHit ? ", cache tier 1, zero cost" : ""}`,
        pass,
        ev ? JSON.stringify(ev) : "event not found",
      );
    }
  } else {
    check("usage shows every live request event (queue to D1)", false, "no live requests completed");
  }

  // Public feed must not show any smoke request (workspace public_stats_enabled = 0).
  const feed = await call("GET", "/v1/public/feed");
  const feedItems =
    isRecord(feed.json) && Array.isArray(feed.json.items) ? feed.json.items : [];
  const leaked = feedItems.filter(
    (item) => isRecord(item) && typeof item.ts === "number" && item.ts >= runStartedAt,
  );
  check(
    "public feed shows no smoke requests (public stats off)",
    feed.status === 200 && isRecord(feed.json) && Array.isArray(feed.json.items) && leaked.length === 0,
    `status ${feed.status} items from this run ${leaked.length}`,
  );

  finish();
}

const entry = stage === "3b" ? run3b : run;
entry().catch((error) => {
  console.error(redact(error instanceof Error ? error.message : String(error)));
  process.exit(1);
});
