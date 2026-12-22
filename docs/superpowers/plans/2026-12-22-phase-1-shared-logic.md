# Phase 1 — Shared Logic Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the pure shared logic for CostImplodeAI Platinum: core rules in `@ci/core` and Native1API/CometAPI adapter helpers in `@ci/providers`, proven by unit tests. No network, no Cloudflare.

**Architecture:** `packages/core` holds Web-API-only TypeScript (Web Crypto; no Node imports) so it runs unchanged in Workers and Vitest. `packages/providers` depends on `@ci/core` and holds endpoint constants, model-list calls (fetch injected), soft-error detection, and rate-limit header parsing. All rules are pure functions with data-driven tables.

**Tech Stack:** TypeScript 6 strict, Vitest 5, Web Crypto, npm workspaces.

**Spec:** `docs/superpowers/specs/2026-12-22-costimplodeai-platinum-design.md` (sections 4.4, 10, 11, 12.2, 13.1)

## Global Constraints

- No network calls in tests. No Cloudflare, no Workers, no D1/DO code in this phase.
- Worker-facing logic uses only web-standard APIs (`crypto`, `TextEncoder`, `fetch`, `Headers`, `Response`).
- Never log or return raw keys. Client keys are `ci_live_` + 32 random bytes (base64url); only the SHA-256 hash and the 12-character display prefix are kept.
- CometAPI sign-up URL is the owner's affiliate link `https://www.cometapi.com/?ref=ciaiv1`.
- `npm run check` (typecheck + lint + test) must pass.

## Review Focus

- Odd prompt shapes: content as an array of parts, empty messages, missing fields, huge text. Scoring must not throw and must stay 0–100.
- Two-key rule and forced modes: every combination of mode, keys, and cooldown yields a plan or the documented `CiError`. Never a silent fallback to a disallowed lane.
- Unknown or sentinel prices (`$0` free, `-1`, missing): never treated as paid auto candidates or as the frontier baseline.
- Secret shapes in logs: keys in headers, nested objects, and JSON-like text are redacted. Prose mentioning "rate limit" is not corrupted.
- Header casing and odd duration strings: rate-limit parsing accepts `Headers` and plain objects in any casing.

---

### Task 1: Core primitives (`@ci/core`)

**Files:** `packages/core/src/types.ts`, `errors.ts`, `plans.ts`, `ids.ts`, `redaction.ts`; tests under `packages/core/test/`.

**Interfaces (produced):**
- `CiError`, `ERROR_STATUS`, `CiErrorCode`; `CiError.toBody()` returns the OpenAI-style error body.
- `PLANS`: free 25,000, pro 250,000, team 1,500,000 monthly requests.
- `newId(prefix)`, `generateClientKey()` → `{ key, prefix }`, `hashClientKey(key)`, `timingSafeEqual(a, b)`.
- `redactString(text)`, `redactValue(value)`.

- [x] Write tests: error status table, key format/prefix/hash, redaction cases (key, Bearer, nested `apiKey`, prose not corrupted).
- [x] Run tests and confirm they fail (modules missing).
- [x] Implement the five files.
- [x] Run tests; expect pass. Commit.

### Task 2: Catalog normalization, pricing, cooldowns (`@ci/core`)

**Files:** `packages/core/src/catalog.ts`, `cost.ts`, `cooldown.ts`, `data/provider-rules.ts`; tests under `packages/core/test/`.

**Interfaces:** `normalizeCatalog(raw, provider, fetchedAt)`, `normalizeModel(raw, provider)`; `computeCostUsd(usage, price, options)`, `computeSavingsUsd(baseline, cost)`; `computeCooldownSeconds(failures, retryAfter?)`, `isCooling(until, now)`, `nextFailureCount(prev)`; `getProviderRuleOverride(provider, modelId)`.

- [x] Tests: OpenAI-style and full-pricing fixtures; `$0` and `-1` sentinels; missing price → `pricingKnown: false`; `free/` prefix; cost with reasoning and cached tokens; negative savings; cooldown growth, caps, reset-aware behavior.
- [x] Watch fail, implement, watch pass. Commit.

### Task 3: Routing, scoring, exact-cache key (`@ci/core`)

**Files:** `packages/core/src/routing/score.ts`, `routing/policy.ts`, `cache/exact.ts`, `index.ts`; tests under `packages/core/test/`.

**Interfaces:** `scorePrompt(input)` → `{ score, tier, signals }`; `effectiveMode(master, workspaceMode)`, `effectiveWorkspaceMode(workspaceMode, keys)`, `frontierReference(primaryCatalog)`, `selectTierCandidates(tier, catalog, preferredOverride?)`, `planRoute(input)` → `{ requestedModel, tier, baselineModel, candidates }`; `isExactCacheEligible(input)`, `canonicalJson(value)`, `buildExactCacheKey(input)`.

- [x] Tests: sample prompts per tier; mode/key/cooldown matrix; auto same-model backup match; frontier reference; exact-cache key stability and differences; eligibility rules.
- [x] Watch fail, implement, watch pass. Commit.

### Task 4: Provider adapters (`@ci/providers`)

**Files:** `packages/providers/package.json`, `src/endpoints.ts`, `models.ts`, `soft-errors.ts`, `rate-limit.ts`, `index.ts`; tests under `packages/providers/test/`.

**Interfaces:** `PROVIDERS`, `chatCompletionsUrl`, `modelsUrl`, `providerAuthHeaders`, `buildUpstreamChatBody`; `listProviderModels(provider, apiKey, fetchImpl?)`; `detectSoftErrorText`, `detectSoftErrorInBody`, `inspectSseChunk`; `parseDurationSeconds`, `parseRetryAfterSeconds`.

- [x] Tests with a fake fetch: success, 401, 429 with Retry-After, network error; soft-error body and stream chunk cases; duration and header parsing.
- [x] Watch fail, implement, watch pass. Wire tsconfig and Vitest aliases. Commit.

### Task 5: Full check and close-out

- [x] Run `npm run check`; expect typecheck, lint, and tests all pass.
- [x] Commit any fixes; push the working branch.
