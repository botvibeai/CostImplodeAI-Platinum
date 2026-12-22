import { describe, expect, it } from "vitest";
import {
  displayKeyPrefix,
  generateClientKey,
  hashClientKey,
  newId,
  PLANS,
  timingSafeEqual,
} from "@ci/core";

describe("ids and keys", () => {
  it("creates prefixed random ids", () => {
    const id = newId("req");
    expect(id).toMatch(/^req_[0-9a-f]{24}$/);
    expect(newId("req")).not.toBe(id);
  });

  it("creates ci_live_ client keys with URL-safe characters and a 12-character prefix", () => {
    const { key, prefix } = generateClientKey();
    expect(key).toMatch(/^ci_live_[A-Za-z0-9_-]{43}$/);
    expect(prefix).toBe(key.slice(0, 12));
    expect(prefix.startsWith("ci_live_")).toBe(true);
    expect(displayKeyPrefix(key)).toBe(prefix);
    expect(generateClientKey().key).not.toBe(key);
  });

  it("hashes client keys with SHA-256 hex and stays stable", async () => {
    const { key } = generateClientKey();
    const hash = await hashClientKey(key);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashClientKey(key)).toBe(hash);
    expect(await hashClientKey(`${key}x`)).not.toBe(hash);
  });

  it("compares strings without early exit", () => {
    expect(timingSafeEqual("abc123", "abc123")).toBe(true);
    expect(timingSafeEqual("abc123", "abc124")).toBe(false);
    expect(timingSafeEqual("abc123", "abc1234")).toBe(false);
    expect(timingSafeEqual("", "")).toBe(true);
  });
});

describe("plans", () => {
  it("defines the three plans with monthly request limits", () => {
    expect(PLANS.free.monthlyRequests).toBe(25_000);
    expect(PLANS.free.monthlyPriceUsd).toBe(0);
    expect(PLANS.pro.monthlyRequests).toBe(250_000);
    expect(PLANS.pro.monthlyPriceUsd).toBe(29);
    expect(PLANS.team.monthlyRequests).toBe(1_500_000);
    expect(PLANS.team.monthlyPriceUsd).toBe(149);
    expect(PLANS.team.annualMonthlyPriceUsd).toBe(119);
  });
});
