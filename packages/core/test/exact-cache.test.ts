import { describe, expect, it } from "vitest";
import {
  buildExactCacheKey,
  canonicalJson,
  EXACT_CACHE_TTL_SECONDS,
  isExactCacheEligible,
} from "@ci/core";

describe("isExactCacheEligible", () => {
  it("allows non-stream requests with temperature unset or at most 0.2", () => {
    expect(isExactCacheEligible({ workspaceCacheEnabled: true })).toBe(true);
    expect(isExactCacheEligible({ workspaceCacheEnabled: true, temperature: null })).toBe(true);
    expect(isExactCacheEligible({ workspaceCacheEnabled: true, temperature: 0.2 })).toBe(true);
    expect(isExactCacheEligible({ workspaceCacheEnabled: true, temperature: 0 })).toBe(true);
    expect(isExactCacheEligible({ workspaceCacheEnabled: true, temperature: 0.21 })).toBe(false);
    expect(isExactCacheEligible({ workspaceCacheEnabled: true, temperature: 1 })).toBe(false);
  });

  it("rejects streaming, bypassed, and disabled-cache requests", () => {
    expect(isExactCacheEligible({ workspaceCacheEnabled: true, stream: true })).toBe(false);
    expect(isExactCacheEligible({ workspaceCacheEnabled: true, bypass: true })).toBe(false);
    expect(isExactCacheEligible({ workspaceCacheEnabled: false })).toBe(false);
    expect(
      isExactCacheEligible({ workspaceCacheEnabled: false, temperature: 0, bypass: false }),
    ).toBe(false);
  });

  it("uses a 24-hour TTL", () => {
    expect(EXACT_CACHE_TTL_SECONDS).toBe(86_400);
  });
});

describe("canonicalJson", () => {
  it("sorts object keys at every level and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, 1], c: 2 } })).toBe('{"a":{"c":2,"d":[3,1]},"b":1}');
    expect(canonicalJson({ a: { c: 2, d: [3, 1] }, b: 1 })).toBe(
      canonicalJson({ b: 1, a: { d: [3, 1], c: 2 } }),
    );
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });

  it("omits undefined members and encodes primitives like JSON", () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
    expect(canonicalJson(null)).toBe("null");
    expect(canonicalJson(42)).toBe("42");
    expect(canonicalJson("x")).toBe('"x"');
  });
});

describe("buildExactCacheKey", () => {
  const base = {
    workspaceId: "ws_1",
    requestedModel: "aetherius/auto",
    messages: [
      { role: "system", content: "Be brief." },
      { role: "user", content: "Hello" },
    ],
    settings: { temperature: 0.1, top_p: 1, max_tokens: 500 },
  };

  it("returns a namespaced SHA-256 key", async () => {
    const key = await buildExactCacheKey(base);
    expect(key).toMatch(/^c1:ws_1:[0-9a-f]{64}$/);
    expect(await buildExactCacheKey(base)).toBe(key);
  });

  it("is stable across key order in messages and settings", async () => {
    const reordered = {
      ...base,
      messages: [
        { content: "Be brief.", role: "system" },
        { content: "Hello", role: "user" },
      ],
      settings: { max_tokens: 500, top_p: 1, temperature: 0.1 },
    };
    expect(await buildExactCacheKey(reordered)).toBe(await buildExactCacheKey(base));
  });

  it("changes with workspace, model, messages, settings, tools, and policy version", async () => {
    const key = await buildExactCacheKey(base);
    expect(await buildExactCacheKey({ ...base, workspaceId: "ws_2" })).not.toBe(key);
    expect(await buildExactCacheKey({ ...base, requestedModel: "m1" })).not.toBe(key);
    expect(
      await buildExactCacheKey({
        ...base,
        messages: [{ role: "user", content: "Hello!" }],
      }),
    ).not.toBe(key);
    expect(
      await buildExactCacheKey({ ...base, settings: { ...base.settings, temperature: 0.2 } }),
    ).not.toBe(key);
    expect(
      await buildExactCacheKey({ ...base, tools: [{ type: "function", name: "t" }] }),
    ).not.toBe(key);
    expect(await buildExactCacheKey({ ...base, routingPolicyVersion: "2" })).not.toBe(key);
  });
});
