# CostImplodeAI Platinum — Platform Design

| | |
|---|---|
| Status | Draft for owner approval |
| Date | 2026-12-22 |
| Owner | BotVibe AI LLC (Michael Large) |
| Repo | `botvibeai/CostImplodeAI-Platinum` (new, public) |
| Cloudflare account | Michael@botvibe.ai's Account (`238d310f3765a8e468d03595522a0404`) |
| Source | Planning discussions Topics 1–9 (this document) plus the attached "CostImplodeAI Next-Gen Arbitrage Blueprint" |

---

## 1. Intent and why

CostImplodeAI Platinum is a new, separate, enterprise-grade platform for cutting AI API spend. It is a bring-your-own-key (BYOK) gateway. A customer signs up at Native1API.com (primary) and CometAPI.com (backup), connects both keys, and sends AI requests through one OpenAI-compatible endpoint. Every request goes to Native1API first. If Native1API fails, is rate-limited, times out, or is cooling down, the request automatically retries on CometAPI. The customer keeps their own provider accounts, keys, and prices.

Why we build it:

- The current `costimplodeai.com` sells a one-time $299 Latenode template on Whop, with optional $299/month maintenance. It stays live and untouched.
- The blueprint describes a recurring product: automatic savings on every request, failover, budget protection, a public live savings board, a private workspace console, and three plans.
- The owner wants the backend built first, tested as we go. The landing site, public dashboard, and console follow. The new site must match the current site's dark-and-orange enterprise look and must be built from plug-in sections so new sections are easy to add.
- Past agent work added unrequested things and touched the wrong parts. This document is the scope fence.

---

## 2. Goals, non-goals, anti-goals

### Goals (first release, in order)

- **G1.** Primary backend stack ("primary set") built and tested first: six Workers — Gateway, Router, Vault, State, Async, Tail — with Native1API primary, CometAPI backup, workspace and operator switches, encrypted keys, budgets, Level 1 cache, saved logs and analytics.
- **G2.** Easy flip-on: the gateway can sit in Standby while Native1API is funded, then go Live on one command, with no redeploy.
- **G3.** Cache Levels 2 and 3 added before launch.
- **G4.** Landing site, docs, Native1API and CometAPI pages, SEO and GEO files, installable PWA.
- **G5.** Public dashboard at `dash.costimplodeai.com`: a shareable, viral shop window with real numbers only.
- **G6.** Private console at `console.costimplodeai.com`: email-code sign-in, onboarding, key management, routing, budgets, usage, and an operator area.
- **G7.** Professional public repo: docs, tests, CI, security policy, clean history, no secrets.
- **G8.** A clean clone path to a secondary stack (`ci-secondary-*`) after primary is complete.
- **G9.** Telemetry schema ready for future EvoAgentX QC agents. They may read data and propose changes. They never change production on their own.

### Non-goals for the first release

- No change to the existing `costimplodeai.com` site, its Whop offer, its hosting records, or any existing Worker.
- No billing or checkout in this build (Stripe, PayPal, crypto come later).
- No async batches, no `/v1/responses`, no MCP add-on, no 20 language routes, no EvoAgentX agents yet.
- No semantic cache or prefix guard before Phase 4. Level 1 only in the first backend build.
- No internal architecture or formulas on the public landing page. Internals live in `/docs`.
- No waitlist form. "Start free" turns on with the console.
- No open CORS.

### Anti-goals

- No fake, demo, or seeded numbers in production or on the public dashboard.
- No secrets, keys, or prompt text in logs, git, or events.
- No path around the manual switch or the launch state.
- No code fork for the secondary stack.
- No changes outside `ci-primary-*` resources, new subdomains, and the new repo.

---

## 3. Confirmed decisions (owner)

| Topic | Decision |
|---|---|
| Build approach | Backend first ("primary set"). One stack now. Clone the secondary stack later from the same code. |
| Primary / secondary lanes | Native1API = primary (main gateway). CometAPI = backup for Native1API downtime. |
| Switch design | Workspace mode (Auto / Native1API only / CometAPI only) plus an operator master switch (Normal / Force Native1API only / Force CometAPI only). |
| Two-key rule | Auto needs both provider keys connected and verified. One key only = that lane only, with a notice. |
| Launch control | Standby / Live / Maintenance. Default at deploy: Standby. Flip to Live in one command (later one click in the console). |
| Site pages | Dedicated Native1API page and CometAPI page. Users sign up for both. Wording: Native1API is the main gateway; CometAPI is the backup for Native1API downtime. |
| Existing site | 100% new build. Do not touch, copy, or mix with `costimplodeai.com`, its files, records, or offer. |
| Cloudflare account | Michael@botvibe.ai's Account (`238d310f3765a8e468d03595522a0404`). Existing Workers stay untouched. |
| Hostnames | `api.` Gateway, `app.` landing site, `dash.` public dashboard, `console.` private panel. All new subdomains, created only on the owner's go. |
| Logging | A Tail Worker saves logs and analytics. |
| Cache order | Level 1 (exact) in the first backend build. Levels 2 (semantic) and 3 (prefix guard) before launch. |
| MCP | Thin later add-on at `/mcp` on the API host. Same user key, same checks, no admin tools. |
| Public numbers | Real data only. Lowest saving shown on purpose. No cherry-picking. |
| SEO / GEO | SEO plus GEO files: `llms.txt`, `llms-full.txt`, crawler rules, sitemap, structured data. |
| PWA | Installable site and dashboard. |
| Logos | Owner supplied five variations (mark, stacked lockup, horizontal lockup, wordmark, wordmark with tagline "Built to Implode Inefficiency."). |
| License | "All rights reserved, BotVibe AI LLC" (public to read, not open source), unless the owner changes it. |
| Secondary stack | Manual switchover, separate data. Built only after primary is complete and smoke-tested. |
| CometAPI link | Owner's affiliate link `https://www.cometapi.com/?ref=ciaiv1` is used for CometAPI sign-up links, with a visible affiliate disclosure. |
| Provider logos | CometAPI and Native1API logos supplied by the owner for the dedicated gateway pages and related wording. Real files go in `assets/brand/providers/`. |
| Next step after design | Write this design doc (no app code, no Cloudflare) until the owner approves and says "build". |

---

## 4. Verified facts and constraints

### 4.1 Cloudflare and DNS facts (checked 2026-12-22, read-only)

- Project secrets `CLOUDFLARE_ACCOUNT_ID` (matches the selected account) and `CLOUDFLARE_GLOBAL_KEY` exist. The global key works with the owner email `michael@botvibe.ai` (header auth).
- The `costimplodeai.com` zone is active in Michael@botvibe.ai's Account.
- Nameservers: `gina.ns.cloudflare.com`, `kobe.ns.cloudflare.com`.
- The current site's root A records point to Google Frontend (`216.239.32–38.21`). The site is Google-hosted, not Cloudflare-hosted. Do not change these records.
- `dash.costimplodeai.com` and `api.costimplodeai.com` do not exist yet.
- The account already hosts many Workers (`native1api-core`, `botvibe-corporate`, `latenode-partners`, `solar4u-dallas-production`, and others). None of them may be touched.
- Another Cloudflare account named "Latenode" exists. Do not use it.
- The connected Cloudflare app token cannot list zones (403, code 9109). Use the global key (email + key headers) or `wrangler` with the API token for deploys.

### 4.2 Platform constraints

- **Workers Paid plan** is required for Tail Workers (Cloudflare docs: Tail Workers are available on Workers Paid and Enterprise). Confirm the account plan before Phase 3.
- **Tail Workers** run `tail(events, env, ctx)` after each producer invocation. They can use bindings (for example Analytics Engine) and send HTTP requests. They are billed by CPU time.
- **Secrets Store** (open beta): one store per account, up to 100 production secrets. Only platform master keys go there. Per-customer provider keys are encrypted and stored in D1.
- **Durable Objects** with SQLite storage. Use the declarative `exports` config field for DO classes.
- **Workers RPC** (`WorkerEntrypoint`) for internal calls; service-binding `fetch()` for the streaming route call from Gateway to Router.
- **Vectorize** is new for this account. Use one index only, added in Phase 4.
- **Resend** is connected. Sending domain: `mail.costimplodeai.com` (new DNS records only).
- Node 24 / npm 11 in the build environment. npm workspaces.

### 4.3 Provider facts (from live pages, 2026-12-22)

- **Native1API.com** (primary): OpenAI-compatible at `https://native1api.com/v1` (`/chat/completions`, `/responses`, `/models`). 50+ models (45 active catalog models) from Anthropic, OpenAI, Gemini, DeepSeek, xAI, Kimi, GLM, plus `free/*` models. Prepaid USD wallet, no idle monthly fee. Owned by BotVibe AI LLC.
- **CometAPI.com** (backup): OpenAI-compatible at `https://api.cometapi.com/v1`. 500+ models including image, video, and audio. Console and API keys at `cometapi.com/console`.
- **CometAPI sign-up link:** the owner's affiliate link `https://www.cometapi.com/?ref=ciaiv1`. Every CometAPI sign-up button on the site, docs, and console uses it. Links carry `rel="sponsored nofollow noopener"` and sit beside one clear line: "Affiliate link. We may earn a commission at no extra cost to you."
- **Provider logos (owner supplied):** CometAPI — blue comet mark, and a horizontal wordmark with dark text designed for light backgrounds. Native1API — silver-blue "N" mark with circuit traces on dark, plus stacked and horizontal lockups on dark. Real files go in `assets/brand/providers/` before Phase 5.
- Exact model lists, prices, and capabilities must come from live discovery. Never hardcode model IDs as facts.

### 4.4 Catalog data sources and unknown fields

- **From live discovery:** model lists, prices, context size, and capabilities, fetched with a workspace provider key (`GET /v1/models`). Native1API's model list includes pricing. If a provider's `/v1/models` omits fields, the adapter may also read that provider's documented public catalog endpoint, with the same normalization.
- **From one overrides file:** facts discovery does not return live in `packages/core/src/data/provider-rules.ts` (versioned, reviewed): context price cliffs, prefix-cache rules (write multiplier, read multiplier, storage fee, minimum tokens, time limit), whether reasoning tokens bill as output, and ZDR flags. Each entry carries a source and a date.
- **Unknown price:** the model is left out of auto candidates and out of the frontier reference. Explicit requests still work; cost and savings record 0 with `pricing_unknown`.
- **Unknown cache rule:** Level 3 stays passive (no extra cache fields added, no claims about turning provider caching off).
- **First seed gate:** after the first live catalog discovery, the seeded tier lists (10.2) and the overrides file are committed as one data file for the owner to review. Nothing is applied silently. The owner approves the file before launch is flipped to Live.

### 4.5 Brand facts (from the live site's stylesheet)

- Background `#070709`; panels `#121216`, `#191920`, `#0E0E12`; text `#F5F5F7`, muted `#C4C4CC`; accent `#FF5A1F`, light orange `#FF733E`.
- Fonts: Archivo (headlines), Plus Jakarta Sans (body), JetBrains Mono (labels and code).
- Logo: red-orange hexagon burst with a center dot on black; wordmark `COSTIMPLODEAI`; tagline "Built to Implode Inefficiency."
- The UI accent must be sampled from the actual logo file so logo and buttons match.

---

## 5. Approaches considered

- **A. Backend-first, stack-parameterized monorepo (chosen).** Six small backend Workers with narrow jobs, one shared logic package, all names scoped by stack (`ci-primary-*`). Tested locally before any deploy. Front-end Workers (`web`, `dash`, `console`) plug in later. The secondary stack is a config-only clone.
  - Why: matches "primary stack now, clone secondary later"; keeps the master key and switch logic out of the public Worker; lets each part be tested alone; lets the Tail Worker watch every Worker.
- **B. One Worker with modules (rejected).** The Router inside the Gateway and the Vault inside the Router would put the master key and switch logic in the public Worker. Harder to clone cleanly.
- **C. Landing site first (rejected by owner).** Backend first.

---

## 6. Hard boundaries (what we never touch)

- The new build lives only in the new repo and in new Workers named `ci-primary-*` (and `ci-secondary-*` for the later clone).
- Every existing Worker stays as it is. Nothing is renamed, reused, or edited.
- `costimplodeai.com` and `www` stay as they are: files, Google hosting records, Whop offer. No edits, no copying, no mixing.
- New addresses only when deploying: first `api.costimplodeai.com` (after smoke tests), then `app.`, `dash.`, `console.` later. New DNS records only. No change to existing root or `www` records.
- No old CostImplodeAI code, data, keys, or config is reused.
- Nothing is created, edited, deployed, or changed on Cloudflare or GitHub without the owner saying go for that phase.

---

## 7. Terminology

- **Worker:** a small program that runs on Cloudflare's servers.
- **Stack:** one complete copy of all Workers and storage, named `primary` or `secondary`.
- **Primary stack / primary set:** the six backend Workers built now (`ci-primary-*`).
- **Lane:** a provider path. Primary lane = Native1API. Backup lane = CometAPI.
- **Workspace:** one customer account (used everywhere instead of "tenant").
- **Gateway mode:** which lane requests may use: `auto`, `native1api_only`, `cometapi_only`.
- **Operator master switch:** operator override on top of every workspace: `normal`, `force_native1api_only`, `force_cometapi_only`.
- **Launch state:** whether the service is open: `standby`, `live`, `maintenance`.
- **Soft error:** a 200 OK reply that is actually an error (error body, no choices, or known error text).
- **Frontier reference:** the baseline model used to value savings on auto-routed requests.
- **ControlPlane / WorkspaceState:** the two Durable Objects (Cloudflare single-copy live records). A Durable Object is one live record that every request sees the same way.

---

## 8. Architecture

### 8.1 Worker map

**Backend — primary set (built first; 6 Workers)**

| Worker | Name | Public? | Job |
|---|---|---|---|
| Gateway | `ci-primary-gateway` | Yes, `api.costimplodeai.com` | Front door: client auth, launch and mode check, plan/rate/budget checks, streaming pass-through, admin commands, tail ingest path, public read endpoints |
| Router | `ci-primary-aetherius` | No (internal only) | Traffic cop: tier scoring, model and lane selection, Level 1 cache, provider calls, failover, cooldowns, cost and savings, events |
| Vault | `ci-primary-vault` | No (internal RPC only) | Key safe: encrypt, decrypt in memory, verify provider keys, refresh catalogs |
| State | `ci-primary-state` | No (Durable Objects + internal) | `ControlPlane` DO (launch state, master mode) and `WorkspaceState` DO (mode, budgets, rate limits, spend, cooldowns, settings) |
| Async | `ci-primary-async` | No (internal ingest + queue consumer) | Back office: queue consumer for request events, D1 events and rollups, public stats, R2 log files |
| Tail | `ci-primary-tail` | No (Tail Worker) | Flight recorder: receives every Worker's logs and outcomes, cleans them, writes counts to Analytics Engine, forwards detail to Async via Gateway |

**Front end — built in later phases (3 Workers)**

| Worker | Name | Host | Phase |
|---|---|---|---|
| Web | `ci-primary-web` | `app.costimplodeai.com` | 5 |
| Dashboard | `ci-primary-dash` | `dash.costimplodeai.com` | 6 |
| Console | `ci-primary-console` | `console.costimplodeai.com` | 7 |

Total when all phases are done: 9 Workers.

```
Caller → Gateway → Router → Native1API (primary lane)
                    │   └──→ CometAPI (backup lane only)
                    ↕ Vault (keys)   ↕ State (switches, budgets, cooldowns)
Every Worker → Tail Worker → Async Worker → R2 logs, D1 totals, public numbers
```

### 8.2 Responsibilities and reach (least access)

| Worker | Does | Can reach |
|---|---|---|
| Gateway | Client key auth (`ci_live_...`), launch state check, body checks, limits, forwards to Router via service binding, returns the response, admin API (`/admin/*`), tail ingest (`/__internal/ingest`), public read routes (`/v1/public/*`), `/v1/models`, `/v1/health/gateways`, `/health` | D1 (`workspaces`, `api_keys`, `public_stats` read), ControlPlane DO, WorkspaceState DO, Router (service binding), Vault (service binding), Async (service binding), KV config, Queue producer |
| Router | Scores auto prompts, plans routes, checks launch state and mode again before each upstream call, Level 1 cache (later Level 2 and 3), decrypts keys via Vault, calls providers, judges soft errors, fails over, records cooldown and spend, queues events | KV config (catalog), KV cache, ControlPlane DO, WorkspaceState DO, Vault (decrypt RPC), Queue producer, Vectorize + Workers AI (Phase 4), D1 read of `provider_catalog` as catalog fallback |
| Vault | Saves provider keys (envelope encryption), verifies keys against provider `/v1/models`, refreshes the catalog, decrypts keys in memory for Router | D1 (`provider_credentials`, `provider_catalog`), Secrets Store master key, provider `/v1/models`, KV config (catalog write) |
| State | Owns `ControlPlane` and `WorkspaceState` Durable Objects; writes the `control` display copy to KV | KV config |
| Async | Queue consumer (`request_event`): insert event, update hourly/daily rollups and `public_stats`; ingest handler: write cleaned Tail batches to R2 | D1 (events, rollups, `public_stats`, `provider_catalog` read), R2, Queue consumer |
| Tail | Cleans logs, writes counts to Analytics Engine, forwards batches to Gateway ingest | Analytics Engine, `INGEST_URL`, `TAIL_INGEST_TOKEN` |

### 8.3 Request flow (chat completion)

1. **Gateway:** parse, auth client key by SHA-256 hash lookup in D1, check launch state (authoritative ControlPlane read), validate body (JSON, messages, model, under 1 MB), handle `x-ci-latency-tolerance: async-24h` with 501 `not_enabled`, run `WorkspaceState.admitRequest` (plan request cap, daily/monthly budget caps, per-minute rate limit).
2. **Gateway → Router** via service binding (`POST /route`) with a request envelope. Router returns a streaming or JSON response.
3. **Router:** re-read ControlPlane (launch state) and resolve effective mode (operator master override, else workspace mode).
4. **Level 1 cache check** (if eligible): hit → record and return; miss → continue.
5. **Plan the route:** explicit model lookup in catalogs, or auto tier scoring and candidate selection.
6. **For each candidate in order** (max 2, one per lane): re-check mode guard, get key via Vault decrypt, call provider with timeout, judge the response. On failure: record cooldown, next candidate.
7. **On success:** record spend and queue a `request_event`; return JSON or stream with headers.
8. **On exhaustion:** return one structured error; queue a failed event.
9. **Async:** consumes events, inserts idempotently, updates rollups and public stats.

### 8.4 Enforcement at execution time

- Launch state and effective mode are checked in the Gateway before forwarding, and again in the Router immediately before each upstream provider call.
- The backup call is refused in code whenever the effective mode does not allow CometAPI. The primary call is refused when the effective mode is `cometapi_only`.
- The KV copy of control state is for display only (site, dashboard). It is never used for enforcement.
- Unit tests cover every combination of launch state × workspace mode × operator master.

### 8.5 Redundancy — only where needed

- **Skip, never block:** Level 1 cache unavailable → route normally. Level 2 (Vectorize or Workers AI) down or slower than 1 second → route normally.
- **Catalog fallback:** if the KV catalog is missing, the Router reads `provider_catalog` from D1 and refills KV.
- **Fail closed on control state:** if the ControlPlane cannot be reached, return 503. Never guess the switch.
- **Logging never blocks a request:** Queue or Tail ingest failure never fails the request; the miss is logged.
- **Not added:** no duplicate databases, no extra switch copies, no second cache path. The secondary stack (Phase 9) is the full-system backup.

---

## 9. Gateway lanes, modes, and launch switch

### 9.1 Two lanes

- **Primary: Native1API.com.** Main gateway. Every request goes here first. Base URL `https://native1api.com/v1`.
- **Backup: CometAPI.com.** Used only when Native1API fails, is rate-limited, times out, or is cooling down. In Auto mode it also covers an explicit model that Native1API does not list. Base URL `https://api.cometapi.com/v1`.
- Users sign up for both and connect both keys. All wording: Native1API is the main gateway; CometAPI is the backup for Native1API downtime.
- **Two-key rule:** Auto needs both keys connected and verified. With only Native1API verified, the workspace runs Native1API-only and the console says "Add your CometAPI backup key to turn on Auto." With only CometAPI verified, it runs CometAPI-only with the matching notice.

### 9.2 Workspace mode and operator master switch

- Workspace mode: `auto` (default), `native1api_only`, `cometapi_only`. Set by the workspace owner in the console (admin API before the console).
- Operator master switch: `normal` (workspace choices apply), `force_native1api_only`, `force_cometapi_only`. Overrides every workspace.
- Effective mode = operator master override if set, else workspace mode.
- **Auto:** try Native1API. On failure, mark it cooling and try CometAPI once. Stay on CometAPI while the cooldown lasts (sticky), so requests do not bounce.
- **Native1API only:** no CometAPI call, ever. Failure returns a clear error.
- **CometAPI only:** all requests go to CometAPI.

### 9.3 Launch switch (the "flip on")

- States: `standby` (default at deploy), `live`, `maintenance`.
- **Standby:** `/v1/*` returns 503 `gateway_standby`. Admin commands, `/health`, and `/v1/public/stats` still work. Site and dashboard say "Preparing to launch" and show no fake numbers.
- **Live:** traffic flows (subject to mode and limits).
- **Maintenance:** `/v1/*` returns 503 `gateway_maintenance` with a message the operator sets.
- **Flip on:** one admin command now, one click in the console later. Takes effect on the next request. No redeploy.
- Owned by the `ControlPlane` Durable Object (source of truth). A display copy is written to KV key `control`.
- Separate from the mode switch: launch = is the service open; mode = which lane requests use.

### 9.4 First-days funding flow

Deploy in Standby → add funds to Native1API → connect and verify both provider keys → run test requests (still refused by Standby) → flip to Live when ready → run real requests. If the Native1API balance runs low, flip to CometAPI only (workspace) or Maintenance (operator), or Force CometAPI only (master switch) until topped up.

---

## 10. Routing and failover

### 10.1 Model resolution

- `model: "aetherius/auto"` → auto tiers (10.2).
- Explicit model → looked up in both live catalogs:
  - **Auto mode:** Native1API first if it lists the model; then CometAPI if it lists it. If only CometAPI lists it, CometAPI is used directly. If neither lists it: 404 `model_not_found`.
  - **Native1API only / CometAPI only:** the model must be on that lane; else 404 `model_not_found` with a message naming the active mode.
  - If the model needs a lane whose key is missing: 400 `backup_key_missing` (for CometAPI) or `provider_key_missing`.

### 10.2 Auto tiers (deterministic, Phase 1)

- **Scoring inputs (no AI model):** estimated length, message count, code fences, math markers (numbers with operators, "prove", "derive", "calculate"), reasoning words ("analyze", "compare", "why", "step by step", "debug", "design", "architecture"), tool count, JSON/schema request, `max_tokens`.
- **Tiers:** `economy` (short routine: clean-up, extraction, classification, translation, simple Q&A), `balanced` (default: normal chat, summaries, moderate code), `frontier` (long context, multi-step reasoning, hard code, math proofs, tool-heavy agent loops).
- **Candidate selection:** each tier has a short, editable preferred model list, seeded from the live catalog on first discovery. If no preferred model is present, a price-band rule applies over paid catalog models: cheapest (economy), middle band (balanced), top band (frontier).
- **Every auto candidate must be:** a paid service-level model (never `$0` free or `-1` auto sentinels), at or above the tier's minimum context size, and present in the live catalog.
- **Try order in Auto mode:** best Native1API candidate first. Then on CometAPI: the same model if listed, else the best CometAPI candidate for that tier. If Native1API is cooling, start on CometAPI until the cooldown ends.
- **Forced modes:** candidates come only from the forced lane.
- **No candidates:** 503 `no_candidates`.
- Tier rules live in one data file in the core package and are unit-tested with sample prompts. After first live discovery, the seeded lists are committed for the owner's approval before launch goes Live. Future EvoAgentX QC agents may propose changes through review only.

### 10.3 What counts as a failure

| Event | Fail over? | Cooling? |
|---|---|---|
| No connection, DNS error, network error | Yes | Yes |
| No response / first content within 20 s (setting) | Yes | Yes |
| Stream stalls after commit (60 s without data, setting) | No — end stream with error event | Yes |
| 429 rate limit | Yes | Yes; until reset time if given |
| 500, 502, 503, 504 | Yes | Yes |
| Soft error (200 OK that is really an error) | Yes | Yes |
| Stream breaks before any content | Yes | Yes |
| 401, 403 (provider rejected the user's key) | Yes | No (key problem, not outage) |
| 402 or "insufficient balance" | Yes | No |
| 400, 422 (bad request, context too long) | No — return the provider error | No |
| 404 model missing on an auto candidate | Yes | No |
| 404 on an explicit model | No — return error | No |
| Client disconnect mid-stream | No | No (`client_cancelled`) |

Soft errors: a 200 body with an `error` field, missing or empty `choices`, or known error text such as "Connect timeout, please try again later", "upstream error", "service unavailable", "overloaded", "rate limit", "please try again later", "insufficient quota/balance".

### 10.4 Cooldowns, stickiness, limits

- At most two provider attempts per request: one Native1API, one CometAPI. No retry loops.
- Cooldown is tracked per workspace and provider in `WorkspaceState` (each user has their own provider account; one user's rate limit never moves another user).
- Cooldown length: base 15 s; doubles per consecutive failure up to 300 s. If the provider sends reset info (`Retry-After`, `x-ratelimit-reset-*`, `anthropic-ratelimit-*-reset`), use `max(backoff, reset)`, capped at 900 s.
- A success on that provider resets its failure count and clears its cooldown.
- While Native1API is cooling in Auto mode, requests start on CometAPI (sticky) until the cooldown ends.
- Forced lanes are tried once even if cooling; failure returns the error.
- A provider key failure (401/403/402) fails over but never cools the provider.

### 10.5 Streaming and soft-error rules

- **Non-streaming:** read the body, parse JSON. Exactly one of: good answer, soft error, failure.
- **Streaming (SSE, OpenAI format):** hold the client response until the stream commits.
  - **Commit point:** the first real content, role, or tool-call delta.
  - **Before commit:** an error event, error JSON, or known soft-error text cancels the upstream call, marks a failure, and tries the backup.
  - **After commit:** chunks stream straight to the client. If upstream breaks or stalls, emit one final SSE error event and record `stream_interrupted`. Never fail over after commit.
  - **Usage:** read from the final usage chunk if the provider sends one. Otherwise record 0 tokens and no savings. No guessed numbers.
- **Client disconnect:** abort upstream, record `client_cancelled`, no failover.

### 10.6 Cost, baseline, and savings

- **Cost:** from catalog prices in USD per 1M tokens: prompt × input price + completion × output price + reasoning × output price (reasoning treated as output unless the catalog says otherwise). Cached input tokens use cached input price when known. Stored to 6 decimals.
- **Baseline:**
  - Explicit model: the requested model's own price.
  - `aetherius/auto`: the **frontier reference** — the most expensive paid (SLA) model in the catalog at request time. Its name is stored on every event and shown next to savings.
- **Saved = baseline − cost.** It may be negative (for example, a pricier backup). Negative savings are shown honestly; the public "lowest saving" is real.
- **Cache hits:** cost $0, saved equals baseline.
- **Failed requests:** $0 cost, $0 saved.
- **Cache hits and Level 2/3:** each event records `cache_tier` (0 none, 1 exact, 2 semantic, 3 prefix), `cache_hit` (0/1), and tokens saved.

### 10.7 Headers and error shape

- Every response: `x-request-id`.
- Success also: `x-ci-provider` (`native1api` | `cometapi`), `x-ci-model`, `x-ci-lane` (`primary` | `backup`), `x-ci-failover` (`0` | `1`), `x-ci-cache` (`miss` | `hit` | `bypass`), `x-ci-tier` (`economy` | `balanced` | `frontier`, auto only).
- Error JSON: `{ "error": { "message": "...", "type": "ci_error", "code": "...", "param": null } }`.

| Code | HTTP | When |
|---|---|---|
| `invalid_api_key` | 401 | Missing, bad, or revoked client key |
| `invalid_request` | 400 | Bad JSON, missing messages or model |
| `payload_too_large` | 413 | Body over 1 MB |
| `plan_limit_reached` | 429 | Monthly plan request cap reached |
| `rate_limited` | 429 | Per-minute limit reached |
| `budget_exceeded` | 402 | Daily or monthly dollar cap reached |
| `model_not_found` | 404 | Model not in allowed catalogs |
| `backup_key_missing` | 400 | CometAPI needed but no verified CometAPI key |
| `provider_key_missing` | 400 | No key for the required lane |
| `provider_key_invalid` | 400 | Provider rejected the workspace's key (401/403) |
| `provider_insufficient_balance` | 402 | Provider reports no balance (402 / quota text) |
| `providers_unavailable` | 503 | All allowed lanes tried and failed |
| `no_candidates` | 503 | No auto candidate available on allowed lanes |
| `gateway_standby` | 503 | Launch state standby |
| `gateway_maintenance` | 503 | Launch state maintenance |
| `not_enabled` | 501 | Feature not built yet (`async-24h`, `/v1/responses`) |
| `internal_error` | 500 | Unexpected error (no secrets in message) |

---

## 11. Data and state

### 11.1 D1 tables (the permanent SQL record)

| Table | Key columns |
|---|---|
| `workspaces` | `id`, `name`, `slug`, `plan` (`free` \| `pro` \| `team`), `status`, `public_stats_enabled` (default 1), `created_at` |
| `api_keys` | `id`, `workspace_id`, `label`, `prefix` (display only), `key_hash` (SHA-256, unique), `status`, `created_at`, `last_used_at`, `revoked_at` |
| `provider_credentials` | `workspace_id`, `provider` (`native1api` \| `cometapi`), `ciphertext`, `iv`, `wrapped_dek`, `dek_iv`, `kek_version`, `key_hint` (last 4), `status` (`verified` \| `failed`), `verified_at`, `last_error`, timestamps; primary key (`workspace_id`, `provider`) |
| `provider_catalog` | `provider`, `model_id`, `display_name`, `input_usd_per_mtok`, `output_usd_per_mtok`, `cached_input_usd_per_mtok`, `context_window`, `max_output`, `capabilities` (JSON: tools, structured output, reasoning, vision, modalities), `cliffs` (JSON: context price jumps), `non_sla` (0/1 for `$0` free and `-1` sentinels), `raw`, `fetched_at`; primary key (`provider`, `model_id`) |
| `request_events` | `id`, `request_id`, `workspace_id`, `ts`, `requested_model`, `tier`, `baseline_model`, `final_provider`, `final_model`, `lane`, `outcome` (`ok` \| `failed` \| `stream_interrupted` \| `client_cancelled`), `status_code`, `prompt_tokens`, `completion_tokens`, `reasoning_tokens`, `cost_usd`, `baseline_usd`, `saved_usd`, `latency_ms`, `attempts` (JSON), `failover` (0/1), `failover_reason`, `cache_tier`, `cache_hit`, `tokens_saved`, `is_public` (0/1, copied from the workspace flag when queued), `meta` (JSON). No prompts or answers |
| `rollups_hourly` | `hour_ts`, `scope` (`global` \| `workspace`), `workspace_id`, requests, ok, failed, failovers, prompt_tokens, completion_tokens, cost_usd, baseline_usd, saved_usd, cache_hits_l1, cache_hits_l2, cache_hits_l3 |
| `rollups_daily` | `day` (UTC `YYYY-MM-DD`), `scope`, `workspace_id`, same counters |
| `public_stats` | One row: totals, cost, baseline, saved, `best_saved_usd`, `best_saved_pct`, `best_request_id`, `worst_saved_usd`, `worst_saved_pct`, `worst_request_id`, `updated_at`. Built only from events with `is_public = 1` |
| `audit_log` | `id`, `ts`, `actor`, `action`, `target`, `detail` (JSON) |

Global rollups count events with `is_public = 1` (public workspaces). Workspace rollups count all of that workspace's events. Operator test workspaces use `public_stats_enabled = 0`, so smoke tests never appear on the public dashboard.

Console phase (Phase 7) adds: `users` (`id`, `email` unique lowercase, `created_at`, `last_login_at`), `sessions` (`id`, `user_id`, `token_hash`, `expires_at`, `created_at`), `login_codes` (`id`, `email`, `code_hash`, `expires_at`, `attempts`, `used_at`), `memberships` (`user_id`, `workspace_id`, `role` — owner now, team seats later). `workspaces` gains `owner_user_id`.

### 11.2 Durable Objects (live single-copy records)

- **`ControlPlane`** (singleton id `"global"`): `launch_state`, `master_mode` (`normal` \| `force_native1api_only` \| `force_cometapi_only`), `maintenance_message`, `updated_at`, `updated_by`. On every change: writes `control` display copy to KV config and an audit row. Methods: `getControl`, `setLaunchState`, `setMasterMode`.
- **`WorkspaceState`** (id = workspace id): settings (`mode`, `daily_cap_usd`, `monthly_cap_usd`, `rpm_limit`, `monthly_request_limit` override, `cache_enabled`, `semantic_cache_enabled`), counters (requests and USD for today and this month; per-minute key counter), provider cooldown rows (`provider`, `failures`, `cooldown_until`, `last_failure_at`), `last_used` per key. Methods: `admitRequest`, `recordSpend`, `setSettings`, `getSummary`, `getCooldowns`, `noteFailure`, `noteSuccess`.

### 11.3 KV, Queue, R2, Analytics Engine, Secrets Store

- **KV `ci-primary-config`:** `control` (display copy), `catalog:native1api`, `catalog:cometapi` (JSON lists used by the Router).
- **KV `ci-primary-cache`:** Level 1 exact cache entries, keys `c1:<workspaceId>:<sha256>`, expiry 24 h. (Level 2 pointers also live here, Phase 4.)
- **Queue `ci-primary-events`:** producer Router (and Gateway ingest path for tail batches if needed); consumer Async. Message type `request_event`.
- **R2 `ci-primary-logs`:** cleaned Tail batches as JSONL files at `logs/YYYY/MM/DD/<timestamp>-<id>.jsonl`.
- **Analytics Engine `ci_primary_metrics`:** counts by script, outcome, and path, written by Tail.
- **Secrets Store:** master key `ci-primary-vault-kek` (32 random bytes), bound only to Vault.
- **Worker secrets:** `ADMIN_TOKEN` (Gateway), `TAIL_INGEST_TOKEN` (Gateway and Tail).

### 11.4 Privacy and retention

- No prompt or answer text in D1 events or logs by default.
- Public feed and stats never include workspace names, key ids, emails, IPs, prompts, or answers.
- Log files in R2 kept 90 days. Rollups kept.
- Saved answers (cache) live only per workspace, with 24 h expiry; removed when a workspace is deleted.

---

## 12. Keys and security

### 12.1 Provider keys (the customer's Native1API and CometAPI keys)

- Entered in the console (or admin API before the console). Only the last 4 characters are shown after saving.
- **Envelope encryption:** master key (KEK) in Secrets Store, readable only by Vault. Each saved provider key gets a fresh random data key (DEK, 256-bit). The provider key is encrypted with the DEK using AES-256-GCM; the DEK is wrapped with the KEK using AES-256-GCM. Both are stored in `provider_credentials`. AAD binds `workspaceId:provider` (a row copied to another workspace fails to decrypt).
- **Use:** Vault decrypts only in memory and returns the key only to the Router over the internal binding for the upstream call. It never reaches a browser, is never logged, and is never written to an event or to R2.
- **Verify:** on save, Vault calls the provider's `GET /v1/models` with the key. Result: verified, or failed with a reason. A good check also refreshes `provider_catalog` and KV `catalog:<provider>`.
- **Failed keys** stay stored with status `failed` and are not used for routing until verified.
- **Replace** re-encrypts and re-verifies. **Remove** deletes the row.
- **Master key rotation (runbook, later):** re-wrap DEKs with the new KEK; no provider key is exposed.

### 12.2 CostImplodeAI client keys (`ci_live_...`)

- Format: `ci_live_` plus 32 random bytes (URL-safe). Shown once at creation.
- Stored: SHA-256 hash, display prefix, label, status, last used.
- Per request: hash the key, look up in D1 (indexed), get workspace and status. Revocation takes effect on the next request.
- Several keys per workspace (`dev`, `prod`). Each key has a per-minute rate limit. Last-used time updated lazily.
- Revoked or unknown keys: 401 `invalid_api_key`.

### 12.3 Platform secrets

- `ADMIN_TOKEN`: protects `/admin/*` on Gateway until the console's operator area exists. Saved by the owner in project Secrets; never printed, never in repo, never in a browser.
- `TAIL_INGEST_TOKEN`: shared secret between Tail Worker and Gateway ingest path; generated at provision.
- No secret value ever goes in the repo, an event, a log line, or a chat message.

### 12.4 Redaction

Applied before any log line is written or forwarded:
- `ci_live_...` keys, `Bearer <token>`, `sk-...` style keys, `x-admin-token` / `x-ci-tail-token` / `authorization` values.
- Known secret-shaped fields in JSON (apiKey, authorization, token, password, secret).
- Redaction runs in the Tail Worker and in the Router before queueing events.

### 12.5 Console security (Phase 7)

- Sign in: email + 6-digit code sent by Resend from `mail.costimplodeai.com`. Code expires in 10 minutes; max 5 attempts; login rate-limited per email and IP. Codes stored hashed.
- Session cookie: `HttpOnly`, `Secure`, `SameSite=Lax`, host-only on `console.costimplodeai.com`, 14-day rolling expiry; session token stored hashed in D1.
- Every write checks the `Origin` header. Private responses are `Cache-Control: no-store`.
- Operator area visible only to emails listed in the `OPERATOR_EMAILS` var/secret.
- Provider keys: browser → console API → Vault (encrypt) in memory only; never logged.
- Dashboard Worker has no session or private routes; console Worker has no public dashboard routes.

---

## 13. Cache levels

### 13.1 Level 1 — exact cache (Phase 2, built with the Router)

- **Key:** SHA-256 of canonical JSON: requested model (`aetherius/auto` or explicit), messages, tools, and settings (`temperature`, `top_p`, `seed`, `max_tokens`, `response_format`), plus routing policy version for auto. Same workspace only: key prefix `c1:<workspaceId>:`.
- **Eligible:** non-streaming requests; `temperature` ≤ 0.2 or not set; workspace cache on (default on); no `x-ci-cache: bypass` header.
- **Store:** KV `ci-primary-cache`, expiry 24 h. Value: response body JSON, provider, model, usage, creation time.
- **Hit:** zero provider tokens. Event: `cache_tier: 1`, `cache_hit: 1`, `cost_usd: 0`, `saved_usd = baseline`, `tokens_saved` from stored usage. Response header `x-ci-cache: hit`.
- **Miss:** normal routing. After a good non-stream answer that took the normal path, Router writes the entry. A failed write never blocks the answer.
- **Mode note:** the mode switch limits upstream calls. A cache hit makes no upstream call. For a full stop use Standby or Maintenance. `POST /admin/workspaces/:id/cache/purge` clears a workspace's Level 1 entries.

### 13.2 Level 2 — semantic cache (Phase 4, before launch)

- Checked only after a Level 1 miss, using the same eligibility rules plus `semantic_cache_enabled` on the workspace.
- Question → embedding via Workers AI → query Cloudflare Vectorize in the workspace's own namespace (`namespace = workspaceId`). Accept only a match at or above the threshold (start strict at 0.97). Then fetch the answer from KV through the stored pointer.
- One Vectorize index (`ci-primary-semantic`). If the namespace cap is ever reached, fall back to metadata filter on `workspace_id`. Cross-workspace matches must be impossible; a test attempts it.
- Time budget 1 second. Any Vectorize or Workers AI error → skip Level 2, route normally.
- Miss → normal routing; on success store embedding + pointer (with the same expiry as the KV entry).
- Threshold calibration is conservative at first. EvoAgentX QC agents may propose changes through review.

### 13.3 Level 3 — prefix cache guard (Phase 4, before launch)

- Provider-side prefix caching is not our storage. Providers discount repeated prompt prefixes on reads but charge more to write some (for example 1.25×) and some charge storage.
- Router keeps a cache rule per model from the catalog: write multiplier, read multiplier, storage fee, minimum tokens, time limit.
- **Session identity:** optional request header `x-ci-session-id` from the client. If absent, the Router fingerprints the workspace, the first system message, and the first user message.
- **Expected reuse:** `WorkspaceState` keeps a short rolling count of prefix fingerprints per workspace. Reuse counts as expected when the same fingerprint was seen at least twice inside the cache time window. Otherwise the prompt is treated as single-shot.
- **Turning caching off:** only where the provider API exposes an explicit request-level switch. Where prefix caching is automatic and cannot be turned off, the guard is passive. We never claim to disable what the provider does not let us disable.
- Guards:
  1. Never alter the static prompt prefix (no trimming or whitespace changes) while routing, so the provider's prefix hash stays valid.
  2. Expected-reuse check: when reuse will not pay back the write cost, do not add explicit cache fields (avoids a write surcharge on single-shot prompts).
  3. Sticky model and lane within a session while its prefix is warm (no cold re-read from a mid-session switch).
  4. Require the model's minimum token floor plus a 10% buffer before treating a prompt as prefix-cacheable.
- Lives in Router policy plus catalog and overrides data. No new storage.

### 13.4 Rules for all levels

- Cache checks run only after client auth, launch state, plan limit, budget, and rate limit pass.
- Hits count as requests for plan and rate limits, with $0 provider cost.
- No answer is ever shared across workspaces.
- A workspace can turn caching off. A request can bypass with `x-ci-cache: bypass`.
- Cache writes are best-effort.
- Public stats separate hits by level so numbers stay honest.

---

## 14. Telemetry and Tail Worker

### 14.1 What is captured

**Request event (`request_event`, v1)** — queued by Router for every finished request:

```
id (uuid), v: 1, requestId, workspaceId, ts,
requestedModel, tier, baselineModel, finalProvider, finalModel, lane,
outcome (ok | failed | stream_interrupted | client_cancelled), statusCode,
usage: { promptTokens, completionTokens, reasoningTokens },
costUsd, baselineUsd, savedUsd, latencyMs,
attempts: [ { provider, model, outcome, status?, errorCode?, latencyMs?, retryAfterSec? } ],
failover, failoverReason, cacheTier, cacheHit, tokensSaved, colo
```

**Tail record (`tail_batch`, v1)** — section 14.2.

### 14.2 Pipeline

1. Every producer Worker lists `ci-primary-tail` in `tail_consumers` (Gateway, Router, Vault, State, Async).
2. Tail Worker `tail(events, env, ctx)` builds one cleaned record per event: script name, outcome, timestamp, request method + path (query stripped), colo, response status when present, console log messages (redacted), exceptions (name + redacted message).
3. Tail writes counts to Analytics Engine (`blobs: [script, outcome, path]`, `doubles: [1]`, `indexes: [script]`).
4. Tail sends the cleaned batch with `POST` to `INGEST_URL` (`https://api.costimplodeai.com/__internal/ingest`) with `x-ci-tail-token`. Uses `ctx.waitUntil`; failures are swallowed (counts already went to Analytics Engine).
5. Gateway verifies the token (constant-time), forwards the batch to Async via service binding `POST /ingest`.
6. Async writes the batch to R2 `logs/YYYY/MM/DD/<ts>-<id>.jsonl`.
7. Async queue consumer handles `request_event` messages: `INSERT OR IGNORE` into `request_events`; only when a row was inserted, update `rollups_hourly`, `rollups_daily`, and `public_stats`. Retries are safe (idempotent).

### 14.3 EvoAgentX readiness (future, not built now)

- The event schema and Tail record schema are versioned (`v: 1`) and documented in `docs/telemetry-schema.md`.
- Raw cleaned logs (R2) and request events (D1) are the data source for future QC agents.
- Later: read-only export endpoint with a service token. Agents propose changes (thresholds, tier policy, catalog rules) as reviewed diffs. They never change production on their own.

---

## 15. Public API surface (`api.costimplodeai.com`)

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /v1/chat/completions` | `ci_live_...` | OpenAI-compatible chat. Streaming and non-streaming. Tools pass through. `model`: `aetherius/auto` or explicit |
| `GET /v1/models` | `ci_live_...` | Allowed models for this workspace's lanes (OpenAI list format). First item `aetherius/auto`. Each model includes a `ci` block: lanes, prices, context, capabilities, tier band, non-SLA flag |
| `GET /v1/health/gateways` | `ci_live_...` | Launch state, effective mode, model count per lane, this workspace's cooldown status, last catalog refresh. No secrets |
| `GET /v1/public/stats` | None | Real public numbers: launch state, requests, ok/failed, tokens, cost, baseline, saved, best and worst single-request savings, today's average saving, cache hits by level, updated_at. Windows: today, 7d, 30d, all time (UTC). Also the landing ticker source |
| `GET /v1/public/feed` | None | Last 25 finished requests, cleaned: time, tier, model, lane, tokens, cost, baseline, saved, latency, cache tier, failover. No names, prompts, or ids |
| `GET /v1/public/health` | None | Launch state and lane health summary (no workspace data) |
| `GET /health` | None | Liveness for deploy smoke: `{ ok: true, service: "gateway" }` |
| `POST /__internal/ingest` | `TAIL_INGEST_TOKEN` | Tail Worker batch ingest. Not for users |
| `POST /admin/*` | `ADMIN_TOKEN` | Operator commands (section 16) |

- Customer install: base URL `https://api.costimplodeai.com/v1` + `ci_live_...` key in any OpenAI-compatible SDK or tool.
- Optional headers: `x-ci-cache: bypass`; `x-ci-latency-tolerance: realtime` (default) or `async-24h` (501 `not_enabled`).
- Public read routes are cacheable for 10–30 seconds at the edge. Public feed never exposes private fields.
- Conventions: JSON only; `Authorization: Bearer ...`; `x-request-id` on every response; errors per 10.7; no wildcard CORS (browser requests from other origins are refused; server-side calls work).
- Later (not built now): `POST /v1/responses`, `POST /v1/batches` and async 24h, and the MCP add-on at `/mcp` (Streamable HTTP, same user key and checks; tools: ask a prompt through the router, list models, read own usage; no admin tools).

---

## 16. Admin commands (operator only, until the console exists)

All under `/admin`, `Authorization: Bearer <ADMIN_TOKEN>`. Every write adds an `audit_log` row. A local wrapper script (`scripts/admin`) calls them so the operator never writes raw requests.

**Workspaces and keys**

| Command | Purpose |
|---|---|
| `POST /admin/workspaces` | Create a workspace (`name`, `plan`) |
| `GET /admin/workspaces` | List workspaces with plan, status, counts |
| `GET /admin/workspaces/:id` | Workspace detail: keys (label, prefix, last used), provider status, settings, usage |
| `POST /admin/workspaces/:id/keys` | Create a client key (full key returned once) |
| `POST /admin/workspaces/:id/keys/:keyId/revoke` | Revoke a client key |
| `PUT /admin/workspaces/:id/providers/:provider` | Save + verify a Native1API or CometAPI key (encrypted in Vault) |
| `POST /admin/workspaces/:id/providers/:provider/verify` | Verify again and refresh that provider's catalog |
| `DELETE /admin/workspaces/:id/providers/:provider` | Remove a provider key |
| `POST /admin/workspaces/:id/mode` | Set workspace mode |
| `POST /admin/workspaces/:id/budgets` | Set or clear daily/monthly USD caps, per-minute limit, monthly request override, cache flags |
| `POST /admin/workspaces/:id/cache/purge` | Clear this workspace's Level 1 cache |
| `POST /admin/workspaces/:id/public-stats` | Include or exclude this workspace from public stats and feed (`{ enabled: true \| false }`) |

**Switches, health, usage**

| Command | Purpose |
|---|---|
| `GET /admin/control` | Launch state, master mode, maintenance message, last change |
| `POST /admin/control/launch` | Set `standby`, `live`, or `maintenance` (optional message) — the flip-on |
| `POST /admin/control/master-mode` | `normal`, `force_native1api_only`, `force_cometapi_only` |
| `GET /admin/health` | Readiness: launch state, catalogs loaded, D1/KV/Queue reachable, tail token set |
| `GET /admin/workspaces/:id/usage` | Spend today/month, requests this month, cooldown status, recent redacted events |

---

## 17. Key flows

### 17.1 Platform start-up (operator, before the console)

1. Deploy the stack in Standby; master mode Normal.
2. Create the owner workspace (plan `team`).
3. Create a client key; save it once.
4. Save the Native1API key (Vault encrypts, verifies via `/v1/models`, loads the Native1API catalog). Repeat for CometAPI.
5. Optionally set budgets and rate limits.
6. Run `/admin/health`. Send a test chat request: it must be refused with `gateway_standby`. This proves the switch.
7. When Native1API is funded, flip launch to `live`.
8. Send a real request: expect headers `x-ci-provider: native1api`, `x-ci-model`, `x-ci-cache: miss`. Send it again: `x-ci-cache: hit`.
9. Check failover with a workspace mode flip to `cometapi_only` and back. Check `/v1/public/stats`.

### 17.2 New user (console flow, Phase 7)

1. Sign up / sign in at `console.costimplodeai.com` with email + 6-digit code.
2. Create workspace (name).
3. Connect Native1API: sign-up link → create key → paste → verify. Workspace runs Native1API-only for now.
4. Connect CometAPI: sign-up link → create key → paste → verify. Auto turns on once both are verified.
5. Create a client key, name it, copy it once.
6. Install: set base URL and key in their app or platform; run a test request from the console.
7. Manage from the console: rotate/revoke keys, workspace mode, budgets, cache toggles, usage, savings.

The console calls the same backend functions through its own signed-in routes. It never uses `ADMIN_TOKEN`.

### 17.3 Key rules

- Client key: created → shown once → hash stored. Revoked keys fail on the next request with 401 `invalid_api_key`. Several keys per workspace. Last used updated lazily.
- Provider key: saved encrypted → checked. Failed check stays `failed` with the reason; not used for routing until it passes.
- Effective workspace mode after key changes: both verified → Auto allowed; only Native1API → Native1API-only with notice; only CometAPI → CometAPI-only with notice; none → 400 `provider_key_missing`. Operator master override always wins.
- Replace re-encrypts and re-verifies. Remove deletes the row. Master key change re-locks DEKs (runbook).

---

## 18. Front end (later phases)

### 18.1 Web: landing site, gateway pages, docs (`app.costimplodeai.com`, Phase 5)

**Brand**

- Colors: `#070709` background, `#121216` / `#191920` panels, `#F5F5F7` text, `#C4C4CC` muted, accent sampled from the logo (near `#FF5A1F`), light `#FF733E`.
- Fonts: Archivo (headlines), Plus Jakarta Sans (body), JetBrains Mono (labels and code).
- Logos: mark only → favicon, PWA icons (192, 512, maskable), loading mark, small badges. Stacked lockup → footer badge, share cards, docs cover. Horizontal lockup → top bar (mark alone on narrow phones). Wordmark with tagline → hero closing line, share cards. Tagline "Built to Implode Inefficiency." → secondary brand line and footer.
- Tone: enterprise and direct. Bold headline with orange highlight, real proof, no hype. Internals stay in `/docs`.
- **Provider logos:** CometAPI and Native1API logos from `assets/brand/providers/`. CometAPI's horizontal wordmark is dark text on white, so on our dark pages it sits on a light chip (or use a white-text version if supplied); the blue comet mark works alone on dark. Native1API's dark lockups sit directly on our dark backgrounds. Two supplied Native1API images carry a small yellow corner badge; crop it or use clean files unless that badge is intended brand.
- Draft headline: "Stop Overpaying for AI. Cut Your API Bills Without Losing Quality." Promise: "Connect your own Native1API and CometAPI keys. Every request takes the fastest, lowest-cost lane, with automatic backup and real, public savings."

**Pages**

- `/` Home
- `/native1api` Primary gateway page: main lane, every request first, run by BotVibe AI LLC, 50+ models (45 active) from Anthropic, OpenAI, Gemini, DeepSeek, xAI, Kimi, GLM and others, OpenAI-compatible at `native1api.com/v1`, prepaid USD wallet, no idle monthly fee, free-tier models, public status page; how CostImplodeAI uses it (auto tiers from its live catalog at Native1API prices, no markup from us); steps: create account, add funds, make key, paste in console, verify; links: sign-up, models, pricing, status, docs. Uses the Native1API logo lockup from `assets/brand/providers/`. Native1API is the owner's own company, so no affiliate link.
- `/cometapi` Backup gateway page: safety net; used only when Native1API fails, is rate-limited, times out, or cools down; in Auto mode also covers explicit models Native1API does not list; 500+ models including image, video, and audio; `api.cometapi.com/v1`; steps: create account, make key, paste in console, verify. Uses the CometAPI logo from `assets/brand/providers/`. Its sign-up button uses the owner's affiliate link `https://www.cometapi.com/?ref=ciaiv1` with `rel="sponsored nofollow noopener"` and the visible line "Affiliate link. We may earn a commission at no extra cost to you." Both pages say: "Auto needs both keys. Sign up for both."
  - **Draft copy for both pages (final wording in Phase 5):**
    - **`/native1api`:** eyebrow "PRIMARY GATEWAY · NATIVE1API". Headline: "Native1API is the main lane. Your requests start here." Sub: "Native1API is BotVibe AI LLC's own unified AI gateway: 50+ models from Anthropic, OpenAI, Gemini, DeepSeek, xAI, Kimi, and GLM behind one OpenAI-compatible API. In CostImplodeAI, every request tries Native1API first." Proof points: "One prepaid wallet" (pay-as-you-go, no idle monthly fee); "45 live models" (chat, reasoning, tools, and free-tier routes); "Direct prices, no markup" (we route at Native1API's own prices). Steps: create your Native1API account; add funds and create an API key; paste the key in the console; verify. Button: "Create your Native1API key". Footnote: "Native1API is operated by BotVibe AI LLC, the company behind CostImplodeAI."
    - **`/cometapi`:** eyebrow "BACKUP GATEWAY · COMETAPI". Headline: "CometAPI is your safety net. It steps in when Native1API cannot." Sub: "Keep one backup key in place. If Native1API is down, rate-limited, or slow to answer, CostImplodeAI retries the request on CometAPI, so your app keeps working." Proof points: "500+ models" (text, image, video, and audio); "OpenAI-compatible" (`api.cometapi.com/v1`); "Only used when needed" (downtime backup, plus models Native1API does not list). Steps: create your CometAPI account; create an API key; paste the key in the console; verify. Button: "Create your CometAPI key" (affiliate link, with the disclosure line directly under it). Footnote: "CometAPI is an independent service. CostImplodeAI is not owned by CometAPI."
    - **Shared line on both pages:** "Native1API is the main gateway. CometAPI is the backup for Native1API downtime. Sign up for both to turn on Auto."
- `/pricing`: Free Dev $0 (25,000 requests/month), Pro Builder $29/month ($24 annual; 250,000 requests), Team Growth $149/month ($119 annual; 1.5M requests). BYOK: providers are paid directly; no token markup. Until billing exists: Free is live; paid buttons say "Billing opening soon" or link to contact. No dead checkout.
- `/docs`: hub plus Quickstart, BYOK guide (plain story: private locker + smart post office), Gateways, Routing and switches, Caching, Limits and safety, API reference, Troubleshooting. Billing docs come with billing. Written in Markdown so each page can also be served as clean Markdown for AI agents.
- `/privacy`, `/terms`: new drafts for this product; owner review before launch; not legal advice.
- `/llms.txt`, `/llms-full.txt`, `/robots.txt`, `/sitemap.xml`, manifest, service worker, icons, share images.

**Top bar:** logo, Native1API, CometAPI, Pricing, Docs, Live dashboard (`dash.`), Log in (`console.`), Start free. "Start free" turns on only when the console is live; until then it points to docs and the live dashboard. No dead buttons.

**Home sections (each is one plug-in part; one registry line controls on/off and order):**

1. Top bar (sticky).
2. Hero: label, headline, promise, two buttons (Start free / See live savings), trust line; live ticker card (highest saving today, daily average, all-time saved, gateway status) from public stats. In Standby: "Preparing to launch. Numbers go live with the gateway."
3. Problem band: three pains (frontier prices for simple prompts, surprise long-context bills, outages and runaway agent loops).
4. Outcomes grid (four cards): lower bills automatically (auto tiers and caches); no single point of failure (Native1API primary, CometAPI backup); budget protection (hard caps, rate limits); your keys, your control.
5. How it works: four steps (sign up for both; connect both keys; create a CostImplodeAI key; change your base URL).
6. Two gateway cards linking to `/native1api` and `/cometapi`.
7. Savings estimator: slider (monthly requests or monthly spend) with careful and typical estimates, labeled "estimate", example prices, link to live numbers.
8. Pricing preview (three cards) linking to `/pricing`.
9. Security and trust strip: keys encrypted and never logged, switch behavior, company name, links.
10. FAQ (6–8 real questions, FAQPage structured data).
11. Final call to action and footer: tagline, legal, docs, `llms.txt`, sitemap, GitHub, contact emails.

**SEO**

- Static HTML built before deploy; content readable without JavaScript; one H1 per page; clean titles and descriptions; canonical URLs.
- Open Graph and Twitter cards with real share images made from the logo and tagline.
- `sitemap.xml` with every public page.
- `robots.txt` on the new site: public pages allowed; AI crawlers named and welcomed (GPTBot, ClaudeBot, PerplexityBot, OAI-SearchBot, Google-Extended, Applebot-Extended). Old site's robots file untouched.
- JSON-LD: Organization (BotVibe AI LLC), WebSite, SoftwareApplication with the three offers, FAQPage, BreadcrumbList, TechArticle for docs. Must match visible page text.
- Small scripts, fonts with swap.

**GEO**

- `llms.txt` in the public format: one H1, short quote summary, sections (Product, Gateways, Pricing, Docs, Company), one-line links, served as Markdown at HTTP 200.
- `llms-full.txt`: full brief — what CostImplodeAI is, both gateways, base URL, endpoints, error codes, plans, key safety, FAQ answers.
- Facts (prices, limits, base URLs, names) worded the same across pages.
- Each docs page reachable as clean Markdown.
- Honest note: `llms.txt` is not a Google ranking factor; it helps AI assistants and coding tools read and quote the site correctly.

**PWA (web and dashboard share one setup)**

- Manifest: name CostImplodeAI, short name CostImplode, standalone display, `#070709` background and theme, logo icons 192 / 512 / maskable 512, Apple touch icon, favicon.
- Service worker: app shell and static files cached; friendly offline page; last public numbers cached with "last updated" time; never caches private data, keys, or console pages; API calls always go to the network.
- Install button when the browser offers it, plus a short iPhone hint. Shortcuts: Live dashboard, Docs, Pricing.
- Update prompt ("New version ready"), no forced reload mid-use.
- Checks: Lighthouse targets for Performance, Accessibility, Best Practices, SEO; manual install test on desktop Chrome and Android. No "PWA score" claim (Lighthouse removed that category).

### 18.2 Public dashboard (`dash.costimplodeai.com`, Phase 6)

Purpose: a live shop window people want to share. Real numbers only. No login.

- **Live counters:** all-time saved, saved today, requests routed, highest single-request saving, lowest single-request saving (shown on purpose), daily average saving, cache savings, failovers rescued by CometAPI, gateway health. Windows: today, 7 days, 30 days, all time (UTC, labeled).
- **Live savings feed:** last 25 cleaned requests (time, tier, model, lane, tokens, cost, baseline, saved, latency, cache tier). Never prompts, names, key ids, or IPs.
- **Cache board:** hits and dollars saved by Level 1, 2, 3.
- **Gateway board:** launch state, each lane's status, CometAPI rescues.
- **How we count savings:** footnote plus docs link (frontier reference baseline, cache savings included, negatives shown).
- **Standby state:** honest "Preparing to launch" screen. No sample data ever in production.
- **Viral parts:** share buttons with current real numbers; live share image built from current numbers + logo + tagline (refreshed each minute); embed badge and card ("Running on CostImplodeAI — $X saved", links back); milestone cards at round all-time marks (real numbers only); biggest single-request saving next to today's lowest; "Cut your AI bill too. Start free." button on every view.
- **Look and speed:** phone first; dark and orange; big Archivo numbers; mono labels; small 7-day bar chart; updates every 5 seconds; installable PWA; last good numbers kept briefly so a hiccup shows "last updated".
- **Data:** Gateway public routes (stats, feed, health), proxied by the dashboard Worker from inside Cloudflare; cached 10–30 seconds. Only workspaces with `public_stats_enabled = 1` count. Operator test workspaces are kept at `0`, so smoke tests never show on the public board.

### 18.3 Private console (`console.costimplodeai.com`, Phase 7)

- **Sign in:** email + 6-digit code via Resend from `mail.costimplodeai.com` (new DNS records only). Security per 12.5.
- **Onboarding:** name workspace; connect Native1API (sign-up link, paste, verify); connect CometAPI (same); create a client key (name, copy once); run a test request (shows answer, lane, savings, and copy-ready settings for common tools). Banner reads "Auto is on" only when both provider keys are verified.
- **Overview:** savings for today, 7 days, 30 days (requests, spend, baseline, saved, average saving, cache hits, failovers), small charts, recent requests.
- **Keys:** client keys (create, shown once, label, last used, revoke); provider keys (status, last 4, verified date; replace, verify again, remove).
- **Routing:** workspace mode selector with plain explanations; shows operator override when active; lane health and cooldown for this workspace; test request button.
- **Budgets and limits:** daily and monthly USD caps, per-minute limit, plan usage vs plan, cache on/off, semantic cache on/off, purge cache.
- **Usage:** filterable table (date, key, model, lane, cache level); CSV export.
- **Settings:** workspace name, plan (upgrade buttons when billing is live), danger zone to delete workspace and its keys and cache.
- **Operator area:** visible only to operator emails. Launch switch (flip-on), operator master mode, maintenance message, platform health, all workspaces. Admin command line remains as backup.
- **Help:** docs, live dashboard, support links.
- **Safety:** private responses `no-store`; origin check on writes; provider keys pass browser → console → Vault (encrypt) in memory only; sensitive actions in `audit_log`; no public dashboard routes in the console Worker.

---

## 19. Repository layout and standards

```
workers/   gateway, aetherius, vault, state, async, tail, web, dash, console
packages/  core, providers, db, ui, testing
scripts/   provision, migrate, admin, deploy, smoke, clone-stack
docs/      design, architecture, runbooks, telemetry-schema, decisions
.github/   workflows/ci.yml, pull_request_template.md
```

- npm workspaces; TypeScript strict; small dependency list (Hono, Zod, Wrangler, Vitest, Astro/build tools as needed).
- **Commits:** small, clear messages (`feat(gateway): ...`); each commit builds and passes tests.
- **Secrets:** never in the repo; `.dev.vars*` and `.env*` ignored.
- **README:** what the platform is, one diagram, Worker table, folder map, local setup, tests, deploy, links. No fluff.
- **CONTRIBUTING.md:** how to run checks; PR checklist (scope matches the request, tests pass, no secrets, nothing outside `ci-primary-*` touched).
- **SECURITY.md:** private vulnerability reporting.
- **LICENSE:** "All rights reserved, BotVibe AI LLC" unless the owner changes it.
- **CI (GitHub Actions):** typecheck, lint, tests, Worker dry-run builds, site build. Recommended: branch protection on `main`.
- **Dependabot:** on.
- **Docs:** this design, `docs/architecture.md`, `docs/runbooks/first-deploy.md`, `docs/telemetry-schema.md`, short decision records in `docs/decisions/`.
- **Telemetry docs:** both event schemas (`v: 1`) with field descriptions.

---

## 20. Build order and done checks

Each phase is small. After each phase: stop, show what changed, run the checks, wait for the owner's OK. No phase starts until the one before passes.

| Phase | What | Done when | Cloudflare? |
|---|---|---|---|
| 0 | Repo foundations: folders, TypeScript, lint, test runner, CI file, README, CONTRIBUTING, SECURITY, license note, env example | Typecheck and lint pass | No |
| 1 | Shared logic: core rules, price math, key hashing, prompt scoring, catalog clean-up, redaction; Native1API and CometAPI adapters; soft-error and rate-limit parsing | Unit tests pass | No |
| 2 | 6 backend Workers in steps: 2a Vault → 2b State → 2c Async + Tail → 2d Router (incl. Level 1 cache) → 2e Gateway → 2f Wrangler configs | Tests pass per step; each Worker bundles with `--dry-run` | No |
| 3 | Deploy primary backend. 3A: Standby smoke (no provider keys needed). 3B: Live smoke with both provider keys, then attach `api.costimplodeai.com` | 3A passes always. 3B passes when keys are saved; if keys are not saved yet, 3B moves to Phase 8 | Yes, on owner go |
| 4 | Cache Level 2 (Vectorize + Workers AI) and Level 3 (prefix guard) | Tests pass; live check passes | Yes, on owner go |
| 5 | Web: landing, docs, gateway pages, SEO/GEO files, PWA; preview URL first | Build, link, meta, install checks pass; owner review | Yes, on owner go |
| 6 | Public dashboard (badge, live share image, milestones) | Live data shows; PWA install works | Yes, on owner go |
| 7 | Console (sign-in, onboarding, keys, routing, budgets, usage, operator area) | Full flow: sign in → connect keys → create key → test request → revoke | Yes, on owner go |
| 8 | Launch readiness: legal drafts, final smoke, flip to Live when Native1API is funded | Owner says go | Yes, on owner go |
| 9 | Secondary stack clone | Clone passes the same smoke tests | Yes, on owner go |
| 10 | Later add-ons, only when asked: billing (Stripe, PayPal, crypto), async batches, `/v1/responses`, MCP add-on, 20 languages, EvoAgentX QC hooks | — | — |

---

## 21. Test strategy

- **Unit tests (no network):** tier scoring; every launch × workspace mode × master mode combination; cooldown math; catalog normalization (`$0`, `-1`, price cliffs); cost and savings math (including negatives); soft-error detection; stream commit rule; redaction; key hashing; encryption round-trip; rate-limit reset parsing.
- **Full-stack tests in one process (no Cloudflare):** Gateway → Router → Vault and State → fake providers, with a real local SQLite database. Cases: standby refusal; live request on Native1API; primary 500 then backup success (failover header); both fail; `native1api_only` blocks backup; operator force CometAPI; missing backup key; budget cap blocks before any provider call; plan cap; rate limit; Level 1 miss then hit with zero provider calls; stream commits then breaks mid-stream; soft error in a 200 before content fails over; key create and revoke; Tail batch lands in R2 and updates totals and public stats.
- **Cross-workspace isolation test:** a Level 1 and Level 2 lookup from workspace B must never return workspace A's answer.
- **Build checks:** typecheck, lint, per-Worker bundle dry run.
- **Site checks:** static build, broken links, meta and sitemap present, `llms.txt` and `llms-full.txt` served, structured data valid, Lighthouse targets, manual PWA install test.
- **Live smoke after each deploy:** health; bad key rejected; standby refusal; flip live; real requests; cache hit; failover; public stats; logs in R2; scan logs for key patterns and expect zero.
- **Rule:** a failed test stops the line. Fix the cause, rerun only that check. Tests are never weakened to pass.

---

## 22. First deploy runbook (Phase 3)

Saved in the repo as `docs/runbooks/first-deploy.md`.

**Two gates**

- **3A — Standby smoke (no provider keys needed):** health, admin auth, workspace and key creation, provider-key save path (with a fake key, expected to fail verification), Standby refusal, public stats shape.
- **3B — Live smoke (needs both provider keys verified):** catalog loaded from both providers, real request on Native1API, Level 1 cache hit, failover check, attach `api.costimplodeai.com`, Tail logs in R2, public stats updated.
- If `NATIVE1API_KEY` and `COMETAPI_KEY` are saved in project Secrets before Phase 3, 3B runs in Phase 3. If not, Phase 3 ends after 3A and 3B runs in Phase 8 when the keys are saved or entered. Live smoke uses a separate `smoke` workspace with `public_stats_enabled = 0`.

**Before Phase 3, owner confirms**

- The account is on Workers Paid (needed for Tail Workers).
- `ADMIN_TOKEN` is saved in Settings → Project settings → Secrets (any long random string). Never printed.
- Provider keys: see the two gates above.

**Steps**

1. **Create resources** with one command, all named `ci-primary-*`: D1 `ci-primary-db`, KV `ci-primary-config` and `ci-primary-cache`, Queue `ci-primary-events`, R2 `ci-primary-logs`, Analytics Engine `ci_primary_metrics`, Secrets Store secret `ci-primary-vault-kek`. Rerun-safe (existing items skipped).
2. **Apply the database schema** (`ci-primary-db` migrations).
3. **Set Worker secrets:** `ADMIN_TOKEN` on Gateway; `TAIL_INGEST_TOKEN` on Gateway and Tail (generated, never shown).
4. **Deploy in dependency order:** State → Vault → Async → Tail → Router → Gateway. First on the `workers.dev` test address; no DNS.
5. **Smoke test 3A** on the test address, then **3B** if provider keys are saved.
6. **Attach `api.costimplodeai.com`** (one new DNS record; nothing else), then repeat the smoke checks.
7. **Rollback:** flip launch to Standby or Maintenance (next request), or redeploy the previous version. Resources are not deleted.

---

## 23. Secondary stack clone (Phase 9)

- **When:** only after the primary stack is built, deployed, and smoke-tested; only on the owner's go.
- **How:** same repo, same code, no fork. Every name carries the stack (`ci-secondary-*`) for Workers and resources. A clone script (`scripts/clone-stack`) creates its own D1, KV, Queue, R2, Analytics Engine dataset, Durable Objects, master key, Tail Worker, and secrets, then applies the schema. Deploy commands take the stack name.
- **Address:** no public hostname at clone time. It stays on its test address until the owner asks to attach one (for example `api2.costimplodeai.com`) or to point traffic to it.
- **Data:** the secondary starts empty. Copying workspaces and keys from primary is a separate explicit runbook step (keys re-locked with the secondary master key). Never automatic. Each stack keeps its own books.
- **Switchover is manual:** change a DNS record or client URL. Automatic cross-stack failover (load balancer) is not included.
- **Use:** standby copy for a primary-stack outage, or a safe place for risky changes.
- **Tests:** the same suite and smoke script run against either stack name.

---

## 24. Before the build starts / owner checklist

1. **Design approval:** the owner approves this document and says "build" before any app code is written.
2. **Workers Paid:** confirm the account plan before Phase 3 (Tail Workers require it).
3. **`ADMIN_TOKEN`:** save in Settings → Project settings → Secrets before Phase 3.
4. **Provider keys (Phase 3B):** save `NATIVE1API_KEY` and `COMETAPI_KEY` in project Secrets to run Live smoke in Phase 3. Otherwise Phase 3 ends after Standby smoke (3A) and Live smoke runs in Phase 8 when keys are saved or entered. Never paste keys in chat.
5. **Logo source files (before Phase 5):** add the CostImplodeAI logo variations to `assets/brand/` and the CometAPI and Native1API logos to `assets/brand/providers/` in the repo. SVG first; high-resolution PNG is fine. Phase 5 needs the real files for favicon, PWA icons, share cards, provider pages, and accent-color sampling. Chat images cannot be used by the build.
6. **Email (before Phase 7):** save `RESEND_API_KEY` in project Secrets. Confirm the operator email address(es) for `OPERATOR_EMAILS` (proposal: `michael@botvibe.ai`). Resend sending domain `mail.costimplodeai.com` records are new DNS records only.
7. **Tier seed approval (before Live):** review and approve the seeded tier lists and provider overrides file from the first live catalog discovery.
8. **Legal drafts:** review `/privacy` and `/terms` before launch (Phase 8).
9. **License:** "All rights reserved, BotVibe AI LLC" unless the owner says otherwise.
10. **Later phases (billing, languages, MCP, EvoAgentX):** each gets its own plan and approval when its turn comes.

---

## 25. Builder's calls (settled here, easy to change)

- npm workspaces; TypeScript strict; Hono for HTTP routing; Zod for validation; Vitest for tests; Wrangler 4.
- Durable Objects use SQLite storage with the declarative `exports` config; cross-Worker DO bindings use `script_name`.
- Gateway → Router uses a service-binding `fetch()` call (streaming). Vault and State calls use service binding RPC.
- Tail Worker → Analytics Engine binding + HTTP ingest through the Gateway → Async → R2 / Queue → D1. Tail Workers do not bind Queues directly.
- Defaults: max request body 1 MB; first-byte timeout 20 s; stream stall timeout 60 s; cooldown base 15 s, backoff cap 300 s, reset-aware cap 900 s; per-key rate limit 120 requests/minute (overridable per workspace); Level 1 cache TTL 24 h; Level 2 similarity threshold 0.97; Level 2 time budget 1 s.
- Workspace settings and caps live in the `WorkspaceState` Durable Object; D1 keeps the permanent record.
- Site built as static pages (Astro) with small scripts for the live ticker and estimator; dashboard and console as React single-page apps on their own Workers.
- Commit style: Conventional Commits. Local commits on the working branch; the owner approves pushes/merges.
- Model IDs are never hardcoded as facts: preferred tier lists are seeded from the first live catalog discovery, committed for owner approval, and stored as editable data.
- Catalog facts discovery does not return live in `packages/core/src/data/provider-rules.ts`. Unknown price leaves a model out of auto and out of the savings baseline; unknown cache rule leaves Level 3 passive.
- Level 3 session identity: `x-ci-session-id` header, else a fingerprint of workspace + first system message + first user message. Reuse counts as expected after two sightings of the same fingerprint inside the cache window.
- Public numbers include only workspaces with `public_stats_enabled = 1`. Smoke and test workspaces use `0`.
- The CometAPI affiliate link lives in one content constant shared by the site, docs, and console sign-up buttons. It is never copied page by page. Links use `rel="sponsored nofollow noopener"` plus the visible disclosure line.
