export const COOLDOWN_BASE_SECONDS = 15;
export const COOLDOWN_BACKOFF_CAP_SECONDS = 300;
export const COOLDOWN_MAX_SECONDS = 900;

/** Increment a provider's consecutive failure count (capped to keep the exponent small). */
export function nextFailureCount(previousFailures: number): number {
  return Math.min(Math.max(previousFailures, 0) + 1, 10);
}

/**
 * Cooldown after a provider failure.
 * - Exponential backoff from 15 s, capped at 300 s.
 * - A provider reset hint (Retry-After) raises the cooldown above the backoff.
 * - Final range is always 15–900 s.
 */
export function computeCooldownSeconds(
  failures: number,
  retryAfterSeconds?: number | null,
): number {
  const count = Math.max(failures, 1);
  const backoff = Math.min(
    COOLDOWN_BASE_SECONDS * 2 ** (count - 1),
    COOLDOWN_BACKOFF_CAP_SECONDS,
  );
  const withReset =
    retryAfterSeconds !== null && retryAfterSeconds !== undefined && retryAfterSeconds > 0
      ? Math.max(backoff, Math.ceil(retryAfterSeconds))
      : backoff;
  return Math.min(Math.max(withReset, COOLDOWN_BASE_SECONDS), COOLDOWN_MAX_SECONDS);
}

export function isCooling(
  cooldownUntil: number | null | undefined,
  now: number,
): boolean {
  return cooldownUntil !== null && cooldownUntil !== undefined && cooldownUntil > now;
}
