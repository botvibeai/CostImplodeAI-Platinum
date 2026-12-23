# Native1API price list (your white label) — paid rates are 5× APInex

Snapshot: 2026-12-23. Source: live catalog https://native1api.com/api/public/models (87 models) and the APInex catalog https://api.apinex.bond/api/public/models for free weights. Check the live catalog before launch.

## Rules

- **Paid rates are 5× APInex.** All 35 paid text models in both live catalogs checked at exactly 5.00× on 2026-12-23. Native1API-only models are shown at their catalog rate, with APInex ÷ 5 beside them.
- **Paid models have no weight.** You pay input and output USD per 1M tokens.
- **Free models (`free/*`) cost $0 and have a weight.** Real tokens = pool ÷ weight. Weight 4 → 250,000 real tokens from a 1M pool. Weight 2 → 500,000. Prefer the lowest weight.
- **Free weights:** Native1API's public catalog sends `weight: null` and `levelWeight: true` for free models. The ×N weights below are copied from the APInex catalog for the same model IDs (same free pool). Two Native1API-only free models have no published weight.
- **Rate limits (same APInex supply pool):** 15 RPM per account by default, shared by all keys and IPs. RPD applies only to free models while a subscription is active: 600 / 1,000 / 1,500 / 2,000 / 3,000 per UTC day by plan. Paid models do not count toward RPD. No subscription = no RPD cap. See [apinex.md](apinex.md).

## Best free picks (daily-free chat models, lowest weight first)

Rule: use a free model when it can do the job, and pick the lowest weight. Weights marked * come from the APInex catalog (Native1API does not publish numeric weights).

| Model | Weight | Real tokens / 1M pool | Real tokens / 25M day | Daily free |
| --- | ---: | ---: | ---: | --- |
| `free/deepseek-v4.1-flash` | ×4* | 250,000 | 6,250,000 | yes |
| `free/glm-5.3-flash` | ×4* | 250,000 | 6,250,000 | yes |
| `free/minimax-m3.1-flash` | ×4* | 250,000 | 6,250,000 | yes |
| `free/muse-spark-1.3` | ×4* | 250,000 | 6,250,000 | yes |
| `free/qwen4-35B-A3B` | ×4* | 250,000 | 6,250,000 | yes |
| `free/deepseek-v4-flash-0731` | ×5* | 200,000 | 5,000,000 | yes |
| `free/deepseek-v4-pro-0813` | ×5* | 200,000 | 5,000,000 | yes |
| `free/glm-5.3-flashx` | ×5* | 200,000 | 5,000,000 | yes |
| `free/qwen-3.8-max` | ×5* | 200,000 | 5,000,000 | yes |
| `free/glm-5.3` | ×6* | 166,666 | 4,166,666 | yes |
| `free/gpt-6-luna` | ×6* | 166,666 | 4,166,666 | yes |
| `free/kimi-k3` | ×6* | 166,666 | 4,166,666 | yes |

Free models not in the APInex live catalog (no weight published): `free/minimax-m3.1` (chat), `free/jev-1.13` (decisions only, no chat). Subscription-only free models follow the same weights as APInex where matched.

## All free models (25)

| Model | Context | Kind | Weight | Sub weight | Daily free | Real tokens / 1M | Real tokens / 25M day | Health |
| --- | --- | --- | ---: | ---: | --- | ---: | ---: | --- |
| `free/drex-v2.0` | 131K | decisions only | ×3* | ×2* | yes | 333,333 | 8,333,333 | live |
| `free/deepseek-v4.1-flash` | 1M | chat | ×4* | ×3* | yes | 250,000 | 6,250,000 | live |
| `free/glm-5.3-flash` | 1M | chat | ×4* | ×3* | yes | 250,000 | 6,250,000 | live |
| `free/minimax-m3.1-flash` | 1M | chat | ×4* | ×3* | yes | 250,000 | 6,250,000 | live |
| `free/muse-spark-1.3` | 1M | chat | ×4* | ×3* | yes | 250,000 | 6,250,000 | live |
| `free/qwen4-35B-A3B` | 1M | chat | ×4* | ×3* | yes | 250,000 | 6,250,000 | live |
| `free/deepseek-v4-flash-0731` | 1M | chat | ×5* | ×3* | yes | 200,000 | 5,000,000 | live |
| `free/deepseek-v4-pro-0813` | 1M | chat | ×5* | ×3* | yes | 200,000 | 5,000,000 | live |
| `free/glm-5.3-flashx` | 1M | chat | ×5* | ×3* | yes | 200,000 | 5,000,000 | partial |
| `free/qwen-3.8-max` | 1M | chat | ×5* | ×3* | yes | 200,000 | 5,000,000 | live |
| `free/gemini-3.1-pro` | 1M | chat | ×5* | ×3* | no (subscription only) | 200,000 | 5,000,000 | live |
| `free/gemini-3.8-flash` | 1M | chat | ×5* | ×3* | no (subscription only) | 200,000 | 5,000,000 | live |
| `free/hy4-flash` | 1M | chat | ×5* | ×3* | no (subscription only) | 200,000 | 5,000,000 | live |
| `free/kimi-k2.8` | 1M | chat | ×5* | ×3* | no (subscription only) | 200,000 | 5,000,000 | live |
| `free/mimo-v2.6-flash` | 1M | chat | ×5* | ×3* | no (subscription only) | 200,000 | 5,000,000 | live |
| `free/mimo-v2.6-pro` | 1M | chat | ×5* | ×3* | no (subscription only) | 200,000 | 5,000,000 | live |
| `free/minimax-m3` | 1M | chat | ×5* | ×3* | no (subscription only) | 200,000 | 5,000,000 | live |
| `free/glm-5.3` | 1M | chat | ×6* | ×4* | yes | 166,666 | 4,166,666 | live |
| `free/gpt-6-luna` | 1M | chat | ×6* | ×3* | yes | 166,666 | 4,166,666 | live |
| `free/kimi-k3` | 1M | chat | ×6* | ×3* | yes | 166,666 | 4,166,666 | live |
| `free/hy4` | 1M | chat | ×6* | ×3* | no (subscription only) | 166,666 | 4,166,666 | live |
| `free/claude-opus-4.6` | 1M | chat | ×7* | ×3* | no (subscription only) | 142,857 | 3,571,428 | live |
| `free/claude-sonnet-4.6` | 1M | chat | ×7* | ×3* | no (subscription only) | 142,857 | 3,571,428 | live |
| `free/jev-1.13` | 64K | decisions only | — | — | not published | — | — | live |
| `free/minimax-m3.1` | 1M | chat | — | — | not published | — | — | no_data |

`*` weight from the APInex catalog; Native1API's public catalog does not send numeric weights.

## Paid text models (46)

| Model | Family | Context | Native1API in $/1M | Native1API out $/1M | APInex in $/1M | APInex out $/1M | Kind | Health |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| `drex-v2.0` | Jev Group | 131K | $0.2 | $0 | $0.04 (live) | $0 (live) | decisions only | live |
| `jev-1.13` | Jev Group | 64K | $0.21 | $0 | $0.042 (live) | $0 (live) | decisions only | live |
| `deepseek-v4-flash` | DeepSeek | 1M | $0.25 | $0.25 | $0.05 (live) | $0.05 (live) | chat | live |
| `glm-5.3-flash` | GLM | 1M | $0.25 | $0.25 | $0.05 (live) | $0.05 (live) | chat | live |
| `muse-ember-1.1` | Muse | 1M | $0.25 | $0.25 | $0.05 (live) | $0.05 (live) | chat | live |
| `subq-snap-preview` | Jev Group | 313K | $0.25 | $0 | $0.05 (÷5) | $0 (÷5) | decisions only | no_data |
| `deepseek-v4.1-flash` | DeepSeek | 1M | $0.3 | $0.3 | $0.06 (live) | $0.06 (live) | chat | live |
| `deepseek-v4.1-flash-1214` | DeepSeek | 1M | $0.3 | $0.3 | $0.06 (live) | $0.06 (live) | chat | live |
| `claude-haiku-5.5` | Claude | 1M | $0.35 | $0.35 | $0.07 (live) | $0.07 (live) | chat | partial |
| `deepseek-v4-pro` | DeepSeek | 1M | $0.35 | $0.35 | $0.07 (live) | $0.07 (live) | chat | live |
| `gpt-6-luna` | GPT | 1M | $0.375 | $0.375 | $0.075 (live) | $0.075 (live) | chat | live |
| `gemini-3.8-flash` | Gemini | 1M | $0.5 | $0.5 | $0.1 (live) | $0.1 (live) | chat | live |
| `gpt-6-luna-decisions` | Jev Group | 1M | $0.5 | $0 | $0.1 (÷5) | $0 (÷5) | decisions only | no_data |
| `mimo-v2.6-flash` | Mimo | 1M | $0.5 | $0.5 | $0.1 (live) | $0.1 (live) | chat | live |
| `mimo-v2.6-pro` | Mimo | 1M | $0.5 | $0.5 | $0.1 (live) | $0.1 (live) | chat | live |
| `minimax-m3.1-flash` | MiniMax | 1M | $0.5 | $0.5 | $0.1 (live) | $0.1 (live) | chat | live |
| `minimax-m4` | MiniMax | 1M | $0.5 | $0.5 | $0.1 (live) | $0.1 (live) | chat | live |
| `gemini-3.1-pro` | Gemini | 1M | $0.75 | $0.75 | $0.15 (÷5) | $0.15 (÷5) | chat | no_data |
| `glm-5.3` | GLM | 1M | $0.75 | $0.75 | $0.15 (÷5) | $0.15 (÷5) | chat | no_data |
| `glm-5.4` | GLM | 1M | $0.75 | $0.75 | $0.15 (live) | $0.15 (live) | chat | live |
| `gpt-6.1-terra` | GPT | 1M | $0.85 | $0.85 | $0.17 (live) | $0.17 (live) | chat | live |
| `gpt-5.6-terra` | GPT | 1M | $0.875 | $0.875 | $0.175 (÷5) | $0.175 (÷5) | chat | no_data |
| `muse-spark-1.3` | Muse | 1M | $1.25 | $1.25 | $0.25 (live) | $0.25 (live) | chat | live |
| `gemini-4-hydrogen` | Gemini | 1M | $1.5 | $1.5 | $0.3 (live) | $0.3 (live) | chat | live |
| `gpt-6.1-sol` | GPT | 1M | $1.5 | $1.5 | $0.3 (÷5) | $0.3 (÷5) | chat | no_data |
| `gpt-6.2-sol` | GPT | 1M | $1.5 | $1.5 | $0.3 (live) | $0.3 (live) | chat | live |
| `grok-4.7` | Grok | 500K | $1.5 | $1.5 | $0.3 (live) | $0.3 (live) | chat | live |
| `hy4-preview` | Tencent | 1M | $1.5 | $1.5 | $0.3 (live) | $0.3 (live) | chat | live |
| `kimi-k3` | Kimi | 1M | $1.5 | $1.5 | $0.3 (÷5) | $0.3 (÷5) | chat | no_data |
| `kimi-k3.1-pro` | Kimi | 1M | $1.5 | $1.5 | $0.3 (live) | $0.3 (live) | chat | live |
| `claude-sonnet-5` | Claude | 1M | $2 | $2 | $0.4 (÷5) | $0.4 (÷5) | chat | no_data |
| `claude-sonnet-5.5` | Claude | 1M | $2 | $2 | $0.4 (live) | $0.4 (live) | chat | live |
| `deepseek-v4.1-flash-1017-uncensored` | Uncensored Group | 1M | $2 | $5.5 | $0.4 (live) | $1.1 (live) | chat | live |
| `deepseek-v4.1-flash-1214-uncensored` | Uncensored Group | 1M | $2 | $5.5 | $0.4 (live) | $1.1 (live) | chat | live |
| `muse-wonder` | Muse | 1M | $2 | $2 | $0.4 (live) | $0.4 (live) | chat | partial |
| `claude-opus-5` | Claude | 1M | $2.5 | $2.5 | $0.5 (÷5) | $0.5 (÷5) | chat | no_data |
| `claude-opus-5.5` | Claude | 1M | $2.5 | $2.5 | $0.5 (live) | $0.5 (live) | chat | live |
| `gemini-4-argon` | Gemini | 1M | $2.5 | $2.5 | $0.5 (live) | $0.5 (live) | chat | live |
| `gemini-4-carbon` | Gemini | 1M | $2.5 | $2.5 | $0.5 (live) | $0.5 (live) | chat | live |
| `gemini-4-neon` | Gemini | 1M | $2.5 | $2.5 | $0.5 (live) | $0.5 (live) | chat | live |
| `glm-5.3-flash-uncensored` | Uncensored Group | 1M | $2.5 | $6.5 | $0.5 (live) | $1.3 (live) | chat | live |
| `gpt-6-astra` | GPT | 1M | $2.5 | $2.5 | $0.5 (÷5) | $0.5 (÷5) | chat | no_data |
| `gpt-6.3-astra` | GPT | 1M | $2.5 | $2.5 | $0.5 (live) | $0.5 (live) | chat | live |
| `claude-fable-5.2` | Claude | 1M | $5 | $5 | $1 (live) | $1 (live) | chat | live |
| `kimi-k3.1-pro-uncensored` | Uncensored Group | 1M | $5 | $12.5 | $1 (live) | $2.5 (live) | chat | live |
| `claude-fable-5.1` | Claude | 1M | $10 | $10 | $2 (÷5) | $2 (÷5) | chat | no_data |

`(live)` = price in the APInex live catalog. `(÷5)` = Native1API catalog price ÷ 5; that model is not in the APInex live catalog on this date.

## Image, video, and voice (16)

| Model | Type | Unit | Tokens per unit | Native1API $/1M | APInex $/1M (implied ÷5) | Implied per unit at $/1M | Catalog unit price / note |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| `grok-imagine-2` | Image | / image | 7,000 | $0.35 | $0.07 | $0.00049/image | — |
| `gemini-3.1-flash-image` | Image | / image | 8,000 | $0.4 | $0.08 | $0.00064/image | — |
| `gpt-image-1` | Image | / image | 12,000 | $0.6 | $0.12 | $0.00144/image | — |
| `imagen-4` | Image | / image | 10,000 | $0.5 | $0.1 | $0.001/image | — |
| `flux-2-pro` | Image | / image | 9,000 | $0.45 | $0.09 | $0.00081/image | — |
| `veo-3.1` | Video | / sec | 40,000 | $2 | $0.4 | $0.016/sec | — |
| `sora-2` | Video | / sec | 35,000 | $1.75 | $0.35 | $0.01225/sec | — |
| `kling-2.1` | Video | / sec | 25,000 | $1.25 | $0.25 | $0.00625/sec | — |
| `grok-imagine-video` | Video | / sec | 20,000 | $1 | $0.2 | $0.004/sec | — |
| `nova-3` | Voice | / audio sec | 400 | $0.2 | $0.04 | $0.000016/sec ($0.00096/min) | unit price $0.024 / min; 400 tok/s, min 1s |
| `whisper-1` | Voice | / audio sec | 400 | $0.3 | $0.06 | $0.000024/sec ($0.00144/min) | unit price $0.024 / min; 400 tok/s, min 1s |
| `aura-2-thalia-en` | Voice | / char | 60 | $0.3 | $0.06 | $0.0000036/char ($0.0036/1K chars) | unit price $0.06 / 1K chars; 60 tok/char, max 20K chars |
| `aura-2-andromeda-en` | Voice | / char | 60 | $0.3 | $0.06 | $0.0000036/char ($0.0036/1K chars) | unit price $0.06 / 1K chars; 60 tok/char, max 20K chars |
| `aura-2-estrella-es` | Voice | / char | 60 | $0.3 | $0.06 | $0.0000036/char ($0.0036/1K chars) | unit price $0.06 / 1K chars; 60 tok/char, max 20K chars |
| `tts-1` | Voice | / char | 60 | $0.3 | $0.06 | $0.0000036/char ($0.0036/1K chars) | unit price $0.06 / 1K chars; 60 tok/char, max 20K chars |
| `tts-1-hd` | Voice | / char | 60 | $0.6 | $0.12 | $0.0000072/char ($0.0072/1K chars) | unit price $0.06 / 1K chars; 60 tok/char, max 20K chars |

Notes on media:
- The 5× rule is exact on all 35 shared paid text models. Native1API's catalog also sets `dollarsPer1M` on media models at 5× the implied APInex rate.
- Voice rows: Native1API's catalog unit prices ($0.024/min STT, $0.06 per 1K chars TTS) match APInex's published voice rates, not 5×. The “Implied per unit at $/1M” column does not match them. Confirm voice debits on your first live calls.
- Image and video: no per-image or per-second rate is published by APInex. “Implied per unit at $/1M” = tokens per unit × $/1M ÷ 1,000,000.
- Health `no_data` = the catalog has no health check for that model yet.

Live catalog: https://native1api.com/api/public/models
