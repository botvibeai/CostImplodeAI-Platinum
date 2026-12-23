# APInex price list (your AI supply)

Snapshot: 2026-12-23. Source: live catalog https://api.apinex.bond/api/public/models and APInex docs (https://apinex.bond/pricing.md, /developers/models/billing, /developers/balance, /developers/errors, /developers/models/images, /developers/tools/voice). Prices and weights change; check the live catalog before launch.

## How billing works

- **Paid models have no weight.** You pay the input and output price in USD per 1M tokens. Input and output are the same for most paid text models; Jev Group decisions models have free output ($0).
- **Free models (`free/*`) cost $0 from the wallet.** Each request spends `ceil((input_tokens + output_tokens) × weight)` tokens from the free token pool. The dashboard shows the weight as ×N.
- **Real tokens from a pool = pool ÷ weight.** Weight 4 gives 250,000 real tokens from a 1M pool. Weight 2 gives 500,000 real tokens from a 1M pool.
- **Prefer the lowest weight for free work.** Weight 2 is better than weight 4. Weight is dynamic: it rises when the shared free capacity is busy.
- **Rate limits are per account, not per key.** All keys and IPs on one account share one RPM bucket. RPD (requests per day) applies only to free models while a subscription is active. Paid models do not count toward RPD.

## Free pools and limits (APInex docs, 2026-12-23)

| Plan | Free-model tokens | RPD (free requests / UTC day) | RPM (whole account) |
| --- | --- | --- | --- |
| No subscription | 25M free tokens per day after $7+ in top-ups and daily check-in | No RPD cap | 15 RPM |
| $10 · 20 days | 800M free-model tokens | 600 / day | 15 RPM |
| $20 · 30 days | 1.8B free-model tokens | 1,000 / day | 30 RPM |
| $30 · 30 days | 3.7B free-model tokens | 1,500 / day | 60 RPM |
| $50 · 30 days | 7.5B free-model tokens | 2,000 / day | 100 RPM |
| $100 · 30 days | 15B free-model tokens | 3,000 / day | 200 RPM |

- RPD exists only while a subscription is active. It counts successful free-model requests only; paid models never count. It resets at 00:00 UTC. When RPD is spent, free calls return HTTP 429 until reset. A reset costs $5.
- RPM is shared across every key and IP on the account. Burning $APINEX adds up to +60 RPM. A 429 carries `x-ratelimit-limit`, `x-ratelimit-remaining`, `x-ratelimit-reset`, and `retry-after`.
- The public pricing page listed 700M / 1.6B tokens for the $10 / $20 plans on the same date. Check `GET /v1/subscription` for the live numbers of your account.
- Free-model timeout/rate limits are tight (15 RPM by default, shared pool). Paid models can run when the free lane is rate-limited.

## Best free picks (daily-free chat models, lowest weight first)

Rule: use a free model when it can do the job, and pick the lowest weight. Weight 4 means 250,000 real tokens from a 1M pool; weight 2 means 500,000. In this snapshot no daily-free chat model has weight 2 or 3. `free/drex-v2.0` has weight 3 but is decisions-only (no chat).

| Model | Weight | Real tokens / 1M pool | Real tokens / 25M day | Daily free |
| --- | ---: | ---: | ---: | --- |
| `free/deepseek-v4.1-flash` | ×4 | 250,000 | 6,250,000 | yes |
| `free/glm-5.3-flash` | ×4 | 250,000 | 6,250,000 | yes |
| `free/minimax-m3.1-flash` | ×4 | 250,000 | 6,250,000 | yes |
| `free/muse-spark-1.3` | ×4 | 250,000 | 6,250,000 | yes |
| `free/qwen4-35B-A3B` | ×4 | 250,000 | 6,250,000 | yes |
| `free/deepseek-v4-flash-0731` | ×5 | 200,000 | 5,000,000 | yes |
| `free/deepseek-v4-pro-0813` | ×5 | 200,000 | 5,000,000 | yes |
| `free/deepseek-v4.1-flash-1214` | ×5 | 200,000 | 5,000,000 | yes |
| `free/glm-5.3-flashx` | ×5 | 200,000 | 5,000,000 | yes |
| `free/qwen-3.8-max` | ×5 | 200,000 | 5,000,000 | yes |
| `free/glm-5.3` | ×6 | 166,666 | 4,166,666 | yes |
| `free/gpt-6-luna` | ×6 | 166,666 | 4,166,666 | yes |
| `free/kimi-k3` | ×6 | 166,666 | 4,166,666 | yes |

Subscription-only free models (need an active plan) are listed in the full table below. Weights seen: ×5 to ×7.

## All free models (24)

| Model | Context | Weight | Sub weight | Daily free | Real tokens / 1M | Real tokens / 25M day | Health | Notes |
| --- | --- | ---: | ---: | --- | ---: | ---: | --- | --- |
| `free/drex-v2.0` | 131K | ×3 | ×2 | yes | 333,333 | 8,333,333 | live | decisions only (no chat) |
| `free/deepseek-v4.1-flash` | 1M | ×4 | ×3 | yes | 250,000 | 6,250,000 | live | — |
| `free/glm-5.3-flash` | 1M | ×4 | ×3 | yes | 250,000 | 6,250,000 | live | — |
| `free/minimax-m3.1-flash` | 1M | ×4 | ×3 | yes | 250,000 | 6,250,000 | live | — |
| `free/muse-spark-1.3` | 1M | ×4 | ×3 | yes | 250,000 | 6,250,000 | live | — |
| `free/qwen4-35B-A3B` | 1M | ×4 | ×3 | yes | 250,000 | 6,250,000 | live | — |
| `free/deepseek-v4-flash-0731` | 1M | ×5 | ×3 | yes | 200,000 | 5,000,000 | live | — |
| `free/deepseek-v4-pro-0813` | 1M | ×5 | ×3 | yes | 200,000 | 5,000,000 | live | — |
| `free/deepseek-v4.1-flash-1214` | 1M | ×5 | ×3 | yes | 200,000 | 5,000,000 | live | — |
| `free/glm-5.3-flashx` | 1M | ×5 | ×3 | yes | 200,000 | 5,000,000 | partial | — |
| `free/qwen-3.8-max` | 1M | ×5 | ×3 | yes | 200,000 | 5,000,000 | live | — |
| `free/gemini-3.1-pro` | 1M | ×5 | ×3 | no (subscription only) | 200,000 | 5,000,000 | live | subscription only |
| `free/gemini-3.8-flash` | 1M | ×5 | ×3 | no (subscription only) | 200,000 | 5,000,000 | live | subscription only |
| `free/hy4-flash` | 1M | ×5 | ×3 | no (subscription only) | 200,000 | 5,000,000 | live | subscription only; fallback-alias, hy4-upstream-unverified |
| `free/kimi-k2.8` | 1M | ×5 | ×3 | no (subscription only) | 200,000 | 5,000,000 | live | subscription only |
| `free/mimo-v2.6-flash` | 1M | ×5 | ×3 | no (subscription only) | 200,000 | 5,000,000 | live | subscription only |
| `free/mimo-v2.6-pro` | 1M | ×5 | ×3 | no (subscription only) | 200,000 | 5,000,000 | live | subscription only |
| `free/minimax-m3` | 1M | ×5 | ×3 | no (subscription only) | 200,000 | 5,000,000 | live | subscription only |
| `free/glm-5.3` | 1M | ×6 | ×4 | yes | 166,666 | 4,166,666 | live | — |
| `free/gpt-6-luna` | 1M | ×6 | ×3 | yes | 166,666 | 4,166,666 | live | — |
| `free/kimi-k3` | 1M | ×6 | ×3 | yes | 166,666 | 4,166,666 | live | — |
| `free/hy4` | 1M | ×6 | ×3 | no (subscription only) | 166,666 | 4,166,666 | live | subscription only |
| `free/claude-opus-4.6` | 1M | ×7 | ×3 | no (subscription only) | 142,857 | 3,571,428 | live | subscription only |
| `free/claude-sonnet-4.6` | 1M | ×7 | ×3 | no (subscription only) | 142,857 | 3,571,428 | live | subscription only |

## Paid text models (35)

| Model | Family | Context | Input $/1M | Output $/1M | Health | Notes |
| --- | --- | --- | ---: | ---: | --- | --- |
| `drex-v2.0` | Jev Group | 131K | $0.04 | $0 | live | decisions only (no chat) |
| `jev-1.13` | Jev Group | 64K | $0.042 | $0 | live | decisions only (no chat) |
| `deepseek-v4-flash` | DeepSeek | 1M | $0.05 | $0.05 | live | — |
| `glm-5.3-flash` | GLM | 1M | $0.05 | $0.05 | live | — |
| `muse-ember-1.1` | Muse | 1M | $0.05 | $0.05 | live | — |
| `deepseek-v4.1-flash` | DeepSeek | 1M | $0.06 | $0.06 | live | — |
| `deepseek-v4.1-flash-1214` | DeepSeek | 1M | $0.06 | $0.06 | live | — |
| `claude-haiku-5.5` | Claude | 1M | $0.07 | $0.07 | partial | — |
| `deepseek-v4-pro` | DeepSeek | 1M | $0.07 | $0.07 | live | — |
| `gpt-6-luna` | GPT | 1M | $0.075 | $0.075 | live | — |
| `gemini-3.8-flash` | Gemini | 1M | $0.1 | $0.1 | live | — |
| `mimo-v2.6-flash` | Mimo | 1M | $0.1 | $0.1 | live | — |
| `mimo-v2.6-pro` | Mimo | 1M | $0.1 | $0.1 | live | — |
| `minimax-m3.1-flash` | MiniMax | 1M | $0.1 | $0.1 | live | — |
| `minimax-m4` | MiniMax | 1M | $0.1 | $0.1 | live | — |
| `glm-5.4` | GLM | 1M | $0.15 | $0.15 | live | — |
| `gpt-6.1-terra` | GPT | 1M | $0.17 | $0.17 | live | — |
| `muse-spark-1.3` | Muse | 1M | $0.25 | $0.25 | live | — |
| `gemini-4-hydrogen` | Gemini | 1M | $0.3 | $0.3 | live | — |
| `gpt-6.2-sol` | GPT | 1M | $0.3 | $0.3 | live | — |
| `grok-4.7` | Grok | 500K | $0.3 | $0.3 | live | — |
| `hy4-preview` | Tencent | 1M | $0.3 | $0.3 | live | — |
| `kimi-k3.1-pro` | Kimi | 1M | $0.3 | $0.3 | live | — |
| `claude-sonnet-5.5` | Claude | 1M | $0.4 | $0.4 | live | — |
| `deepseek-v4.1-flash-1017-uncensored` | Uncensored Group | 1M | $0.4 | $1.1 | live | — |
| `deepseek-v4.1-flash-1214-uncensored` | Uncensored Group | 1M | $0.4 | $1.1 | no_data | — |
| `muse-wonder` | Muse | 1M | $0.4 | $0.4 | partial | — |
| `claude-opus-5.5` | Claude | 1M | $0.5 | $0.5 | live | — |
| `gemini-4-argon` | Gemini | 1M | $0.5 | $0.5 | live | — |
| `gemini-4-carbon` | Gemini | 1M | $0.5 | $0.5 | live | — |
| `gemini-4-neon` | Gemini | 1M | $0.5 | $0.5 | live | — |
| `glm-5.3-flash-uncensored` | Uncensored Group | 1M | $0.5 | $1.3 | no_data | — |
| `gpt-6.3-astra` | GPT | 1M | $0.5 | $0.5 | live | — |
| `claude-fable-5.2` | Claude | 1M | $1 | $1 | live | — |
| `kimi-k3.1-pro-uncensored` | Uncensored Group | 1M | $1 | $2.5 | no_data | — |

## Image, video, and voice

APInex's public model catalog lists text models only. What the APInex docs publish for media (2026-12-23):

- **Images:** `POST /v1/images/generations` and `POST /v1/images/edits`. Example model IDs: `grok-imagine-2`, `gemini-3.1-flash-image`. Billed per generated image from the token balance. Per-image rate is not published.
- **Video:** no video endpoint or price table is published in the APInex docs.
- **Voice:** `/v1/tools/voice` STT and TTS. STT bills 400 balance tokens per audio second (minimum 1 second, rounded up). TTS bills 60 balance tokens per character (maximum 20,000 characters). Each has a 30 RPM cap and also counts toward account RPM. Voice tokens come from the free allowance or active subscription when the hold fits, otherwise from the USD wallet. $1 = 1,000,000 balance tokens, so the docs' rates are $0.0004/sec ($0.024/min) for STT and $0.00006/char ($0.06 per 1K chars) for TTS.

The white-label catalog lists 16 media models. Their rates below are the white-label catalog rate ÷ 5 (the 5× rule is exact on all 35 shared paid text models; APInex does not publish a media price table). Treat media rates as unconfirmed until you see live debits.

| Model | Type | Unit | Tokens per unit | APInex $/1M (implied ÷5) | Implied per unit |
| --- | --- | --- | ---: | ---: | ---: |
| `grok-imagine-2` | Image | / image | 7,000 | $0.07 | $0.00049/image |
| `gemini-3.1-flash-image` | Image | / image | 8,000 | $0.08 | $0.00064/image |
| `gpt-image-1` | Image | / image | 12,000 | $0.12 | $0.00144/image |
| `imagen-4` | Image | / image | 10,000 | $0.1 | $0.001/image |
| `flux-2-pro` | Image | / image | 9,000 | $0.09 | $0.00081/image |
| `veo-3.1` | Video | / sec | 40,000 | $0.4 | $0.016/sec |
| `sora-2` | Video | / sec | 35,000 | $0.35 | $0.01225/sec |
| `kling-2.1` | Video | / sec | 25,000 | $0.25 | $0.00625/sec |
| `grok-imagine-video` | Video | / sec | 20,000 | $0.2 | $0.004/sec |
| `nova-3` | Voice | / audio sec | 400 | $0.04 | $0.000016/sec ($0.00096/min) |
| `whisper-1` | Voice | / audio sec | 400 | $0.06 | $0.000024/sec ($0.00144/min) |
| `aura-2-thalia-en` | Voice | / char | 60 | $0.06 | $0.0000036/char ($0.0036/1K chars) |
| `aura-2-andromeda-en` | Voice | / char | 60 | $0.06 | $0.0000036/char ($0.0036/1K chars) |
| `aura-2-estrella-es` | Voice | / char | 60 | $0.06 | $0.0000036/char ($0.0036/1K chars) |
| `tts-1` | Voice | / char | 60 | $0.06 | $0.0000036/char ($0.0036/1K chars) |
| `tts-1-hd` | Voice | / char | 60 | $0.12 | $0.0000072/char ($0.0072/1K chars) |

Note: the docs' voice rates ($0.024/min STT, $0.06 per 1K chars TTS) are higher than the ÷5 numbers above. The white-label catalog's voice unit prices match the docs' rates, not ÷5. Confirm voice debits with a live call.

Live catalog: https://api.apinex.bond/api/public/models
