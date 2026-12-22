export const REDACTED = "[REDACTED]";

const TEXT_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  // CostImplodeAI client keys.
  { pattern: /ci_live_[A-Za-z0-9_-]{6,}/g, replacement: "ci_live_[REDACTED]" },
  // Bearer tokens in any text.
  { pattern: /(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, replacement: "$1[REDACTED]" },
  // Common provider key shapes (sk-..., pk-..., rk-...).
  { pattern: /\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, replacement: "$1-[REDACTED]" },
  // Header-style or assignment-style secrets.
  {
    pattern:
      /((?:["']?(?:x-admin-token|x-ci-tail-token|authorization|api[_-]?key|provider[_-]?key|access[_-]?token|password|secret)["']?)\s*[:=]\s*["']?)(?!Bearer\b)[^\s"',};&]+/gi,
    replacement: `$1${REDACTED}`,
  },
];

const SENSITIVE_KEY =
  /^(?:api[_-]?key|authorization|provider[_-]?key|access[_-]?token|token|password|secret|x-admin-token|x-ci-tail-token)$/i;

/** Redact secret-shaped substrings from a single string. */
export function redactString(value: string): string {
  let output = value;
  for (const { pattern, replacement } of TEXT_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

/**
 * Deep-redact a value for logs and events.
 * Sensitive object keys are replaced whole; every other string is scanned.
 */
export function redactValue<T>(value: T, depth = 0): T {
  if (typeof value === "string") {
    return redactString(value) as T;
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (depth > 10) {
    return "[TRUNCATED]" as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item, depth + 1)) as T;
  }
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    output[key] = SENSITIVE_KEY.test(key) ? REDACTED : redactValue(item, depth + 1);
  }
  return output as T;
}
