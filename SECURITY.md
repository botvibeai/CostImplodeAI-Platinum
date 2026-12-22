# Security Policy

## Supported versions

This repository is under active development. Only the latest commit on `main`
receives security fixes.

## Reporting a vulnerability

Use GitHub private vulnerability reporting: open the **Security** tab of this
repository and click **Report a vulnerability**. Do not open a public issue for
a vulnerability.

Please include:

- What you found and where (file, endpoint, or feature)
- Steps to reproduce
- Impact
- Any suggested fix

## Scope

- **In scope:** code in this repository, and the new `ci-primary-*` Cloudflare
  resources once they exist.
- **Out of scope:** the existing `costimplodeai.com` website, other BotVibe AI
  LLC services, and existing Cloudflare Workers. Do not test against them.

## Secrets

Never commit API keys, tokens, or provider keys. If a secret is exposed, revoke
it at the source first, then tell us.
