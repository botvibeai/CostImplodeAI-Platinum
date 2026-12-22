import { describe, expect, it } from "vitest";
import {
  computeCooldownSeconds,
  computeCostUsd,
  computeSavingsUsd,
  isCooling,
  nextFailureCount,
  roundUsd,
} from "@ci/core";

describe("computeCostUsd", () => {
  const price = { inputUsdPerMtok: 3, outputUsdPerMtok: 15, cachedInputUsdPerMtok: null };

  it("prices prompt and completion tokens per million", () => {
    expect(
      computeCostUsd({ promptTokens: 1000, completionTokens: 500, reasoningTokens: 0 }, price),
    ).toBe(0.0105);
  });

  it("bills reasoning tokens at the output rate by default", () => {
    const usage = { promptTokens: 1000, completionTokens: 500, reasoningTokens: 200 };
    expect(computeCostUsd(usage, price)).toBe(0.0135);
    expect(computeCostUsd(usage, price, { reasoningBilledAsOutput: false })).toBe(0.0105);
  });

  it("uses the cached input rate only when both a cached price and cached tokens exist", () => {
    const cachedPrice = { inputUsdPerMtok: 3, outputUsdPerMtok: 15, cachedInputUsdPerMtok: 0.3 };
    const usage = { promptTokens: 1000, completionTokens: 0, reasoningTokens: 0 };
    expect(computeCostUsd(usage, cachedPrice, { cachedPromptTokens: 800 })).toBe(0.00084);
    expect(computeCostUsd(usage, price, { cachedPromptTokens: 800 })).toBe(0.003);
    // Cached count is clamped to the prompt count.
    expect(computeCostUsd(usage, cachedPrice, { cachedPromptTokens: 5000 })).toBe(0.0003);
  });

  it("rounds to micro-dollars", () => {
    expect(roundUsd(0.1 + 0.2)).toBe(0.3);
  });
});

describe("computeSavingsUsd", () => {
  it("returns baseline minus actual, negative when actual costs more", () => {
    expect(computeSavingsUsd(0.05, 0.01)).toBe(0.04);
    expect(computeSavingsUsd(0.01, 0.05)).toBe(-0.04);
    expect(computeSavingsUsd(0.3, 0.1)).toBe(0.2);
  });
});

describe("cooldowns", () => {
  it("grows backoff from 15 s and caps it at 300 s", () => {
    expect(computeCooldownSeconds(0)).toBe(15);
    expect(computeCooldownSeconds(1)).toBe(15);
    expect(computeCooldownSeconds(2)).toBe(30);
    expect(computeCooldownSeconds(3)).toBe(60);
    expect(computeCooldownSeconds(4)).toBe(120);
    expect(computeCooldownSeconds(5)).toBe(240);
    expect(computeCooldownSeconds(6)).toBe(300);
    expect(computeCooldownSeconds(7)).toBe(300);
  });

  it("uses a provider reset hint when it is longer, capped at 900 s", () => {
    expect(computeCooldownSeconds(1, 600)).toBe(600);
    expect(computeCooldownSeconds(1, 60)).toBe(60);
    expect(computeCooldownSeconds(1, 10)).toBe(15);
    expect(computeCooldownSeconds(1, 5000)).toBe(900);
    expect(computeCooldownSeconds(2, null)).toBe(30);
  });

  it("increments failure counts with a cap", () => {
    expect(nextFailureCount(0)).toBe(1);
    expect(nextFailureCount(5)).toBe(6);
    expect(nextFailureCount(10)).toBe(10);
  });

  it("knows when a cooldown is active", () => {
    expect(isCooling(1000, 999)).toBe(true);
    expect(isCooling(1000, 1000)).toBe(false);
    expect(isCooling(null, 5)).toBe(false);
    expect(isCooling(undefined, 5)).toBe(false);
  });
});
