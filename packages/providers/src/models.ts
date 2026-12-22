import type { ProviderId } from "@ci/core";
import { modelsUrl, providerAuthHeaders } from "./endpoints";
import { parseRetryAfterSeconds } from "./rate-limit";

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type ListModelsResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; status: number; message: string; retryAfterSeconds: number | null };

const MAX_ERROR_TEXT = 300;

/** Fetch and parse a provider's `/v1/models` list. Never throws. */
export async function listProviderModels(
  provider: ProviderId,
  apiKey: string,
  fetchImpl: FetchLike = fetch,
): Promise<ListModelsResult> {
  try {
    const response = await fetchImpl(modelsUrl(provider), {
      method: "GET",
      headers: providerAuthHeaders(apiKey),
    });
    if (!response.ok) {
      let text = "";
      try {
        text = await response.text();
      } catch {
        text = "";
      }
      return {
        ok: false,
        status: response.status,
        message: text.slice(0, MAX_ERROR_TEXT) || `HTTP ${response.status}`,
        retryAfterSeconds: parseRetryAfterSeconds(response.headers),
      };
    }
    const body: unknown = await response.json();
    return { ok: true, status: response.status, body };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      message: error instanceof Error ? error.message : "Network error",
      retryAfterSeconds: null,
    };
  }
}
