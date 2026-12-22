# Contributing

## Ground rules

- Follow the [design document](docs/superpowers/specs/2026-12-22-costimplodeai-platinum-design.md).
  Work outside the approved design and phase needs owner approval first.
- Never touch the existing `costimplodeai.com` site, its hosting records, or any
  existing Cloudflare Worker. New Cloudflare resources use `ci-primary-*` names
  (`ci-secondary-*` for the later standby clone).
- Never commit secrets, provider keys, client keys, or real prompt or answer
  data. Use `.dev.vars` locally (ignored by git); `.dev.vars.example` lists the
  variable names.

## Setup

Requirements: Node 24 or newer, npm 11 or newer.

```bash
npm install
npm run check
```

`npm run check` runs:

1. `npm run typecheck` — TypeScript, no emit
2. `npm run lint` — ESLint
3. `npm test` — Vitest

## Before you commit

- `npm run check` passes.
- New behavior has a test that failed before the change and passes after it.
- One logical change per commit. Use Conventional Commits:
  `feat(gateway): ...`, `fix(vault): ...`, `docs: ...`, `chore: ...`.
- No build output (`dist/`, `.wrangler/`) and no secrets in the commit.

## Pull requests

- Work on a branch; do not push directly to `main`.
- Fill in the pull request template checklist.
- Keep the scope tight: only what the linked task or design section asks for.
