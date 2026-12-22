export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** UTC date `YYYY-MM-DD`. */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** UTC month `YYYY-MM`. */
export function utcMonth(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

/** Unix seconds at the start of the UTC hour that contains `now`. */
export function utcHourStartSeconds(now: number): number {
  return Math.floor(now / HOUR_MS) * 3600;
}

/** Epoch minute number for per-minute counters. */
export function minuteBucket(now: number): number {
  return Math.floor(now / MINUTE_MS);
}
