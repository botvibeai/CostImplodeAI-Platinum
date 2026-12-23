# CostImplodeAI Platinum

BYOK (bring your own key) AI cost-reduction gateway. Customers connect their own
[Native1API](https://native1api.com) key (primary gateway) and
[CometAPI](https://www.cometapi.com) key (backup for Native1API downtime), and
send AI requests through one OpenAI-compatible endpoint. Native1API handles
every request first. If it fails, is rate-limited, times out, or is cooling
down, the request retries on CometAPI.

> **Project status:** phased build. The six backend Workers (Phases 2-3) are
> deployed on Cloudflare at `api.costimplodeai.com` in Standby. The operator
> master switch is `force_cometapi_only`, so the gateway runs on CometAPI only
> until Native1API is funded and healthy. Web, dashboard, and console Workers
> (later phases) are not built yet. The full plan is in the
> [design document](docs/superpowers/specs/2026-12-22-costimplodeai-platinum-design.md).

## Price lists

- [APInex price list (your AI supply)](docs/pricing/apinex.md): paid text, free models with weights, image/video/voice, RPM/RPD limits.
- [Native1API price list (your white label)](docs/pricing/native1api.md): the same list at 5× paid rates.

Auto routing (`aetherius/auto`) uses a free model first when one fits the request:
lowest weight wins, daily-free only. Free calls have their own budget (15 RPM,
600 free requests per UTC day per workspace); when it is spent or the provider
returns 429, the request falls back to paid. Free weights for Native1API models
come from the APInex supply catalog.

## Planned system

- **API:** `api.costimplodeai.com` — OpenAI-compatible `/v1/chat/completions`,
  `/v1/models`, health, and public stats endpoints.
- **Switches:** workspace mode (Auto / Native1API only / CometAPI only), an
  operator master switch, and a launch switch (Standby / Live / Maintenance)
  for a safe flip-on.
- **Keys:** encrypted BYOK vault. Provider keys are never logged or sent to the
  browser. CostImplodeAI client keys are shown once and stored hashed.
- **Limits:** plan request caps, daily and monthly budget caps, per-minute rate
  limits, provider cooldowns.
- **Caching:** Level 1 exact, Level 2 semantic (Vectorize), Level 3 prefix guard.
- **Logs and analytics:** a Tail Worker saves cleaned logs and counts for the
  dashboard and future EvoAgentX QC agents.
- **Web:** landing site and docs at `app.costimplodeai.com`; public savings
  dashboard at `dash.costimplodeai.com`; private console at
  `console.costimplodeai.com`.

### Workers (9 when all phases are done)

| Worker | Name | Phase | Job |
|---|---|---|---|
| Gateway | `ci-primary-gateway` | 2 | Public API front door, admin commands, public read routes |
| Router (Aetherius) | `ci-primary-aetherius` | 2 | Model and lane selection, cache, failover, cost and savings |
| Vault | `ci-primary-vault` | 2 | Encrypted key storage, key checks, catalog refresh |
| State | `ci-primary-state` | 2 | Launch switch and workspace state (Durable Objects) |
| Async | `ci-primary-async` | 2 | Queue consumer, totals, public stats, log files |
| Tail | `ci-primary-tail` | 2 | Log cleaning, counts, forwarding to Async |
| Web | `ci-primary-web` | 5 | Landing site, gateway pages, docs, SEO and GEO files, PWA |
| Dashboard | `ci-primary-dash` | 6 | Public savings dashboard |
| Console | `ci-primary-console` | 7 | Private workspace panel |

## Repository layout (planned)

```
workers/    gateway, aetherius, vault, state, async, tail, web, dash, console
packages/   core, providers, db, ui, testing
scripts/    provision, migrate, admin, deploy, smoke, clone-stack
docs/       design, plans, architecture, runbooks, telemetry schema, decisions
```

`packages/` holds the shared logic, provider, DB, Cloudflare, and test helpers.
`workers/` holds the six backend Workers; front-end Workers come in later phases.

## Getting started

Requirements: Node 24 or newer, npm 11 or newer.

```bash
npm install
npm run check   # typecheck, lint, tests
```

For local Worker development (from Phase 2), copy `.dev.vars.example` to
`.dev.vars` and fill in test values. `.dev.vars` is ignored by git. Never
commit real values.

## Documentation

- [Design document](docs/superpowers/specs/2026-12-22-costimplodeai-platinum-design.md)
- [Phase 0 plan](docs/superpowers/plans/2026-12-22-phase-0-foundations.md)

## Scope fence

- New build only. Nothing here modifies the existing `costimplodeai.com` site,
  its hosting records, or any existing Cloudflare Worker.
- Every new Cloudflare resource is named `ci-primary-*`. The later standby
  clone uses `ci-secondary-*`.
- No secrets in this repository.

## Security

See [SECURITY.md](SECURITY.md).

## License

Proprietary. Copyright (c) 2026 BotVibe AI LLC. All rights reserved. See
[LICENSE](LICENSE).
