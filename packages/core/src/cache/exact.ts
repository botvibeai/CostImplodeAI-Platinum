import { sha256Hex } from "../ids";

export const EXACT_CACHE_TTL_SECONDS = 24 * 60 * 60;
export const MAX_EXACT_CACHE_TEMPERATURE = 0.2;
export const ROUTING_POLICY_VERSION = "1";

export interface ExactCacheEligibility {
  stream?: boolean;
  temperature?: number | null;
  /** True when the client sent `x-ci-cache: bypass`. */
  bypass?: boolean;
  workspaceCacheEnabled: boolean;
}

/**
 * Level 1 exact cache rules: non-stream only, temperature ≤ 0.2 (or unset),
 * workspace cache enabled, and not bypassed.
 */
export function isExactCacheEligible(input: ExactCacheEligibility): boolean {
  if (input.workspaceCacheEnabled !== true) return false;
  if (input.bypass === true) return false;
  if (input.stream === true) return false;
  if (input.temperature !== null && input.temperature !== undefined && input.temperature > MAX_EXACT_CACHE_TEMPERATURE) {
    return false;
  }
  return true;
}

/** Stable JSON: object keys sorted, `undefined` members omitted, arrays kept in order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const members: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const item = record[key];
    if (item === undefined) continue;
    members.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
  }
  return `{${members.join(",")}}`;
}

export interface ExactCacheKeyInput {
  workspaceId: string;
  requestedModel: string;
  messages: unknown;
  tools?: unknown;
  settings?: {
    temperature?: number | null;
    top_p?: number | null;
    seed?: number | string | null;
    max_tokens?: number | null;
    response_format?: unknown;
  };
  routingPolicyVersion?: string;
}

/**
 * Level 1 cache key: workspace + canonical request (model, messages, tools,
 * sampling settings, and the routing policy version for auto routes).
 */
export async function buildExactCacheKey(input: ExactCacheKeyInput): Promise<string> {
  const payload = {
    v: 1,
    model: input.requestedModel,
    messages: input.messages,
    tools: input.tools ?? null,
    settings: {
      temperature: input.settings?.temperature ?? null,
      top_p: input.settings?.top_p ?? null,
      seed: input.settings?.seed ?? null,
      max_tokens: input.settings?.max_tokens ?? null,
      response_format: input.settings?.response_format ?? null,
    },
    policy: input.routingPolicyVersion ?? ROUTING_POLICY_VERSION,
  };
  const hash = await sha256Hex(canonicalJson(payload));
  return `c1:${input.workspaceId}:${hash}`;
}
