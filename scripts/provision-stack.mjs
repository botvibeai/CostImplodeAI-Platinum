#!/usr/bin/env node
// Provision the Cloudflare resources for one CostImplodeAI stack (default: primary).
// Usage: node scripts/provision-stack.mjs [--stack primary]
// Rerun-safe: existing resources are reused and nothing is deleted.
// Prints resource IDs only. Secret values are generated here and sent straight
// to Cloudflare; they are never printed or written to disk.

import { randomBytes } from "node:crypto";

const API_BASE = "https://api.cloudflare.com/client/v4";
const args = process.argv.slice(2);

function flag(name, fallback) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const stack = flag("stack", "primary");
if (!/^[a-z][a-z0-9-]{0,20}$/.test(stack)) {
  console.error("--stack must start with a letter and use only lowercase letters, digits, or dashes.");
  process.exit(1);
}

const prefix = `ci-${stack}-`;
const names = {
  d1: `${prefix}db`,
  kvConfig: `${prefix}config`,
  kvCache: `${prefix}cache`,
  queue: `${prefix}events`,
  r2: `${prefix}logs`,
  kek: `${prefix}vault-kek`,
  analyticsEngine: `ci_${stack.replace(/-/g, "_")}_metrics`,
};

const accountId = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
if (!accountId) {
  console.error("CLOUDFLARE_ACCOUNT_ID is required.");
  process.exit(1);
}

function authHeaders() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (token) return { Authorization: `Bearer ${token}` };
  const email = process.env.CLOUDFLARE_EMAIL;
  const key = process.env.CLOUDFLARE_GLOBAL_KEY ?? process.env.CLOUDFLARE_API_KEY;
  if (!email || !key) {
    throw new Error("Set CLOUDFLARE_API_TOKEN, or CLOUDFLARE_EMAIL with CLOUDFLARE_GLOBAL_KEY.");
  }
  return { "X-Auth-Email": email, "X-Auth-Key": key };
}

async function cf(method, path, body) {
  const headers = { ...authHeaders() };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try {
    json = await response.json();
  } catch {
    // Keep the empty object and report the HTTP status below.
  }
  if (!response.ok || json.success === false) {
    const first = Array.isArray(json.errors) && json.errors[0] ? json.errors[0] : {};
    const message = `${method} ${path} failed: ${first.message ?? `HTTP ${response.status}`}${
      first.code ? ` [code: ${first.code}]` : ""
    }`;
    const error = new Error(message);
    error.code = first.code;
    error.status = response.status;
    throw error;
  }
  return { result: json.result, info: json.result_info };
}

function listFromResult(result) {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object") {
    for (const key of ["items", "buckets", "stores", "secrets"]) {
      if (Array.isArray(result[key])) return result[key];
    }
  }
  return [];
}

async function cfList(path) {
  const items = [];
  for (let page = 1; page <= 50; page++) {
    const separator = path.includes("?") ? "&" : "?";
    const { result, info } = await cf("GET", `${path}${separator}per_page=100&page=${page}`);
    const batch = listFromResult(result);
    items.push(...batch);
    const totalPages = info && typeof info.total_pages === "number" ? info.total_pages : null;
    if (totalPages !== null ? page >= totalPages : batch.length < 100) break;
  }
  return items;
}

async function ensureD1() {
  const existing = (await cfList(`/accounts/${accountId}/d1/database`)).find(
    (item) => item.name === names.d1,
  );
  if (existing) return { name: names.d1, id: existing.uuid, created: false };
  const { result } = await cf("POST", `/accounts/${accountId}/d1/database`, { name: names.d1 });
  return { name: names.d1, id: result.uuid, created: true };
}

async function ensureKv(title) {
  const existing = (await cfList(`/accounts/${accountId}/storage/kv/namespaces`)).find(
    (item) => item.title === title,
  );
  if (existing) return { title, id: existing.id, created: false };
  const { result } = await cf("POST", `/accounts/${accountId}/storage/kv/namespaces`, { title });
  return { title, id: result.id, created: true };
}

async function ensureQueue() {
  const existing = (await cfList(`/accounts/${accountId}/queues`)).find(
    (item) => item.queue_name === names.queue,
  );
  if (existing) return { name: names.queue, id: existing.queue_id, created: false };
  const { result } = await cf("POST", `/accounts/${accountId}/queues`, {
    queue_name: names.queue,
  });
  return { name: names.queue, id: result.queue_id, created: true };
}

async function ensureR2() {
  const r2Disabled = () =>
    new Error(
      "R2 is not enabled on this account. Enable R2 in the Cloudflare dashboard " +
        "(Storage & databases > R2 object storage), then rerun this script.",
    );
  let buckets;
  try {
    buckets = await cfList(`/accounts/${accountId}/r2/buckets`);
  } catch (error) {
    if (error.code === 10042) throw r2Disabled();
    throw error;
  }
  if (buckets.some((item) => item.name === names.r2)) {
    return { name: names.r2, created: false };
  }
  try {
    await cf("POST", `/accounts/${accountId}/r2/buckets`, { name: names.r2 });
  } catch (error) {
    if (error.code === 10042) throw r2Disabled();
    throw error;
  }
  return { name: names.r2, created: true };
}

async function ensureSecretsStore() {
  const stores = await cfList(`/accounts/${accountId}/secrets_store/stores`);
  if (stores.length > 0) {
    const store = stores.find((item) => item.name === "default_secrets_store") ?? stores[0];
    return { id: store.id ?? store.store_id, name: store.name, created: false };
  }
  const { result } = await cf("POST", `/accounts/${accountId}/secrets_store/stores`, {
    name: `${prefix}secrets`,
  });
  return { id: result.id ?? result.store_id, name: result.name, created: true };
}

async function ensureKek(storeId) {
  const existing = await cfList(
    `/accounts/${accountId}/secrets_store/stores/${storeId}/secrets?search=${encodeURIComponent(names.kek)}`,
  );
  if (existing.some((item) => item.name === names.kek)) {
    return { storeId, name: names.kek, created: false };
  }
  const value = randomBytes(32).toString("base64");
  await cf("POST", `/accounts/${accountId}/secrets_store/stores/${storeId}/secrets`, [
    {
      name: names.kek,
      value,
      scopes: ["workers"],
      comment: "CostImplodeAI Vault master key (KEK)",
    },
  ]);
  return { storeId, name: names.kek, created: true };
}

try {
  const d1 = await ensureD1();
  const kvConfig = await ensureKv(names.kvConfig);
  const kvCache = await ensureKv(names.kvCache);
  const queue = await ensureQueue();
  const r2 = await ensureR2();
  const store = await ensureSecretsStore();
  const kek = await ensureKek(store.id);
  console.log(
    JSON.stringify(
      {
        stack,
        account_id: accountId,
        d1,
        kv: { config: kvConfig, cache: kvCache },
        queue,
        r2,
        secrets_store: { id: store.id, name: store.name, created: store.created },
        vault_kek: kek,
        analytics_engine: {
          dataset: names.analyticsEngine,
          note: "Created on the first write from the Tail Worker binding.",
        },
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
