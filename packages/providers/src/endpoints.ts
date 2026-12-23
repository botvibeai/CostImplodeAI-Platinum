import type { ProviderId } from "@ci/core";

export interface ProviderEndpointInfo {
  provider: ProviderId;
  label: string;
  baseUrl: string;
  signupUrl: string;
  /** True when the sign-up URL is an affiliate link. Show the disclosure next to it. */
  affiliate: boolean;
}

export const COMETAPI_AFFILIATE_DISCLOSURE =
  "Affiliate link. We may earn a commission at no extra cost to you.";

/**
 * One source of truth for provider URLs and labels.
 * Native1API is the primary gateway (no affiliate link).
 * CometAPI is the backup gateway (owner's affiliate link).
 */
export const PROVIDERS: Record<ProviderId, ProviderEndpointInfo> = {
  native1api: {
    provider: "native1api",
    label: "Native1API",
    baseUrl: "https://native1api.com/v1",
    signupUrl: "https://native1api.com",
    affiliate: false,
  },
  cometapi: {
    provider: "cometapi",
    label: "CometAPI",
    baseUrl: "https://api.cometapi.com/v1",
    signupUrl: "https://www.cometapi.com/?ref=ciaiv1",
    affiliate: true,
  },
};

export function modelsUrl(provider: ProviderId): string {
  return `${PROVIDERS[provider].baseUrl}/models`;
}

export function chatCompletionsUrl(provider: ProviderId): string {
  return `${PROVIDERS[provider].baseUrl}/chat/completions`;
}

/**
 * Documented public catalog URL with prices and context sizes, when the provider
 * has one. Both providers omit pricing on `/v1/models`, so discovery also reads
 * this endpoint (no key needed).
 */
export function publicCatalogUrl(provider: ProviderId): string | null {
  if (provider === "native1api") return "https://native1api.com/api/public/models";
  if (provider === "cometapi") return "https://api.cometapi.com/api/models";
  return null;
}

/**
 * APInex is the supply behind Native1API. Its public catalog is the live source
 * of free-model pool weights (Native1API's catalog sends weight: null).
 */
export const SUPPLY_PUBLIC_CATALOG_URL = "https://api.apinex.bond/api/public/models";

export function providerAuthHeaders(apiKey: string, json = false): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

/** Copy the client body and set the resolved model. Never mutates the input. */
export function buildUpstreamChatBody(
  clientBody: Record<string, unknown>,
  model: string,
): Record<string, unknown> {
  return { ...clientBody, model };
}
