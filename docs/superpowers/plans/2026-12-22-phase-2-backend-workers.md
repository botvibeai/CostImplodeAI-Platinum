# Phase 2 — Backend Workers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the six backend Workers (Vault, State, Async, Tail, Router/Aetherius, Gateway) with Wrangler configs, full in-process tests, and `--dry-run` bundle checks. No Cloudflare resources are created or changed in this phase.

**Architecture:** Business logic lives in plain injectable classes; each Worker's `src/index.ts` is a thin Cloudflare wrapper (fetch handler, Durable Object classes, RPC entrypoint, queue consumer, Tail handler). Service-to-service calls use Cloudflare RPC that returns `RpcResult<T>` (custom error fields survive the boundary) and a service-binding `fetch()` for the Router route call and Tail ingest. Tests run everything in one process with a real local SQLite D1 (`node:sqlite`), in-memory KV/Queue/R2/DO-storage fakes, and fake provider HTTP.

**Tech Stack:** TypeScript 6 strict, Hono 4, Zod 4 (available; validation is hand-written for clear error params), Vitest 5, Wrangler 4, Cloudflare Workers RPC and Durable Objects (SQLite storage).

**Spec:** `docs/superpowers/specs/2026-12-22-costimplodeai-platinum-design.md` (sections 9–16, 20, 25)

## Global Constraints

- All new resources use the `ci-primary-*` prefix / `ci_primary_metrics` dataset; placeholder IDs for dry-run only.
- Never log, queue, store, or return raw provider keys or client keys. Provider keys are decrypted only in memory by Vault for the Router.
- No prompt or answer text in D1, events, or R2 logs.
- Router failover rules follow design section 10.3 exactly; at most two attempts; streaming commits at the first content/role/tool-call delta.
- `npm run check` and `npm run dry-run` must pass.

## Review Focus

- Failover and cooldown matrix: 429/5xx/network/first-byte timeout/soft error fail over and cool; 401/403/402/404-on-auto fail over without cooling; 400/422 and explicit 404 stop; stream pre-commit errors fail over; post-commit stall/break emits one `stream_interrupted` SSE error event; client cancel records `client_cancelled`.
- Money: reasoning tokens billed at the output rate, cached prompt tokens at the cached price, negative savings recorded honestly, unknown price gives zero cost and `pricing_unknown`.
- Cache isolation: Level 1 keys include the workspace id; streaming and `temperature > 0.2` are never cached.
- Events: one event per finished request, idempotent D1 batch, global rollups/stats only for `isPublic` events.
- Admin: `ADMIN_TOKEN` constant-time check, audit row for every write, no secrets in responses or audit details, cache purge scoped to one workspace.

---

### Task 1: Shared worker runtime (`@ci/cf`), DB schema (`@ci/db`), test kit (`@ci/testing`)

**Files:** `packages/cf/src/{index.ts,rpc.ts,cloudflare.d.ts}`, `packages/db/migrations/0001_init.sql`, `packages/db/src/index.ts`, `packages/testing/src/{sqlite-d1.ts,fakes.ts,index.ts}`, `packages/core/src/{events.ts,time.ts}`.

- [x] Structural binding types for D1, KV, Queue, R2, Analytics Engine, Secrets Store, service bindings, and ambient `cloudflare:workers` classes (`DurableObject`, `WorkerEntrypoint`).
- [x] `RpcResult<T>` helpers (`rpcCall`, `unwrapRpc`) so `CiError` codes survive RPC.
- [x] D1 migration `0001_init.sql`: workspaces, api_keys, provider_credentials, provider_catalog, request_events, rollups_hourly, rollups_daily, public_stats, audit_log.
- [x] Telemetry types (`RequestEventV1`, `TailRecordV1`, `TailBatchV1`) and UTC time helpers.
- [x] `node:sqlite` D1 fake plus in-memory KV, Queue, R2, Analytics Engine, DO storage, and execution-context fakes.

### Task 2: Vault Worker (`ci-primary-vault`)

**Files:** `workers/vault/src/{crypto.ts,service.ts,index.ts}`, `workers/vault/wrangler.jsonc`, `workers/vault/test/vault.test.ts`.

- [x] Envelope encryption: KEK (32 bytes, Secrets Store) wraps a fresh per-key DEK; AES-256-GCM on both layers; AAD `${workspaceId}:${provider}`.
- [x] `saveProviderKey` encrypts, stores, verifies via the provider `/models` endpoint, and refreshes `provider_catalog` + KV `catalog:<provider>`.
- [x] `verifyProviderKey`, `removeProviderKey`, `getProviderStatus`, and internal-only `decryptProviderKey`.
- [x] `VaultService` RPC entrypoint and `/health`.
- [x] 11 tests pass; `wrangler deploy --dry-run` OK.

### Task 3: State Worker (`ci-primary-state`)

**Files:** `workers/state/src/{control.ts,workspace.ts,index.ts}`, `workers/state/wrangler.jsonc`, `workers/state/test/state.test.ts`.

- [x] `ControlPlaneCore`: launch state (`standby` default, `live`, `maintenance`), master mode, audit row, KV `control` display copy.
- [x] `WorkspaceStateCore`: `admitRequest` (plan cap, daily/monthly caps, per-minute limit with Retry-After hint), `recordSpend`, `noteFailure`/`noteSuccess` (backoff 15 s → 300 s, reset-aware cap 900 s), `getSummary`, `getCooldowns`, `setSettings`.
- [x] `ControlPlane` and `WorkspaceState` Durable Object classes; declarative SQLite `exports`; id names `global` and workspace id.
- [x] 13 tests pass; dry-run OK.

### Task 4: Async and Tail Workers (`ci-primary-async`, `ci-primary-tail`)

**Files:** `workers/async/src/{ingest.ts,logs.ts,index.ts}`, `workers/async/wrangler.jsonc`, `workers/async/test/async.test.ts`; `workers/tail/src/{core.ts,index.ts}`, `workers/tail/wrangler.jsonc`, `workers/tail/test/tail.test.ts`.

- [x] Queue consumer: validate event, idempotent `request_events` insert + hourly/daily rollups + `public_stats` in one D1 batch; ack invalid/duplicate, retry on DB failure.
- [x] `POST /ingest` stores a cleaned Tail batch as JSONL in R2 at `logs/YYYY/MM/DD/<ts>-<batchId>.jsonl`.
- [x] Tail Worker: clean trace items (strip query, redact/clip logs and exceptions), Analytics Engine point per event, one forwarded batch via `x-ci-tail-token`.
- [x] 14 + 9 tests pass; dry-runs OK.

### Task 5: Router Worker (`ci-primary-aetherius`)

**Files:** `workers/aetherius/src/{usage.ts,upstream.ts,stream.ts,catalogs.ts,types.ts,router.ts,index.ts}`, `workers/aetherius/wrangler.jsonc`, `workers/aetherius/test/{upstream.test.ts,router.test.ts,stream.test.ts,harness.ts}`.

- [x] `RouterCore.handle`: launch gate, effective mode, two-key rule, catalog load (KV then D1 refill), Level 1 exact cache, max two candidates, mode guard re-check before each upstream call, cooldowns and sticky backup, spend and spend-cap counters, event queueing.
- [x] HTTP, network, invalid-response, and soft-error classification per design section 10.3.
- [x] SSE gate: commit on first content/role/tool-call delta, pre-commit failover, post-commit `stream_interrupted` SSE error event, client cancel `client_cancelled`, usage capture.
- [x] Money: reasoning at output rate, cached prompt price, baseline (own price or frontier reference), unknown price handling.
- [x] `POST /route` service-binding endpoint, `/health`.
- [x] 49 tests pass (explicit models, failover, cooldowns, stickiness, modes, standby/maintenance, mode guard, Level 1 cache, auto tiers, negative savings, missing keys, D1 catalog fallback, streaming, cancellation); dry-run OK.

### Task 6: Gateway Worker (`ci-primary-gateway`)

**Files:** `workers/gateway/src/{http.ts,types.ts,catalogs.ts,public.ts,admin.ts,app.ts,index.ts}`, `workers/gateway/wrangler.jsonc`, `workers/gateway/test/{harness.ts,gateway.test.ts,fullstack.test.ts}`.

- [x] Client auth by key hash lookup in D1 (revoked/unknown → 401), launch gate via ControlPlane (fail closed as standby), 1 MB body limit, `x-ci-latency-tolerance: async-24h` → 501 `not_enabled`, admission checks, lazy `last_used_at`, envelope to Router.
- [x] `GET /v1/models` (auto first, `ci` metadata: lanes, prices, context, capabilities, tier band, non-SLA), `GET /v1/health/gateways`, `GET /health`.
- [x] Public routes without auth: `/v1/public/stats` (today/7d/30d/all-time windows + best/worst), `/v1/public/feed` (last 25 public ok requests, no ids/names), `/v1/public/health`; edge cache headers.
- [x] No wildcard CORS: project site origins get CORS headers/preflight; other browser origins get 403; server-side calls work.
- [x] `POST /__internal/ingest` with constant-time `TAIL_INGEST_TOKEN` check forwarded to Async.
- [x] Admin commands under `/admin/*` with `ADMIN_TOKEN` (constant-time), audit row per write: workspaces, keys (create/revoke), providers (save/verify/remove via Vault RPC), mode, budgets, cache purge, public-stats toggle, control launch/master-mode, health, usage.
- [x] 35 tests pass: API surface, auth, validation, origin policy, admin lifecycle, public stats/feed/health from real D1, ingest redaction, and full-stack Gateway → Router → Vault/State → fake providers (standby refusal, live request, failover, both fail, modes, master switch, two-key rule, budget/plan/rate caps, Level 1 hit, cross-workspace isolation, auto routing + baseline, stream commit/break/soft-error, revoke, private workspace exclusion, Tail logs to R2, public stats/feed totals); dry-run OK.

### Task 7: Docs, CI, and close-out

- [x] `docs/telemetry-schema.md` documents event and Tail batch v1.
- [x] CI workflow runs `npm run dry-run`.
- [x] `npm run check` passes (typecheck, lint, 237 tests in 22 files).
- [x] `npm run dry-run` passes for all six Workers.
- [x] Commit on the working branch and push; stop for owner OK before Phase 3 (deploy, needs owner go).
