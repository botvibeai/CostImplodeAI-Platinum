export type HeaderSource = Headers | Record<string, string | undefined> | null | undefined;

/** Case-insensitive header lookup that works with `Headers` and plain objects. */
export function getHeader(headers: HeaderSource, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") {
    const value = (headers as Headers).get(name);
    return value ?? null;
  }
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers as Record<string, string | undefined>)) {
    if (key.toLowerCase() === wanted && value !== undefined) return value;
  }
  return null;
}

/**
 * Parse a duration into seconds.
 * Accepts plain numbers ("30" = 30 s) and unit strings ("500ms", "6m0s", "1h2m3s", "2d").
 */
export function parseDurationSeconds(value: string): number | null {
  const compact = value.trim().toLowerCase().replace(/\s+/g, "");
  if (compact.length === 0) return null;
  if (/^\d+(?:\.\d+)?$/.test(compact)) return Number(compact);

  const parts = compact.match(/(\d+(?:\.\d+)?)(ms|h|m|s|d)/g);
  if (!parts || parts.join("") !== compact) return null;

  let total = 0;
  for (const part of parts) {
    const match = /^(\d+(?:\.\d+)?)(ms|h|m|s|d)$/.exec(part);
    if (!match) return null;
    const amount = Number(match[1]);
    const unit = match[2];
    if (unit === "ms") total += amount / 1000;
    else if (unit === "s") total += amount;
    else if (unit === "m") total += amount * 60;
    else if (unit === "h") total += amount * 3600;
    else total += amount * 86400;
  }
  return total;
}

const RESET_HEADERS = [
  "retry-after",
  "x-ratelimit-reset-requests",
  "x-ratelimit-reset-tokens",
  "anthropic-ratelimit-requests-reset",
  "anthropic-ratelimit-tokens-reset",
  "anthropic-ratelimit-input-tokens-reset",
  "anthropic-ratelimit-output-tokens-reset",
];

/**
 * Seconds to wait before retrying a rate-limited request, or null.
 * Reads `Retry-After` (seconds or HTTP date) and common rate-limit reset
 * headers, and returns the largest positive value, rounded up.
 */
export function parseRetryAfterSeconds(
  headers: HeaderSource,
  nowMs: number = Date.now(),
): number | null {
  let best: number | null = null;
  for (const name of RESET_HEADERS) {
    const value = getHeader(headers, name);
    if (value === null || value.trim().length === 0) continue;

    let seconds: number | null;
    if (name === "retry-after") {
      seconds = parseDurationSeconds(value);
      if (seconds === null) {
        const date = Date.parse(value);
        seconds = Number.isNaN(date) ? null : (date - nowMs) / 1000;
      }
    } else {
      seconds = parseDurationSeconds(value);
    }

    if (seconds !== null && seconds > 0) {
      best = best === null ? seconds : Math.max(best, seconds);
    }
  }
  return best === null ? null : Math.ceil(best);
}
