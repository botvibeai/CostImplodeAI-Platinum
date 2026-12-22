# Telemetry schema (v1)

CostImplodeAI Platinum records two versioned shapes. Both carry `v: 1`.
Source types live in `packages/core/src/events.ts`. This file is the reference
for dashboards, exports, and future EvoAgentX QC agents (design section 14.3).

Rules for every record:

- No prompt text, no answer text, no API keys, no workspace names, no emails, no IPs.
- Redaction runs before a record is queued or stored (`redactString` / `redactValue`).
- Timestamps are Unix milliseconds in UTC.
- Unknown future fields must be ignored by readers.

## 1. Request event (`request_event`, v1)

Queued by the Router on `ci-primary-events` for every finished request and
consumed by the Async Worker. One message body = one `RequestEventV1`.

| Field | Type | Notes |
|---|---|---|
| `id` | string | `evt_...`; primary key of `request_events`; idempotency key |
| `v` | `1` | schema version |
| `requestId` | string | `req_...`; also sent as `x-request-id` to the client |
| `workspaceId` | string | internal workspace id (`ws_...`) |
| `ts` | number | request start time (ms) |
| `requestedModel` | string | model the client asked for, or `aetherius/auto` |
| `tier` | `"economy" \| "balanced" \| "frontier" \| null` | set for auto routes only |
| `baselineModel` | string \| null | explicit: the requested model; auto: the frontier reference (most expensive paid SLA model in the primary catalog at request time) |
| `finalProvider` | `"native1api" \| "cometapi" \| null` | provider that served or last failed the request |
| `finalModel` | string \| null | model actually called |
| `lane` | `"primary" \| "backup" \| null` | lane of the final candidate |
| `outcome` | `"ok" \| "failed" \| "stream_interrupted" \| "client_cancelled"` | finished state |
| `statusCode` | number \| null | HTTP status returned to the client |
| `usage.promptTokens` | number | prompt tokens |
| `usage.completionTokens` | number | completion tokens, excluding reasoning tokens |
| `usage.reasoningTokens` | number | reasoning tokens, billed at the output rate |
| `costUsd` | number | provider cost, 6 decimals; `0` on cache hits, failures, and cancelled streams |
| `baselineUsd` | number | cost at the baseline model's price; `0` when the price is unknown or the request failed |
| `savedUsd` | number | `baselineUsd - costUsd`; may be negative (honest savings) |
| `latencyMs` | number | start to finish |
| `attempts` | `RequestEventAttempt[]` | one entry per provider attempt (max 2) |
| `failover` | boolean | true when more than one lane was needed |
| `failoverReason` | string \| null | first failure reason (`http_500`, `rate_limited`, `soft_error`, `timeout`, `stream_broken`, ...) |
| `cacheTier` | `0 \| 1 \| 2 \| 3` | 0 none, 1 exact (Level 1), 2 semantic, 3 prefix guard |
| `cacheHit` | boolean | true when the answer came from cache |
| `tokensSaved` | number | tokens served from cache; `0` otherwise |
| `isPublic` | boolean | workspace `public_stats_enabled` at queue time |
| `colo` | string \| null | Cloudflare colo code |
| `meta` | object \| null | optional extra flags, e.g. `{ "pricing_unknown": true }` or `{ "errorCode": "gateway_standby" }` |

`RequestEventAttempt`:

| Field | Type | Notes |
|---|---|---|
| `provider` | `"native1api" \| "cometapi"` | lane provider |
| `model` | string | model tried on that lane |
| `outcome` | `"ok" \| "failed" \| "blocked"` | `blocked` = mode changed before the call |
| `status` | number \| null | upstream HTTP status when one was received |
| `errorCode` | string \| null | stable error code for a failed attempt |
| `latencyMs` | number \| null | attempt duration |
| `retryAfterSec` | number \| null | provider reset hint when present |

### Storage and rollups

The Async queue consumer (`workers/async/src/ingest.ts`):

1. Validates the message; invalid messages are acked and dropped.
2. Skips duplicate `id` values (pre-check plus `UNIQUE` constraint).
3. In one D1 batch: inserts the row into `request_events`, adds counters to
   `rollups_hourly` and `rollups_daily` (workspace scope always, global scope
   only when `isPublic = true`), and — for public events — updates the single
   `public_stats` row (`id = 1`).
4. `best_*` and `worst_*` in `public_stats` only consider events with
   `outcome = "ok"` and `baselineUsd > 0`. Percentages are `saved / baseline`
   rounded to 2 decimals; negative savings are allowed.

The public dashboard reads only global rollups (`scope = 'global'`) and the
`public_stats` row. The public feed reads the last 25 public events with
`outcome = "ok"` and never returns ids, workspace names, prompts, or answers.

## 2. Tail batch (`tail_batch`, v1)

Built by the Tail Worker (`ci-primary-tail`) from Cloudflare Tail events, posted
to `POST https://api.costimplodeai.com/__internal/ingest` with header
`x-ci-tail-token`, forwarded by the Gateway to the Async Worker, and stored in
R2 `ci-primary-logs` as JSONL at `logs/YYYY/MM/DD/<timestamp>-<batchId>.jsonl`
(retained 90 days).

Batch:

| Field | Type | Notes |
|---|---|---|
| `v` | `1` | schema version |
| `batchId` | string | `tb_...` (or test ids); `[A-Za-z0-9_-]{1,64}` |
| `sentAt` | number | batch build time (ms) |
| `records` | `TailRecordV1[]` | max 500 per batch |

`TailRecordV1`:

| Field | Type | Notes |
|---|---|---|
| `v` | `1` | schema version |
| `script` | string | Worker name, e.g. `ci-primary-gateway` |
| `outcome` | string | Tail outcome (`ok`, `exception`, ...) |
| `ts` | number | event timestamp (ms) |
| `method` | string \| null | HTTP method |
| `path` | string \| null | path only; query string is stripped |
| `colo` | string \| null | Cloudflare colo code |
| `status` | number \| null | response status when present |
| `logs` | `{ ts, level, text }[]` | max 20 lines, each redacted and clipped to 500 characters |
| `exceptions` | `{ name, message }[]` | max 10, messages redacted and clipped to 500 characters |

Headers are never copied into a Tail record. Log lines and exception messages
pass through `redactString` twice: once in the Tail Worker and again in Async
before the R2 write.

The Tail Worker also writes one Analytics Engine data point per trace item to
`ci_primary_metrics` (`blobs: [script, outcome, path]`, `doubles: [1]`,
`indexes: [script]`). R2 failures never affect request handling.

## 3. Versioning

- Additive fields are allowed without a version bump only if readers can ignore them.
- Breaking changes create `v: 2` on the affected shape; `v: 1` readers skip
  messages with an unknown `v`.
- Update this document and `packages/core/src/events.ts` in the same change.
