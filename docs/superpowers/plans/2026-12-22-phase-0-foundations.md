# Phase 0 — Repo Foundations Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give `botvibeai/CostImplodeAI-Platinum` a clean, checked foundation: npm workspaces, strict TypeScript, ESLint, Vitest, CI, repo docs, and policies. No app code and no Cloudflare changes.

**Architecture:** Root npm workspace with `packages/*` and `workers/*` globs. `packages/core` is the first workspace package. In this phase it exists only to prove that workspace resolution, TypeScript, ESLint, Vitest, and CI agree. Docs and GitHub config sit beside it.

**Tech Stack:** Node 24, npm 11 workspaces, TypeScript (strict, bundler resolution), ESLint 9 flat config with typescript-eslint, Vitest, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-12-22-costimplodeai-platinum-design.md` (sections 19, 20 Phase 0, 21)

## Global Constraints

- Phase 0 only: no Worker code, no landing site, no Cloudflare commands, no DNS.
- Hard boundary: never touch `costimplodeai.com` or any existing Cloudflare Worker.
- No secrets in the repo. `.dev.vars*` and `.env*` are ignored; example files are allowed.
- License: "All rights reserved, BotVibe AI LLC".
- Commands that must pass at the end: `npm run typecheck`, `npm run lint`, `npm test`.

## Review Focus

- A workspace import that passes in Vitest but fails in `tsc` (or the reverse): pinned by the `@ci/core` smoke test plus `tsc --noEmit` over the same import.
- Local Node version drift from CI: CI pins Node 24; `engines` declares `>=24`.
- A secret file slipping into git: `.gitignore` ignores `.dev.vars*` and `.env*` while keeping the example files.
- A check that cannot run on a clean checkout: `npm ci` relies only on `package-lock.json`.

---

### Task 1: Root workspace, TypeScript, test runner, lint

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `tsconfig.json`, `eslint.config.js`, `vitest.config.ts`
- Create: `packages/core/package.json`, `packages/core/src/index.ts`, `packages/core/test/smoke.test.ts`
- Create: `.gitignore`, `.editorconfig`, `.dev.vars.example`
- Test: `packages/core/test/smoke.test.ts`

**Interfaces:**
- Produces: `@ci/core` exports `PLATFORM = "CostImplodeAI Platinum"`. Later phases replace this scaffold with real logic.

- [ ] **Step 1: Write the config and scaffold files listed above.**
- [ ] **Step 2: Install dev dependencies and create the lockfile.**

  Run: `npm install --save-dev typescript eslint @eslint/js typescript-eslint globals vitest @types/node`
  Expected: `package-lock.json` is created; `@ci/core` is linked in `node_modules/@ci/core`.

- [ ] **Step 3: Run all checks.**

  Run: `npm run typecheck && npm run lint && npm test`
  Expected: typecheck exits 0, lint exits 0, Vitest reports 1 passed test.

- [ ] **Step 4: Commit.**

  ```bash
  git add package.json package-lock.json tsconfig.base.json tsconfig.json eslint.config.js vitest.config.ts .gitignore .editorconfig .dev.vars.example packages/core
  git commit -m "chore: add workspace, TypeScript, lint, and test foundations"
  ```

### Task 2: Repo documents and GitHub config

**Files:**
- Modify: `README.md`
- Create: `CONTRIBUTING.md`, `SECURITY.md`, `LICENSE`
- Create: `.github/CODEOWNERS`, `.github/pull_request_template.md`, `.github/dependabot.yml`, `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: the `npm run check` script from Task 1.
- Produces: the CI workflow that runs typecheck, lint, and tests on every push and pull request.

- [ ] **Step 1: Write the documents and GitHub config listed above.**
- [ ] **Step 2: Re-run every check.**

  Run: `npm run check`
  Expected: typecheck, lint, and tests all pass.

- [ ] **Step 3: Commit.**

  ```bash
  git add README.md CONTRIBUTING.md SECURITY.md LICENSE .github
  git commit -m "docs: add README, contribution and security policies, and CI"
  ```
