import { describe, expect, it } from "vitest";
import { CiError, ERROR_STATUS, isCiError } from "@ci/core";

describe("errors", () => {
  it("maps every error code to its documented HTTP status", () => {
    expect(ERROR_STATUS).toEqual({
      invalid_api_key: 401,
      invalid_request: 400,
      payload_too_large: 413,
      plan_limit_reached: 429,
      rate_limited: 429,
      budget_exceeded: 402,
      model_not_found: 404,
      backup_key_missing: 400,
      provider_key_missing: 400,
      provider_key_invalid: 400,
      provider_insufficient_balance: 402,
      providers_unavailable: 503,
      no_candidates: 503,
      gateway_standby: 503,
      gateway_maintenance: 503,
      not_enabled: 501,
      internal_error: 500,
    });
  });

  it("builds an OpenAI-style error body", () => {
    const error = new CiError("model_not_found", 'Model "x" was not found.', {
      param: "model",
    });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("CiError");
    expect(error.status).toBe(404);
    expect(error.toBody()).toEqual({
      error: {
        message: 'Model "x" was not found.',
        type: "ci_error",
        code: "model_not_found",
        param: "model",
      },
    });
  });

  it("uses the default param of null and accepts a status override", () => {
    expect(new CiError("internal_error", "boom").param).toBeNull();
    expect(new CiError("rate_limited", "slow down", { status: 429 }).status).toBe(429);
    expect(new CiError("gateway_standby", "later", { details: { launch: "standby" } }).details).toEqual({
      launch: "standby",
    });
  });

  it("detects CiError instances", () => {
    expect(isCiError(new CiError("invalid_api_key", "bad key"))).toBe(true);
    expect(isCiError(new Error("plain"))).toBe(false);
    expect(isCiError("invalid_api_key")).toBe(false);
  });
});
