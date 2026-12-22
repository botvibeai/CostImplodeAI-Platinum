# First deploy runbook (Phase 3)

Deploy the primary CostImplodeAI Platinum backend (`ci-primary-*`) on Cloudflare.
This runbook follows design §22. Do not touch existing Workers, the root or
`www` DNS records of `costimplodeai.com`, or the Whop offer.

Account: `238d310f3765a8e468d03595522a0404` (Michael@botvibe.ai's Account).
Zone: `costimplodeai.com`. Never use the other account ("Latenode").

## Two gates

- **3A - Standby smoke (no provider keys needed):** health, admin auth, workspace
  and key creation, provider-key save path with a fake key (expected to fail
  verification), Standby refusal, public stats shape.
- **3B - Live smoke (needs both provider keys verified):** catalogs loaded from
  both providers, a real request on Native1API, a Level 1 cache hit, a failover
  check, attach `api.costimplodeai.com`, Tail logs in R2, public stats updated.

Run 3A always. Run 3B only when `NATIVE1API_KEY` and `COMETAPI_KEY` are saved in
Settings -> Project settings -> Secrets (or entered through the admin API at
test time). Otherwise 3B moves to Phase 8.

Live smoke uses one separate workspace named `smoke` with `public_stats_enabled = 0`.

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

Telemetry check after the run: Tail batches land in R2 `ci-primary-logs` under
`logs/YYYY/MM/DD/<timestamp>-<batchId>.jsonl`. Log lines are redacted before they
reach R2.

## 6. 3B - Live smoke and `api.costimplodeai.com` (deferred until keys exist)

Do this only when both `NATIVE1API_KEY` and `COMETAPI_KEY` are saved in Settings
-> Project settings -> Secrets. Never paste keys in chat.

1. Save and verify both keys for the `smoke` workspace through the admin API (or
   the console when it exists):

   ```sh
   curl -X PUT "$BASE/admin/workspaces/$WS/providers/native1api" \
     -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
     -d '{"api_key":"<NATIVE1API_KEY>"}'
   curl -X PUT "$BASE/admin/workspaces/$WS/providers/cometapi" \
     -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
     -d '{"api_key":"<COMETAPI_KEY>"}'
   ```

   Use a shell variable or stdin so the key is not left in history. Expect
   `status: "verified"` and `model_count > 0` for both.
2. Check `/admin/health`: both catalogs loaded, `ok: true`.
3. Flip launch to `live` through `POST /admin/control/launch` and create a client
   key for the `smoke` workspace. Send a small non-streaming chat request on
   Native1API, send it again for a Level 1 cache hit (`x-ci-cache: hit`), and run
   a failover check. Flip launch back to `standby` when done.
4. Attach the hostname. In `workers/gateway/wrangler.jsonc` set
   `"workers_dev": false` and add:

   ```jsonc
   "routes": [{ "pattern": "api.costimplodeai.com", "custom_domain": true }]
   ```

   In `workers/tail/wrangler.jsonc` set `INGEST_URL` to
   `https://api.costimplodeai.com/__internal/ingest`. Redeploy Tail, then Gateway.
   This adds one new DNS record for `api.costimplodeai.com` and nothing else.
5. Repeat the 3A smoke against `https://api.costimplodeai.com`, then confirm Tail
   logs in R2, public stats updated, and `/v1/public/feed` shows only public
   workspaces.

## Rollback

- Flip launch to `standby` or `maintenance` with `POST /admin/control/launch`.
  The next request is refused. Resources stay in place.
- Or redeploy the previous Worker version (`npx wrangler rollback -c workers/<w>/wrangler.jsonc`).
- Do not delete resources as a rollback step.

## Verified state (2026-12-22)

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
- 3B not run: provider keys are not saved yet. `api.costimplodeai.com` is not
  attached.
