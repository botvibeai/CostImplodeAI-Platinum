import { redactString, type CiErrorCode, type ProviderId } from "@ci/core";
import { detectSoftErrorText, PROVIDERS } from "@ci/providers";

const INSUFFICIENT_PATTERN = /insufficient (?:quota|balance|credit)|quota (?:exceeded|exhausted)/i;
const MAX_MESSAGE = 300;

/** Normalized provider failure used by the Router's failover loop. */
export interface FailureInfo {
  reason: string;
  cool: boolean;
  failover: boolean;
  /** True when the Router must stop and return this error (no failover). */
  final: boolean;
  status: number | null;
  retryAfterSeconds: number | null;
  errorCode: CiErrorCode;
  message: string;
}

export function providerLabel(provider: ProviderId): string {
  return PROVIDERS[provider].label;
}

export function isInsufficientBalanceText(text: string): boolean {
  return INSUFFICIENT_PATTERN.test(text);
}

/** Pull a readable message out of a provider error body (JSON or text), redacted and clipped. */
export function extractProviderErrorMessage(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "";
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed !== null && typeof parsed === "object") {
      const record = parsed as Record<string, unknown>;
      const error = record.error;
      if (typeof error === "string") return redactString(error).slice(0, MAX_MESSAGE);
      if (error !== null && typeof error === "object") {
        const message = (error as Record<string, unknown>).message;
        if (typeof message === "string") return redactString(message).slice(0, MAX_MESSAGE);
      }
      if (typeof record.message === "string") return redactString(record.message).slice(0, MAX_MESSAGE);
    }
  } catch {
    // Not JSON: fall through to plain text.
  }
  return redactString(trimmed).replace(/\s+/g, " ").slice(0, MAX_MESSAGE);
}

/** Classify a non-2xx HTTP response from a provider (section 10.3). */
export function classifyHttpError(input: {
  provider: ProviderId;
  status: number;
  text: string;
  retryAfterSeconds: number | null;
  isAutoRequest: boolean;
}): FailureInfo {
  const { provider, status, text, retryAfterSeconds, isAutoRequest } = input;
  const label = providerLabel(provider);
  const base = {
    status,
    retryAfterSeconds: null as number | null,
    final: false,
  };

  const detail = extractProviderErrorMessage(text);

  if (status === 400 || status === 422) {
    return {
      ...base,
      reason: "bad_request",
      cool: false,
      failover: false,
      final: true,
      errorCode: "invalid_request",
      message: detail || `The provider rejected the request (HTTP ${status}).`,
    };
  }
  if (status === 404) {
    if (isAutoRequest) {
      return {
        ...base,
        reason: "model_missing",
        cool: false,
        failover: true,
        errorCode: "providers_unavailable",
        message: `${label} does not list this model (HTTP 404).`,
      };
    }
    return {
      ...base,
      reason: "model_missing",
      cool: false,
      failover: false,
      final: true,
      errorCode: "model_not_found",
      message: `${label} returned 404 for this model. Call GET /v1/models for the current list.`,
    };
  }
  if (status === 401 || status === 403) {
    return {
      ...base,
      reason: "key_rejected",
      cool: false,
      failover: true,
      errorCode: "provider_key_invalid",
      message: `${label} rejected your API key (HTTP ${status}). Verify the key in the console.`,
    };
  }
  if (status === 402) {
    return {
      ...base,
      reason: "insufficient_balance",
      cool: false,
      failover: true,
      errorCode: "provider_insufficient_balance",
      message: `${label} reports insufficient balance (HTTP 402).`,
    };
  }
  if (status === 429) {
    return {
      ...base,
      retryAfterSeconds,
      reason: "rate_limited",
      cool: true,
      failover: true,
      errorCode: "providers_unavailable",
      message: `${label} rate-limited the request (HTTP 429).`,
    };
  }
  return {
    ...base,
    reason: `http_${status}`,
    cool: true,
    failover: true,
    errorCode: "providers_unavailable",
    message: `${label} returned HTTP ${status}.`,
  };
}

export function classifyNetworkError(provider: ProviderId, aborted: boolean): FailureInfo {
  const label = providerLabel(provider);
  return {
    reason: aborted ? "timeout" : "network_error",
    cool: true,
    failover: true,
    final: false,
    status: null,
    retryAfterSeconds: null,
    errorCode: "providers_unavailable",
    message: aborted
      ? `${label} did not answer in time.`
      : `${label} could not be reached.`,
  };
}

export function classifyInvalidResponse(provider: ProviderId): FailureInfo {
  return {
    reason: "invalid_response",
    cool: true,
    failover: true,
    final: false,
    status: 200,
    retryAfterSeconds: null,
    errorCode: "providers_unavailable",
    message: `${providerLabel(provider)} returned an unreadable response.`,
  };
}

/**
 * Classify a soft error: an HTTP 200 body or chunk that is really an error.
 * "insufficient balance/quota" does not cool the provider (section 10.3).
 */
export function classifySoftError(provider: ProviderId, text: string): FailureInfo {
  const label = providerLabel(provider);
  const clean = redactString(text).replace(/\s+/g, " ").slice(0, 160);
  if (isInsufficientBalanceText(text)) {
    return {
      reason: "insufficient_balance",
      cool: false,
      failover: true,
      final: false,
      status: 200,
      retryAfterSeconds: null,
      errorCode: "provider_insufficient_balance",
      message: `${label} reports insufficient balance.`,
    };
  }
  return {
    reason: "soft_error",
    cool: true,
    failover: true,
    final: false,
    status: 200,
    retryAfterSeconds: null,
    errorCode: "providers_unavailable",
    message: `${label} returned an error inside a 200 response: ${clean}`,
  };
}

/** Re-exported so the Router and stream gate share one soft-error text matcher. */
export { detectSoftErrorText };
