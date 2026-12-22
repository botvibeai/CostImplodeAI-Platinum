import { describe, expect, it } from "vitest";
import { getHeader, parseDurationSeconds, parseRetryAfterSeconds } from "@ci/providers";

describe("parseDurationSeconds", () => {
  it("parses plain numbers as seconds", () => {
    expect(parseDurationSeconds("30")).toBe(30);
    expect(parseDurationSeconds("1.5")).toBe(1.5);
  });

  it("parses unit strings", () => {
    expect(parseDurationSeconds("500ms")).toBe(0.5);
    expect(parseDurationSeconds("6m0s")).toBe(360);
    expect(parseDurationSeconds("1h2m3s")).toBe(3723);
    expect(parseDurationSeconds("2d")).toBe(172_800);
    expect(parseDurationSeconds("1m 30s")).toBe(90);
    expect(parseDurationSeconds("45S")).toBe(45);
  });

  it("returns null for invalid strings", () => {
    expect(parseDurationSeconds("")).toBeNull();
    expect(parseDurationSeconds("abc")).toBeNull();
    expect(parseDurationSeconds("12x")).toBeNull();
    expect(parseDurationSeconds("1m30")).toBeNull();
  });
});

describe("getHeader", () => {
  it("reads Headers and plain objects case-insensitively", () => {
    expect(getHeader(new Headers({ "Retry-After": "10" }), "retry-after")).toBe("10");
    expect(getHeader({ "X-RateLimit-Reset-Requests": "12s" }, "x-ratelimit-reset-requests")).toBe(
      "12s",
    );
    expect(getHeader({ "x-ratelimit-reset-requests": "6s" }, "X-RateLimit-Reset-Requests")).toBe(
      "6s",
    );
    expect(getHeader(null, "retry-after")).toBeNull();
    expect(getHeader({}, "retry-after")).toBeNull();
  });
});

describe("parseRetryAfterSeconds", () => {
  const now = Date.parse("2026-12-22T00:00:00Z");

  it("reads Retry-After seconds", () => {
    expect(parseRetryAfterSeconds(new Headers({ "Retry-After": "30" }), now)).toBe(30);
    expect(parseRetryAfterSeconds({ "retry-after": "120" }, now)).toBe(120);
  });

  it("reads Retry-After as an HTTP date relative to now", () => {
    expect(
      parseRetryAfterSeconds(new Headers({ "Retry-After": "Tue, 22 Dec 2026 00:01:00 GMT" }), now),
    ).toBe(60);
  });

  it("reads rate-limit reset headers and returns the largest value, rounded up", () => {
    expect(parseRetryAfterSeconds({ "x-ratelimit-reset-requests": "12s" }, now)).toBe(12);
    expect(
      parseRetryAfterSeconds(
        { "x-ratelimit-reset-requests": "6s", "x-ratelimit-reset-tokens": "45s" },
        now,
      ),
    ).toBe(45);
    expect(parseRetryAfterSeconds({ "x-ratelimit-reset-requests": "1500ms" }, now)).toBe(2);
    expect(
      parseRetryAfterSeconds(new Headers({ "anthropic-ratelimit-tokens-reset": "1m30s" }), now),
    ).toBe(90);
    expect(
      parseRetryAfterSeconds({ "retry-after": "30", "x-ratelimit-reset-tokens": "1m" }, now),
    ).toBe(60);
  });

  it("returns null when there is no usable hint", () => {
    expect(parseRetryAfterSeconds(null, now)).toBeNull();
    expect(parseRetryAfterSeconds({}, now)).toBeNull();
    expect(parseRetryAfterSeconds({ "retry-after": "soon" }, now)).toBeNull();
    expect(parseRetryAfterSeconds({ "retry-after": "0" }, now)).toBeNull();
    // A date in the past gives no positive wait time.
    expect(parseRetryAfterSeconds({ "retry-after": "Tue, 22 Dec 2026 00:00:00 GMT" }, now)).toBeNull();
  });
});
