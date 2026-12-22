import { describe, expect, it } from "vitest";
import { SseAccumulator } from "../src/stream";
import {
  classifyHttpError,
  classifyNetworkError,
  classifySoftError,
  extractProviderErrorMessage,
} from "../src/upstream";
import { extractUsageFromRecord } from "../src/usage";

describe("extractUsageFromRecord", () => {
  it("splits reasoning tokens out of completion tokens and clamps bad values", () => {
    expect(
      extractUsageFromRecord({
        usage: {
          prompt_tokens: 1000,
          completion_tokens: 700,
          completion_tokens_details: { reasoning_tokens: 200 },
          prompt_tokens_details: { cached_tokens: 400 },
        },
      }),
    ).toEqual({
      usage: { promptTokens: 1000, completionTokens: 500, reasoningTokens: 200 },
      cachedPromptTokens: 400,
    });
  });

  it("handles missing, negative, and oversized values", () => {
    expect(extractUsageFromRecord(null)).toEqual({
      usage: { promptTokens: 0, completionTokens: 0, reasoningTokens: 0 },
      cachedPromptTokens: 0,
    });
    expect(
      extractUsageFromRecord({
        usage: {
          prompt_tokens: -5,
          completion_tokens: 100,
          completion_tokens_details: { reasoning_tokens: 500 },
          prompt_tokens_details: { cached_tokens: 9999 },
        },
      }),
    ).toEqual({
      usage: { promptTokens: 0, completionTokens: 0, reasoningTokens: 100 },
      cachedPromptTokens: 0,
    });
    expect(
      extractUsageFromRecord({ usage: { prompt_tokens: 10.4, completion_tokens: "7" } }),
    ).toEqual({
      usage: { promptTokens: 10, completionTokens: 0, reasoningTokens: 0 },
      cachedPromptTokens: 0,
    });
  });
});

describe("SseAccumulator", () => {
  it("collects data payloads across split chunks and CRLF line endings", () => {
    const acc = new SseAccumulator();
    const encoder = new TextEncoder();
    expect(acc.push(encoder.encode('data: {"a":'))).toEqual([]);
    expect(acc.push(encoder.encode('1}\r'))).toEqual([]);
    expect(acc.push(encoder.encode('\n\r\ndata: second\n\n'))).toEqual(['{"a":1}', "second"]);
    expect(acc.finish()).toEqual([]);
  });

  it("joins multi-line data, ignores comments, and flushes a final block", () => {
    const acc = new SseAccumulator();
    const encoder = new TextEncoder();
    expect(acc.push(encoder.encode(": ping\n\ndata: line1\ndata: line2\n\n"))).toEqual([
      "line1\nline2",
    ]);
    expect(acc.push(encoder.encode("data: tail"))).toEqual([]);
    expect(acc.finish()).toEqual(["tail"]);
  });
});

describe("classifyHttpError", () => {
  const base = { provider: "native1api" as const, isAutoRequest: false };

  it("fails over and cools on 429, 5xx, and unknown statuses", () => {
    const rate = classifyHttpError({ ...base, status: 429, text: "slow", retryAfterSeconds: 120 });
    expect(rate).toMatchObject({
      reason: "rate_limited",
      cool: true,
      failover: true,
      final: false,
      status: 429,
      retryAfterSeconds: 120,
    });
    expect(classifyHttpError({ ...base, status: 503, text: "", retryAfterSeconds: null })).toMatchObject({
      reason: "http_503",
      cool: true,
      failover: true,
      final: false,
      message: "Native1API returned HTTP 503.",
    });
    expect(classifyHttpError({ ...base, status: 408, text: "", retryAfterSeconds: null })).toMatchObject({
      cool: true,
      failover: true,
    });
  });

  it("fails over without cooling on key rejection, balance, and auto model 404", () => {
    expect(classifyHttpError({ ...base, status: 401, text: "", retryAfterSeconds: null })).toMatchObject({
      reason: "key_rejected",
      cool: false,
      failover: true,
      errorCode: "provider_key_invalid",
    });
    expect(classifyHttpError({ ...base, provider: "cometapi", status: 402, text: "", retryAfterSeconds: null })).toMatchObject({
      reason: "insufficient_balance",
      cool: false,
      failover: true,
      errorCode: "provider_insufficient_balance",
      message: "CometAPI reports insufficient balance (HTTP 402).",
    });
    expect(
      classifyHttpError({ ...base, status: 404, text: "", retryAfterSeconds: null, isAutoRequest: true }),
    ).toMatchObject({ reason: "model_missing", cool: false, failover: true, errorCode: "providers_unavailable" });
    expect(
      classifyHttpError({ ...base, status: 404, text: "", retryAfterSeconds: null, isAutoRequest: false }),
    ).toMatchObject({ reason: "model_missing", cool: false, failover: false, final: true, errorCode: "model_not_found" });
  });

  it("returns provider 400 and 422 errors directly as invalid_request", () => {
    const bad = classifyHttpError({
      ...base,
      status: 400,
      text: '{"error":{"message":"context length exceeded"}}',
      retryAfterSeconds: null,
    });
    expect(bad).toMatchObject({
      reason: "bad_request",
      cool: false,
      failover: false,
      final: true,
      status: 400,
      errorCode: "invalid_request",
      message: "context length exceeded",
    });
    const unprocessable = classifyHttpError({
      ...base,
      status: 422,
      text: "unprocessable",
      retryAfterSeconds: null,
    });
    expect(unprocessable).toMatchObject({ final: true, status: 422, errorCode: "invalid_request", message: "unprocessable" });
  });

  it("classifies network errors and timeouts", () => {
    expect(classifyNetworkError("cometapi", false)).toMatchObject({
      reason: "network_error",
      cool: true,
      failover: true,
      message: "CometAPI could not be reached.",
    });
    expect(classifyNetworkError("native1api", true)).toMatchObject({ reason: "timeout", cool: true });
  });

  it("classifies soft errors and does not cool on insufficient balance text", () => {
    expect(classifySoftError("cometapi", "Connect timeout, please try again later.")).toMatchObject({
      reason: "soft_error",
      cool: true,
      failover: true,
      errorCode: "providers_unavailable",
    });
    expect(classifySoftError("native1api", "Insufficient quota for this key")).toMatchObject({
      reason: "insufficient_balance",
      cool: false,
      failover: true,
      errorCode: "provider_insufficient_balance",
      message: "Native1API reports insufficient balance.",
    });
  });

  it("extracts and redacts provider error messages", () => {
    expect(extractProviderErrorMessage('{"error":{"message":"bad key sk-abcdef1234567890"}}')).toBe(
      "bad key sk-[REDACTED]",
    );
    expect(extractProviderErrorMessage('{"error":"plain"}')).toBe("plain");
    expect(extractProviderErrorMessage('{"message":"top"}')).toBe("top");
    expect(extractProviderErrorMessage("  just text  ")).toBe("just text");
    expect(extractProviderErrorMessage("")).toBe("");
  });
});
