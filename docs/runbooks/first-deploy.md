# First deploy runbook (Phase 3)

Deploy the primary CostImplodeAI Platinum backend (`ci-primary-*`) on Cloudflare.
This runbook follows design §22. Do not touch existing Workers, the root or
`www` DNS records of `costimplodeai.com`, or the Whop offer.

Account: `238d310f3765a8e468d03595522a0404` (Michael@botvibe.ai's Account).
Zone: `costimplodeai.com`. Never use the other account ("Latenode").

## Two gates

- **3A - Standby smoke (no provider keys needed):** health, admin auth, workspace
  and key creation, provider-key save path with a fake key (expected to fail
  verification), Standby refusal, public stats shape, CORS, ingest token.
- **3B - Live smoke:** both keys saved and verified on the `smoke` workspace,
  both catalogs loaded, a real `aetherius/auto` request on Native1API, a Level 1
  cache hit, a failover check (workspace mode `cometapi_only` and back), request
  events in D1, public stats shape, and no smoke data in the public feed. Attach
  `api.costimplodeai.com` only after 3B passes. A CometAPI-only start uses
  `--lane cometapi` (CometAPI key only; see 6.1).

Run 3A only for the first Standby deploy, before real provider keys are saved.
3A replaces the `smoke` workspace Native1API key with a fake key and expects
empty catalogs, so it fails after 3B. Run 3B when both provider keys are saved in
Settings -> Project settings -> Secrets (the project Secrets are named
`NATIVE1API_API_KEY` and `COMETAPI_API_KEY`; the script also accepts
`NATIVE1API_KEY` and `COMETAPI_KEY`), or entered through the admin API at test
time. Otherwise 3B moves to Phase 8.

Live smoke uses one separate workspace named `smoke` with `public_stats_enabled = 0`.
Smoke requests never count in public stats and never appear in the public feed.

## Before starting

- Workers Paid is active on the account (confirmed 2026-12-22: $5/month, state Paid).
- R2 is enabled (confirmed 2026-12-22: subscription `R2_PAID`, $0 base price, 10 GB
  free per month, usage-based billing above the free tier). R2 must be enabled
  before the bucket can be created; otherwise the API returns error `10042`.
- Deploy credentials are available as project Secrets: either
  `CLOUDFLARE_API_TOKEN` (preferred), or `CLOUDFLARE_EMAIL` with
  `CLOUDFLARE_GLOBAL_KEY`, plus `CLOUDFLARE_ACCOUNT_ID`.
- `ADMIN_TOKEN` (operator bearer token) is known to the operator. Never print it
  or put it in the repo. For Phase 3A it is kept in a local ignored file
  (`.dev.vars.phase3`) next to the generated `TAIL_INGEST_TOKEN`.

Shell setup for the commands below:

```sh
export CLOUDFLARE_ACCOUNT_ID=238d310f3765a8e468d03595522a0404
# Either a scoped API token:
# export CLOUDFLARE_API_TOKEN=...
# or the global key with the account email (Wrangler only):
export CLOUDFLARE_EMAIL="michael@botvibe.ai"
export CLOUDFLARE_API_KEY="$CLOUDFLARE_GLOBAL_KEY"
export CI=1
```

## 1. Create resources (one command, rerun-safe)

```sh
npm run provision
```

The script (`scripts/provision-stack.mjs`) finds existing resources by name and
creates only what is missing. Nothing is deleted. It prints resource IDs only.
The Vault master key (KEK) is generated inside the script and sent straight to
Secrets Store; it is never printed or written to disk.

| Resource | Name | ID |
| --- | --- | --- |
| D1 database | `ci-primary-db` | `e34ae6de-e623-49d1-9ebf-900579a210aa` |
| KV namespace (config) | `ci-primary-config` | `5cf1a1c87c414328b853902bd88d317b` |
| KV namespace (cache) | `ci-primary-cache` | `99719422adc24bf282466e6ee365b2a1` |
| Queue | `ci-primary-events` | `189e79bdbed64d0e9d0b29fb0174bb73` |
| R2 bucket | `ci-primary-logs` | (bucket name only) |
| Analytics Engine dataset | `ci_primary_metrics` | created on first write |
| Secrets Store secret | `ci-primary-vault-kek` | in `default_secrets_store` (`f73e4e95c8db479fa42d7c9e11b8b3d3`) |

The account has one Secrets Store (`default_secrets_store`); the Vault KEK is a
namespaced secret in it. The platform expects one store per account.

Add the 90-day retention rule for log objects (design §11.4):

```sh
npx wrangler r2 bucket lifecycle add ci-primary-logs expire-logs-90d logs/ --expire-days 90 --force
```

The same IDs are already written into `workers/*/wrangler.jsonc` (plus
`migrations_dir` on every D1 binding). For a later `ci-secondary-*` stack, pass
`--stack secondary` and use the printed IDs in the secondary configs.

## 2. Apply the database schema

```sh
npx wrangler d1 migrations apply DB --remote -c workers/state/wrangler.jsonc -y
```

This applies `packages/db/migrations/0001_init.sql` to `ci-primary-db` and records
it in `d1_migrations`. Every Worker config with a D1 binding points at the same
`migrations_dir` (`../../packages/db/migrations`).

## 3. Set Worker secrets

Generate the shared Tail token once and keep both tokens in `.dev.vars.phase3`
(git-ignored, mode 600). Values go in through stdin, never in command arguments
or chat:

```sh
# TAIL_INGEST_TOKEN: Tail Worker and Gateway ingest path
sed -n 's/^TAIL_INGEST_TOKEN=//p' .dev.vars.phase3 \
  | npx wrangler secret put TAIL_INGEST_TOKEN -c workers/tail/wrangler.jsonc
sed -n 's/^TAIL_INGEST_TOKEN=//p' .dev.vars.phase3 \
  | npx wrangler secret put TAIL_INGEST_TOKEN -c workers/gateway/wrangler.jsonc

# ADMIN_TOKEN: Gateway admin routes
sed -n 's/^ADMIN_TOKEN=//p' .dev.vars.phase3 \
  | npx wrangler secret put ADMIN_TOKEN -c workers/gateway/wrangler.jsonc
```

If the owner supplied `ADMIN_TOKEN` as a project secret, use that value instead
of a generated one. Rotate by running `wrangler secret put` again.

## 4. Deploy the six Workers

Deploy order: **Tail -> State -> Vault -> Async -> Router -> Gateway**. Tail goes
first because the other five Workers list `ci-primary-tail` as their tail
consumer. Services, Durable Objects, queues, and tail consumers then resolve.

```sh
for w in tail state vault async aetherius gateway; do
  npx wrangler deploy -c "workers/$w/wrangler.jsonc"
done
```

- `ci-primary-state` creates the SQLite Durable Object classes `ControlPlane` and
  `WorkspaceState`.
- `ci-primary-async` attaches the `ci-primary-events` queue consumer.
- `ci-primary-tail` binds the Analytics Engine dataset; the dataset is created on
  the first `writeDataPoint`.
- During 3A the Gateway uses its `workers.dev` test address
  (`https://ci-primary-gateway.michael-38d.workers.dev`) and the Tail Worker's
  `INGEST_URL` points at that test address. No DNS record is created.

## 5. Run 3A smoke

```sh
set -a; . ./.dev.vars.phase3; set +a
SMOKE_ADMIN_TOKEN="$ADMIN_TOKEN" npm run smoke -- \
  --base-url https://ci-primary-gateway.michael-38d.workers.dev --stage 3a
```

Expected: `3A smoke: 25 passed, 0 failed` and exit code 0. The script creates or
reuses the `smoke` workspace, excludes it from public stats, creates a client key,
saves a fake Native1API key (verification fails, `model_count = 0`), checks that
Standby refuses chat/models/gateway-health, checks the public routes and CORS
allowlist, and checks that `/__internal/ingest` rejects a missing token. It never
prints the admin token or the client key.

Run 3A only before real provider keys are saved. After keys are saved, run 3B
(section 6) instead.

Telemetry check after the run: Tail batches land in R2 `ci-primary-logs` under
`logs/YYYY/MM/DD/<timestamp>-<batchId>.jsonl`. Log lines are redacted before they
reach R2.

## 6. 3B - Live smoke and `api.costimplodeai.com`

Run this only when both provider keys are saved in Settings -> Project settings ->
Secrets, and the command environment has them as environment variables. The
script reads `NATIVE1API_KEY` / `COMETAPI_KEY`, or the project Secret names
`NATIVE1API_API_KEY` / `COMETAPI_API_KEY`. Never paste keys in chat or pass them
as command flags. The Native1API wallet needs a small balance, and
`native1api.com` must allow API calls from Cloudflare Workers (no Cloudflare
managed challenge on `/v1/*`). The run makes four small non-streaming requests;
the cache hit uses no provider tokens.

Two flavors:

- `--lane auto` (default): needs both keys; Native1API serves the primary lane.
- `--lane cometapi`: CometAPI-only start; needs only the CometAPI key. Saves only
  the CometAPI key, sets workspace mode `cometapi_only`, and accepts operator
  master mode `normal` or `force_cometapi_only`. Makes three small non-streaming
  requests (auto miss, cache hit, explicit CometAPI model); the cache hit uses no
  provider tokens.

### 6.1 Run 3B on the current address

```sh
set -a; . ./.dev.vars.phase3; set +a
# Both lanes (Native1API primary), used once Native1API is funded and healthy:
SMOKE_ADMIN_TOKEN="$ADMIN_TOKEN" npm run smoke -- \
  --base-url https://api.costimplodeai.com --stage 3b
# CometAPI-only start (used 2026-12-23 while Native1API is unavailable):
SMOKE_ADMIN_TOKEN="$ADMIN_TOKEN" COMETAPI_API_KEY="$COMETAPI_API_KEY" npm run smoke -- \
  --base-url https://api.costimplodeai.com --stage 3b --lane cometapi
```

The script (`scripts/smoke.mjs --stage 3b`) runs these checks:

1. `/health` responds; `/admin/control` shows master mode `normal` and launch
   `standby` or `live` (anything else stops the run before changes).
2. Finds or creates the active `smoke` workspace and sets `public_stats_enabled = 0`.
3. Saves both provider keys through `PUT /admin/workspaces/:id/providers/:provider`.
   Expects `status = verified`, `model_count > 0`, and no key echoed back.
4. `/admin/health`: `ok = true`, both catalogs loaded with models. If a key or a
   catalog fails, the script stops here; launch state is not changed.
5. Sets workspace mode `auto`, flips launch to `live`, and checks
   `/v1/health/gateways` and `/v1/models`.
6. Sends a small `aetherius/auto` request. Expects `200`, `x-ci-provider: native1api`,
   `x-ci-lane: primary`, `x-ci-failover: 0`, `x-ci-cache: miss`, a tier header, and
   answer text.
7. Sends the identical request again. Expects `x-ci-cache: hit`, the same model,
   and the same answer (Level 1 cache).
8. Failover check: flips the workspace mode to `cometapi_only` and sends one
   request on an explicit CometAPI model (the first model when both catalogs list
   it, else another shared model, else any listed CometAPI model). Expects
   `x-ci-provider: cometapi`, `x-ci-lane: backup`, `x-ci-failover: 0`. Flips back
   to `auto` and sends one more auto request: expects Native1API primary again.
9. While live: `/v1/public/stats` has the expected shape with `launch_state: live`,
   and `/v1/public/health` shows both lanes available with models.
10. Always restores the launch state and workspace mode found at the start
    (Standby and `auto` during Phase 3), checks the restore, and when the restored
    state is Standby checks that chat is refused again (`503 gateway_standby`).
11. Polls `GET /admin/workspaces/:id/usage` for up to 30 s until all four request
    events are in D1: the primary request, the cache hit (`cache_hit: true`,
    `cache_tier: 1`, `cost_usd: 0`), the CometAPI-only request, and the auto
    request after the flip back.
12. `/v1/public/feed` has no item from this run (smoke workspace is not public).

Expected: `3B smoke: N passed, 0 failed` and exit code 0. If a check fails while
live, the script still restores launch state and workspace mode. Fix the cause,
then rerun 3B.

With `--lane cometapi` the checks differ in these places: control preflight allows
master mode `normal` or `force_cometapi_only`; only the CometAPI key is saved;
admin health and `/v1/health/gateways` need only the CometAPI catalog and lane;
`/v1/models` must list CometAPI models only; workspace mode is set to
`cometapi_only`; the auto request expects `x-ci-provider: cometapi` and
`x-ci-lane: backup`; the failover flip is skipped and replaced by an explicit
CometAPI model request; public health needs only the CometAPI lane; and the
usage poll expects three events. Expected: `3B smoke: 28 passed, 0 failed`.

### 6.2 Operator checks after 3B passes

- **Tail logs in R2:** list today's objects under `logs/YYYY/MM/DD/` in
  `ci-primary-logs` (UTC date). Open one and scan for key patterns (`ci_live_`,
  `Bearer`, `sk-`). Expect zero matches. `wrangler r2 object` has no list
  command in Wrangler 4.176; use an R2 binding or the S3 API to list.
- **Public stats and feed:** `GET /v1/public/stats` and `GET /v1/public/feed`.
  The smoke workspace is excluded, so no smoke request appears there. When real
  public workspaces exist, only their requests appear.
- **Workspace usage:** `GET /admin/workspaces/<smoke id>/usage` shows the smoke
  events (four with `--lane auto`, three with `--lane cometapi`) and the
  workspace counters.

### 6.3 Attach `api.costimplodeai.com` (done 2026-12-23)

1. In `workers/gateway/wrangler.jsonc`: `"workers_dev": false` and
   `"routes": [{ "pattern": "api.costimplodeai.com", "custom_domain": true }]`.
2. In `workers/tail/wrangler.jsonc`: `INGEST_URL` is
   `https://api.costimplodeai.com/__internal/ingest`.
3. Redeploy Tail, then Gateway:

   ```sh
   export CLOUDFLARE_EMAIL="michael@botvibe.ai" CLOUDFLARE_API_KEY="$CLOUDFLARE_GLOBAL_KEY" CI=1
   npx wrangler deploy -c workers/tail/wrangler.jsonc
   npx wrangler deploy -c workers/gateway/wrangler.jsonc
   ```

   This adds one new proxied DNS record (`AAAA api.costimplodeai.com 100::`) and
   nothing else. Do not touch the root or `www` records.
4. Cloudflare Bot Fight Mode on the `costimplodeai.com` zone must be off:
   `PUT /zones/<zone>/bot_management` with `{"fight_mode": false}`. Bot Fight
   Mode cannot be skipped by WAF custom rules, and it challenged requests to the
   new proxied `api` host (`cf-mitigated: challenge`, HTTP 403). The root A/AAAA
   records are DNS-only to Google Frontend (`proxied: false`), and
   `api.costimplodeai.com` is the only proxied record in the zone, so this does
   not put the existing site behind Cloudflare.
5. Run 3B again against the new address (`--lane auto` with both keys, or
   `--lane cometapi` for a CometAPI-only start; see 6.1).
6. Confirm `https://api.costimplodeai.com/health` returns 200, Tail logs still
   land in R2, and `GET /v1/public/stats` works on the new address. Confirm the
   root and `www` records are unchanged. Do not run 3A on this stack again.

### 6.4 Run on CometAPI only, then switch back to Native1API

- CometAPI-only start (launch stays `standby` until the owner flips it):
  `POST /admin/control/master-mode` with `{"master_mode":"force_cometapi_only"}`.
  Customers still need a CometAPI key. Workspaces with only a Native1API key get
  `backup_key_missing` while this master mode is on.
- Back to Native1API when it is funded and healthy:
  `POST /admin/control/master-mode` with `{"master_mode":"normal"}`, then run 3B
  with `--lane auto` on `https://api.costimplodeai.com`. If it fails, set
  `force_cometapi_only` again.
- Tiers: CometAPI auto-tier seeds are in `packages/core/src/data/tier-seeds.ts`.
  Review them before launch is flipped to `live`.

## Rollback

- Flip launch to `standby` or `maintenance` with `POST /admin/control/launch`.
  The next request is refused. Resources stay in place.
- Or redeploy the previous Worker version (`npx wrangler rollback -c workers/<w>/wrangler.jsonc`).
- Do not delete resources as a rollback step.

## Verified state (2026-12-22 and 2026-12-23)

- Workers Paid active ($5/month).
- R2 activated (`R2_PAID`, $0 base, 10 GB/month free tier); bucket `ci-primary-logs`
  created with the 90-day `logs/` lifecycle rule.
- All `ci-primary-*` resources created; rerun of the provisioning script skipped
  every existing item.
- Schema `0001_init.sql` applied to `ci-primary-db`.
- Six Workers deployed: `ci-primary-tail`, `ci-primary-state`, `ci-primary-vault`,
  `ci-primary-async`, `ci-primary-aetherius`, `ci-primary-gateway` (test address
  only).
- 3A smoke: 25/25 passed. Tail log objects observed in R2.
- 3B checks are in `scripts/smoke.mjs` (`--stage 3b`) and section 6 of this
  runbook.
- 3B attempted 2026-12-22 against the test address after both provider keys were
  saved: 9 passed, 1 failed. CometAPI key verified with models; the Native1API
  key check got HTTP 403 with a Cloudflare managed challenge page
  (`cf-mitigated: challenge`) from `https://native1api.com/v1/models`. The run
  stopped before flipping to Live. An unauthenticated `curl` to `native1api.com`
  gets the same challenge, so the blocker is Native1API's Cloudflare settings,
  not the key or the gate code.
- `api.costimplodeai.com` is not attached. Tail and Gateway still use the
  `workers.dev` test address.
- 2026-12-22 (later, with owner go): `native1api.com` zone changed. Bot Fight Mode
  is off (`fight_mode: false`) and a WAF custom skip rule `ci-primary-v1-skip`
  skips `bic` and `securityLevel` for
  `(http.host eq "native1api.com" and starts_with(http.request.uri.path, "/v1/"))`.
  `https://native1api.com/v1/models` answers JSON 401 (no challenge).
- 2026-12-22 (later): catalog discovery now also reads Native1API's public
  catalog `https://native1api.com/api/public/models` to fill prices and context
  (its `/v1/models` omits them), and keeps `Jev Group` decisions-only models out
  of auto routing (they reject `/v1/chat/completions`). Vault, Aetherius and
  Gateway redeployed. All 243 tests pass.
- 3B run 2026-12-22 after those fixes: 28 passed, 6 failed. Both provider keys
  verify and both catalogs load. The four auto requests pick `deepseek-v4-flash`
  on Native1API, get HTTP 402 `Insufficient balance`, and fail over to CometAPI
  (`failover: true`, reason `insufficient_balance`). Both keys report
  `balance_usd: 0` and a free-model pool of 10,000,000 tokens
  (`tokens_remaining: 10000000`); free `free/*` models work, but paid models need
  a USD wallet balance. 3B stays blocked until Native1API has a small USD
  balance. Launch state is restored to Standby and workspace mode is `auto`.
- 2026-12-23: CometAPI-only start enabled while Native1API is unavailable.
  - Catalog discovery now merges CometAPI's public catalog
    `https://api.cometapi.com/api/models` (prices, context, `model_type`) into
    `/v1/models`, and marks non-text/chat model types as non-chat (same as the
    Jev Group rule). CometAPI auto tiers use seeded preferred models in
    `packages/core/src/data/tier-seeds.ts`, because price-band picks chose
    models that spent a tiny token budget on reasoning or returned HTTP 503.
  - All 246 tests pass. Vault (`09e02ffd`), Aetherius (`89d92d81`), and Gateway
    (`6b9bc4e5`) redeployed.
  - 3B `--lane cometapi` on the test address: 28 passed, 0 failed.
  - Master mode set to `force_cometapi_only`; launch stays `standby`.
  - `api.costimplodeai.com` attached: Gateway custom domain, `workers_dev: false`,
    Tail `INGEST_URL` updated. DNS diff: only `AAAA api.costimplodeai.com 100::`
    added (proxied); root A/AAAA and all other records unchanged.
  - `costimplodeai.com` zone Bot Fight Mode set to off (`fight_mode: false`)
    because it challenged `/health` and API clients on the new API host. The `api`
    host was the only proxied record in the zone.
  - 3B `--lane cometapi` on `https://api.costimplodeai.com`: 28 passed, 0 failed.
  - Operator checks: `/v1/public/stats` all-time 0 requests (smoke excluded),
    `/v1/public/feed` 0 items, smoke workspace usage shows the CometAPI events
    ($0.000166 spent today), R2 `logs/2026/12/23/` objects exist and the opened
    sample had 0 matches for `ci_live_`, `Bearer`, `sk-`.
  - Open: owner review of the CometAPI tier seeds; Native1API top-up and repair
    before master mode returns to `normal` and 3B `--lane auto` is rerun; launch
    flip to `live` waits for owner go.
